"""Tests for the sidecar API and dictionary builder.

They swap in a stub translator, so no model download is needed:
    python -m pytest test_sidecar.py
"""

import gzip
import json

import pytest
from fastapi.testclient import TestClient

import analysis
import build_dict
import dictionaries
import server
from hymt import build_prompt

ENTRIES = [
    {"word": "économie", "lang": "French", "lang_code": "fr", "pos": "noun",
     "sounds": [{"ipa": "/e.kɔ.nɔ.mi/"}],
     "senses": [{"glosses": ["economy"], "tags": ["feminine"]}, {"glosses": ["saving"]}]},
    {"word": "économies", "lang": "French", "lang_code": "fr", "pos": "noun",
     "senses": [{"glosses": ["plural of économie"], "form_of": [{"word": "économie"}], "tags": ["plural"]}]},
    {"word": "lire", "lang": "French", "lang_code": "fr", "pos": "verb",
     "sounds": [{"ipa": "/liʁ/"}], "senses": [{"glosses": ["to read"]}]},
    {"word": "lit", "lang": "French", "lang_code": "fr", "pos": "noun",
     "senses": [{"glosses": ["bed"], "tags": ["masculine"]}]},
    {"word": "lit", "lang": "French", "lang_code": "fr", "pos": "verb",
     "senses": [{"glosses": ["third-person singular present indicative of lire"], "form_of": [{"word": "lire"}]}]},
    # Other languages in the raw dump must be skipped.
    {"word": "economy", "lang": "English", "lang_code": "en", "pos": "noun", "senses": [{"glosses": ["x"]}]},
]


@pytest.fixture(autouse=True)
def isolated_data(tmp_path, monkeypatch):
    """Never touch the real sidecar/data or start a real download."""
    monkeypatch.setattr(dictionaries, "DATA_DIR", tmp_path / "data")
    monkeypatch.setattr(dictionaries, "ensure", lambda lang: "unavailable")


@pytest.fixture(scope="module")
def dict_path(tmp_path_factory):
    tmp = tmp_path_factory.mktemp("dict")
    src = tmp / "fr.jsonl.gz"
    with gzip.open(src, "wt", encoding="utf-8") as fh:
        for e in ENTRIES:
            fh.write(json.dumps(e, ensure_ascii=False) + "\n")
    out = tmp / "fr-en.sqlite"
    build_dict.build(src, "fr", out)
    return out


class StubEngine:
    """Stands in for hymt.HyMt: records one (sentence, src, tgt) call per sentence."""

    def __init__(self):
        self.calls = []
        self.contexts = []

    def translate(self, items, src, tgt):
        out = []
        for text, context in items:
            self.calls.append((text, src, tgt))
            self.contexts.append(list(context))
            out.append(f"EN<{text}>")
        return out


@pytest.fixture()
def client_with_stub(dict_path):
    engine = StubEngine()
    server.engines.translator = engine
    server.engines.translator_name = "Hy-MT2-1.8B"
    server.engines.dictionaries = {"fr": server.Dictionary(dict_path)}
    server.engines.ready.set()
    server._cache.clear()
    return TestClient(server.app), engine


@pytest.fixture()
def client(client_with_stub):
    c, engine = client_with_stub
    c.engine = engine
    return c


def test_builder_keeps_only_french(dict_path):
    d = server.Dictionary(dict_path)
    assert d.entries("economy") == []
    assert [e["pos"] for e in d.entries("lit")] == ["noun", "verb"]


def test_health_reports_engines(client):
    body = client.get("/health").json()
    assert body == {"app": "readr", "ok": True, "translator": "Hy-MT2-1.8B", "stanza": analysis.available(), "torchThreads": analysis.live_torch_threads(), "dictionary": True, "message": "Ready"}


def test_translate_preserves_order_and_caches(client):
    r = client.post("/translate", json={"sentences": ["Bonjour.", "Merci.", "Bonjour."]}).json()
    assert r["translations"] == ["EN<Bonjour.>", "EN<Merci.>", "EN<Bonjour.>"]
    client.post("/translate", json={"sentences": ["Merci."]})
    assert [c[0] for c in client.engine.calls] == ["Bonjour.", "Merci."]  # duplicates and repeats never re-translated


def test_prompt_uses_hy_mt_context_template_and_language_names():
    p = build_prompt("Il est parti.", "fr", "en", ["Le ministre a parlé."])
    assert "Le ministre a parlé." in p and "Il est parti." in p and "English" in p


def test_prompt_without_context_is_the_plain_template():
    p = build_prompt("Il est parti.", "fr", "zh-Hant", [])
    assert p == ("Translate the following text into Traditional Chinese. Note that you should "
                 "only output the translated result without any additional explanation:\n\nIl est parti.")


def test_translate_caches_per_source_and_target(client_with_stub):
    c, engine = client_with_stub
    c.post("/translate", json={"sentences": ["Bonjour."], "src": "fr", "tgt": "en"})
    c.post("/translate", json={"sentences": ["Bonjour."], "src": "fr", "tgt": "en"})
    c.post("/translate", json={"sentences": ["Bonjour."], "src": "fr", "tgt": "de"})
    assert engine.calls == [("Bonjour.", "fr", "en"), ("Bonjour.", "fr", "de")]


def test_translate_passes_context_per_sentence(client_with_stub):
    c, engine = client_with_stub
    r = c.post("/translate", json={"sentences": ["A.", "B."], "src": "fr", "tgt": "en",
                                   "context": [[], ["A.", "x", "y", "z"]]})
    assert r.status_code == 200
    assert engine.contexts == [[], ["x", "y", "z"]]  # at most 3, nearest kept


def test_uncached_translation_follows_each_context_and_is_never_kept(client_with_stub):
    """A selected word means what its sentence makes it mean: it is translated every time, in that sentence."""
    c, engine = client_with_stub
    for sentence in ["Il a mis en cause le ministre.", "Pour quelle cause ?"]:
        r = c.post("/translate", json={"sentences": ["cause"], "src": "fr", "tgt": "en", "context": [[sentence]], "cache": False})
        assert r.json()["translations"] == ["EN<cause>"]
    assert engine.contexts == [["Il a mis en cause le ministre."], ["Pour quelle cause ?"]]
    assert ("cause", "fr", "en") not in server._cache
    c.post("/translate", json={"sentences": ["cause"], "src": "fr", "tgt": "en"})  # a cached call still translates it once
    assert len(engine.calls) == 3


def test_unsupported_language_is_a_clear_400(client_with_stub):
    r = client_with_stub[0].post("/translate", json={"sentences": ["Habari."], "src": "sw", "tgt": "en"})
    assert r.status_code == 400 and "sw" in r.json()["detail"]
    assert r.json()["detail"] == "No translation for sw."


def test_lookup_follows_form_of_to_lemma(client):
    r = client.post("/lookup", json={"word": "économies", "sentence": "Les économies d'énergie."}).json()
    glosses = [g for s in r["senses"] for g in s["glosses"]]
    assert "economy" in glosses and "saving" in glosses
    assert not any(g.startswith("plural of") for g in glosses)
    assert r["ipa"] == "/e.kɔ.nɔ.mi/"
    assert r["dictionaryAvailable"] is True
    assert r["mtGloss"] == "EN<économies>"


def test_lookup_prefers_stanza_pos(client, monkeypatch):
    part = {"text": "lit", "lemma": "lire", "upos": "VERB", "feats": "Tense=Pres|Person=3"}
    monkeypatch.setattr(analysis, "ensure_analysis", lambda lang: "ready")
    monkeypatch.setattr(server, "analyse", lambda w, s, lang, offset=None: (part, [part]))
    r = client.post("/lookup", json={"word": "lit", "sentence": "Elle lit le journal."}).json()
    assert r["lemma"] == "lire"
    assert r["senses"][0]["glosses"][0] == "to read"  # verb sense before "bed"
    assert r["morph"] == {"Tense": "Pres", "Person": "3"}
    assert r["mtGloss"] == "EN<lire>"  # verbs glossed from the infinitive


def test_lookup_survives_a_stanza_failure(client, monkeypatch):
    calls = []

    def boom(sentence, lang):
        calls.append(lang)
        raise RuntimeError("model folder will not load")

    monkeypatch.setattr(analysis, "ensure_analysis", lambda lang: "ready")
    monkeypatch.setattr(analysis, "analyse", boom)
    server._analysis_failed.clear()
    for _ in range(2):
        resp = client.post("/lookup", json={"word": "économies", "sentence": "Les économies d'énergie."})
        assert resp.status_code == 200
        r = resp.json()
        assert r["analysis"] == "unavailable" and r["parts"] == []
        glosses = [g for s in r["senses"] for g in s["glosses"]]
        assert "economy" in glosses
        assert r["mtGloss"] == "EN<économies>"
    assert len(calls) == 1  # the cooldown stops a broken model set being rebuilt on every click


def test_lookup_without_dictionary_still_answers(client):
    server.engines.dictionaries = {}
    r = client.post("/lookup", json={"word": "journal", "sentence": "Le journal."}).json()
    assert r["senses"] == [] and r["mtGloss"] == "EN<journal>" and r["dictionaryAvailable"] is False


def test_echoed_background_header_is_detected_in_any_language():
    import hymt

    assert hymt.echoes_context("[Background Information]  \nRFI Monde\nWe are", "Nous sommes")
    assert hymt.echoes_context("[Hintergrundinformationen]  \nRFI\nWir", "Nous sommes")
    assert not hymt.echoes_context("We are very attentive", "Nous sommes")
    assert not hymt.echoes_context("[Applause]\nThanks", "[Applaudissements]")


def test_token_cap_scales_with_the_sentence_and_never_exceeds_the_card_limit():
    import hymt

    assert hymt.max_tokens_for(0) == 32
    assert hymt.max_tokens_for(10) == 62
    assert hymt.max_tokens_for(5000) == hymt.MAX_TOKENS == 4096


def test_same_language_is_returned_untouched(client):
    r = client.post("/translate", json={"sentences": ["Hello there."], "src": "en", "tgt": "en"}).json()
    assert r["translations"] == ["Hello there."]
    assert client.engine.calls == []
    assert server.mt("word", "en", "en", "a sentence") == "word"
    assert client.engine.calls == []


def _in_thread(fn, seconds):
    """fn()'s result, or None when it is still running after `seconds` (the thread is left to finish)."""
    import threading

    out = {}
    t = threading.Thread(target=lambda: out.setdefault("r", fn()), daemon=True)
    t.start()
    t.join(seconds)
    return out.get("r")


@pytest.fixture()
def translator_loading(client):
    """The translator still loading: no engine yet, the ready flag unset."""
    engine = server.engines.translator
    server.engines.translator = None
    server.engines.ready.clear()
    yield client
    server.engines.translator = engine
    server.engines.ready.set()


def test_lookup_answers_from_the_dictionary_while_the_translator_loads(translator_loading):
    resp = _in_thread(lambda: translator_loading.post("/lookup", json={"word": "économies", "sentence": "Les économies d'énergie."}), 10)
    assert resp is not None, "/lookup waited for the translator"
    r = resp.json()
    assert "economy" in [g for s in r["senses"] for g in s["glosses"]]
    assert r["mtGloss"] == ""


def test_translate_fails_fast_while_the_translator_loads_and_health_still_answers(translator_loading, monkeypatch):
    assert server.READY_WAIT <= 5
    monkeypatch.setattr(server, "READY_WAIT", 0.2)  # the wait itself, shortened for the test
    resp = _in_thread(lambda: translator_loading.post("/translate", json={"sentences": ["Bonjour."]}), 8)
    assert resp is not None, "/translate held its thread while the translator loads"
    assert resp.status_code == 503 and "loading" in resp.json()["detail"]
    health = translator_loading.get("/health").json()
    assert health["ok"] is False and health["message"].startswith("Loading")


def test_a_full_cache_never_blanks_what_this_request_translated_or_had(client, monkeypatch):
    monkeypatch.setattr(server, "_CACHE_MAX", 3)
    assert client.post("/translate", json={"sentences": ["a", "b", "c"]}).json()["translations"] == ["EN<a>", "EN<b>", "EN<c>"]
    assert client.post("/translate", json={"sentences": ["a", "d"]}).json()["translations"] == ["EN<a>", "EN<d>"]
    # More new sentences than the cache holds: each still comes back.
    out = client.post("/translate", json={"sentences": ["w", "x", "y", "z"]}).json()["translations"]
    assert out == ["EN<w>", "EN<x>", "EN<y>", "EN<z>"]
    assert len(server._cache) == 3


EMOJI_TOKENS = [  # Stanza's tokens of "😀 il y, a", in code points
    {"text": "😀", "start": 0, "end": 1, "parts": [{"text": "😀", "lemma": "😀", "upos": "SYM", "feats": None}]},
    {"text": "il", "start": 2, "end": 4, "parts": [{"text": "il", "lemma": "il", "upos": "PRON", "feats": None}]},
    {"text": "y", "start": 5, "end": 6, "parts": [{"text": "y", "lemma": "y", "upos": "PRON", "feats": None}]},
    {"text": ",", "start": 6, "end": 7, "parts": [{"text": ",", "lemma": ",", "upos": "PUNCT", "feats": None}]},
    {"text": "a", "start": 8, "end": 9, "parts": [{"text": "a", "lemma": "avoir", "upos": "VERB", "feats": None}]},
]


def test_a_punctuation_token_at_the_offset_is_never_the_clicked_word():
    assert server.find_token(EMOJI_TOKENS, "y", 5)["text"] == "y"
    # An offset counted in UTF-16 (one past) lands on the comma: the word itself is found instead.
    assert server.find_token(EMOJI_TOKENS, "y", 6)["text"] == "y"


def test_lookup_after_an_emoji_analyses_the_clicked_word(client, monkeypatch):
    monkeypatch.setattr(analysis, "ensure_analysis", lambda lang: "ready")
    monkeypatch.setattr(analysis, "analyse", lambda sentence, lang: EMOJI_TOKENS)
    server._analysis_failed.clear()
    for offset in (5, 6):
        r = client.post("/lookup", json={"word": "y", "sentence": "😀 il y, a", "offset": offset}).json()
        assert [p["text"] for p in r["parts"]] == ["y"] and r["pos"] == "PRON"
