"""Tests for Stanza word analysis (a fake pipeline and a fake downloader; no models, no network):
    python -m pytest test_analysis.py
"""

import sys

import gzip
import json
import sqlite3
import threading
from pathlib import Path
from types import SimpleNamespace as NS

import pytest
from fastapi.testclient import TestClient

import analysis
import arabic
import build_dict
import dictionaries
import server

FIXTURE = Path(__file__).parent / "fixtures" / "kaikki-ar-sample.jsonl.gz"


# --------------------------------------------------------------------------- fakes


def word(text, lemma=None, upos="X", feats=None):
    return NS(text=text, lemma=lemma, upos=upos, feats=feats)


def tok(text, start, *words):
    return NS(text=text, start_char=start, end_char=start + len(text), words=list(words) or [word(text, text)])


class FakePipeline:
    """Stands in for stanza.Pipeline: `sentences` maps text -> list of tokens."""

    def __init__(self, lang, sentences):
        self.lang, self.sentences, self.calls = lang, sentences, []

    def __call__(self, text):
        self.calls.append(text)
        toks = self.sentences.get(text.removesuffix(" .")) or [tok(text, 0)]
        if text.endswith(" ."):  # the full stop analyse() appended, as a token of its own
            toks = toks + [tok(".", len(text) - 1, word(".", ".", "PUNCT"))]
        return NS(sentences=[NS(tokens=toks)])


AR = {
    "رأيت والمزارعين": [
        tok("رأيت", 0, word("رأيت", "رَأَى", "VERB")),
        tok("والمزارعين", 5, word("و", "و", "CCONJ"), word("مُزَارِع", "مُزَارِع", "NOUN", "Case=Gen|Number=Plur")),
    ],
    "وبمساعدتهم": [
        tok("وبمساعدتهم", 0, word("و", "و", "CCONJ"), word("ب", "ب", "ADP"),
            word("مُسَاعَدَة", "مُسَاعَدَة", "NOUN"), word("هم", "هو", "PRON")),
    ],
}
FR = {
    "Il mettait la table.": [
        tok("Il", 0, word("Il", "il", "PRON")),
        tok("mettait", 3, word("mettait", "mettre", "VERB", "Mood=Ind|Tense=Imp|VerbForm=Fin")),
        tok("la", 11, word("la", "le", "DET")),
        tok("table", 14, word("table", "table", "NOUN")),
        tok(".", 19, word(".", ".", "PUNCT")),
    ],
}


@pytest.fixture()
def stanza_home(tmp_path, monkeypatch):
    """Fresh analysis state under a temp model dir with a fake downloader and pipeline builder."""
    monkeypatch.setattr(analysis, "MODEL_DIR", tmp_path / "stanza")
    analysis._reset()
    env = NS(downloads=[], built=[], gate=None, fail=set(), sentences={"ar": AR, "fr": FR})

    def download(lang):
        env.downloads.append(lang)
        if env.gate:
            env.gate.wait(5)
        if lang in env.fail:
            raise OSError("network down")
        (analysis.MODEL_DIR / analysis.stanza_code(lang)).mkdir(parents=True, exist_ok=True)

    def build(lang):
        env.built.append(lang)
        return FakePipeline(lang, env.sentences.get(lang, {}))

    monkeypatch.setattr(analysis, "_download", download)
    monkeypatch.setattr(analysis, "_build_pipeline", build)
    monkeypatch.setattr(analysis, "_supported", lambda lang: lang != "bo")
    yield env
    analysis._reset()


def install(env, *langs):
    for lang in langs:
        analysis.mark_ready(lang)


def wait_status(lang, want="ready", timeout=5):
    done = threading.Event()
    for _ in range(int(timeout * 100)):
        if analysis.ensure_analysis(lang) == want:
            return True
        done.wait(0.01)
    return False


# --------------------------------------------------------------------------- pure helpers


def test_pick_part_prefers_the_content_word():
    token = {"text": "والمزارعين", "start": 0, "end": 10, "parts": [
        {"text": "و", "lemma": "و", "upos": "CCONJ", "feats": None},
        {"text": "مُزَارِع", "lemma": "مُزَارِع", "upos": "NOUN", "feats": None},
    ]}
    assert analysis.pick_part(token)["upos"] == "NOUN"


def test_pick_part_falls_back_to_the_longest_part():
    token = {"parts": [
        {"text": "في", "lemma": "في", "upos": "ADP", "feats": None},
        {"text": "هذا", "lemma": "هذا", "upos": "DET", "feats": None},
    ]}
    assert analysis.pick_part(token)["text"] == "هذا"
    assert analysis.pick_part({"parts": [{"text": "x", "lemma": "x", "upos": "VERB", "feats": None}]})["upos"] == "VERB"


def test_arabic_normalise_strips_marks_and_unifies_alef():
    assert arabic.normalise("مُزَارِع") == arabic.normalise("مزارع") == "مزارع"
    assert arabic.normalise("أحمد") == arabic.normalise("إحمد") == arabic.normalise("آحمد") == "احمد"
    assert arabic.normalise("كلمـــة") == "كلمة"  # tatweel
    assert arabic.normalise("هٰذا") == "هذا"  # dagger alif
    assert arabic.normalise("économie") == "économie"  # NFC


def test_stanza_codes():
    assert analysis.stanza_code("zh") == "zh-hans"
    assert analysis.stanza_code("zh-Hant") == "zh-hant"
    assert analysis.stanza_code("fr") == "fr"


def test_mwt_is_requested_only_where_the_language_has_it():
    res = {"ar": {"mwt": {}, "pos": {}, "lemma": {}, "tokenize": {}}, "zh-hans": {"pos": {}, "lemma": {}, "tokenize": {}}, "no": {"alias": "nb"}, "nb": {"pos": {}, "tokenize": {}}}
    assert analysis.processors_for(res, "ar") == "tokenize,mwt,pos,lemma"
    assert analysis.processors_for(res, "zh-hans") == "tokenize,pos,lemma"
    assert analysis.processors_for(res, "no") == "tokenize,pos"  # alias followed; no lemma model


# --------------------------------------------------------------------------- analyse


def test_analyse_returns_tokens_with_parts(stanza_home):
    install(stanza_home, "ar")
    tokens = analysis.analyse("رأيت والمزارعين", "ar")
    assert [t["text"] for t in tokens] == ["رأيت", "والمزارعين"]
    t = tokens[1]
    assert (t["start"], t["end"]) == (5, 15)
    assert [p["text"] for p in t["parts"]] == ["و", "مُزَارِع"]
    assert t["parts"][1] == {"text": "مُزَارِع", "lemma": "مُزَارِع", "upos": "NOUN", "feats": "Case=Gen|Number=Plur"}


def test_analyse_without_a_model_does_not_download(stanza_home):
    assert analysis.analyse("Il mettait la table.", "fr") == []
    assert stanza_home.downloads == [] and stanza_home.built == []


def test_sentences_are_cached_per_language(stanza_home):
    install(stanza_home, "fr")
    a = analysis.analyse("Il mettait la table.", "fr")
    b = analysis.analyse("Il mettait la table.", "fr")
    assert a == b
    assert analysis._pipelines["fr"].calls == ["Il mettait la table."]


def test_unpunctuated_text_gets_a_full_stop_so_clitics_split(stanza_home):
    install(stanza_home, "ar")
    tokens = analysis.analyse("وبمساعدتهم", "ar")
    assert analysis._pipelines["ar"].calls == ["وبمساعدتهم ."]
    assert [t["text"] for t in tokens] == ["وبمساعدتهم"]  # the added stop is not reported
    assert len(tokens[0]["parts"]) == 4


def test_sentence_cache_is_bounded_to_500(stanza_home):
    install(stanza_home, "fr")
    for i in range(520):
        analysis.analyse(f"phrase {i}", "fr")
    assert len(analysis._cache) == 500
    assert ("fr", "phrase 0") not in analysis._cache and ("fr", "phrase 519") in analysis._cache


def test_pipelines_load_lazily_and_keep_only_three_languages(stanza_home):
    install(stanza_home, "ar", "fr", "en", "es")
    assert stanza_home.built == []
    for lang in ("ar", "fr", "en"):
        analysis.analyse("x", lang)
    assert analysis.loaded() == ["ar", "fr", "en"]
    analysis.analyse("y", "ar")  # ar is now most recent; fr is the least recently used
    analysis.analyse("z", "es")
    assert analysis.loaded() == ["en", "ar", "es"]
    assert stanza_home.built == ["ar", "fr", "en", "es"]


def test_evicted_pipeline_is_freed(stanza_home):
    import gc
    import weakref

    install(stanza_home, "ar", "fr", "en", "es")
    analysis.analyse("x", "ar")
    ref = weakref.ref(analysis._pipelines["ar"])
    for lang in ("fr", "en", "es"):
        analysis.analyse("x", lang)
    gc.collect()
    assert ref() is None


def test_warm_loads_in_the_background_without_downloading(stanza_home):
    install(stanza_home, "fr")
    analysis.warm("fr").join(5)
    assert analysis.loaded() == ["fr"]
    analysis.warm("ar").join(5)  # no model on disk: nothing to load, nothing to fetch
    assert analysis.loaded() == ["fr"] and stanza_home.downloads == []


def test_concurrent_first_use_builds_one_pipeline(stanza_home):
    install(stanza_home, "fr")
    ts = [threading.Thread(target=analysis.analyse, args=("x", "fr")) for _ in range(6)]
    [t.start() for t in ts]
    [t.join(5) for t in ts]
    assert stanza_home.built == ["fr"]


# --------------------------------------------------------------------------- ensure_analysis


def test_ensure_downloads_once_in_background_then_ready(stanza_home):
    stanza_home.gate = threading.Event()
    assert analysis.ensure_analysis("ar") == "downloading"
    assert analysis.ensure_analysis("ar") == "downloading"
    stanza_home.gate.set()
    assert wait_status("ar")
    assert stanza_home.downloads == ["ar"]
    assert analysis.analyse("رأيت والمزارعين", "ar")  # usable straight after


def test_ensure_never_downloads_for_languages_stanza_lacks_or_unknown(stanza_home):
    assert analysis.ensure_analysis("bo") == "unavailable"
    assert analysis.ensure_analysis("xx") == "unavailable"
    assert stanza_home.downloads == []


def test_english_analysis_is_allowed(stanza_home):
    assert analysis.ensure_analysis("en") == "downloading"
    assert wait_status("en") and stanza_home.downloads == ["en"]


def test_failed_download_has_a_cooldown(stanza_home, monkeypatch):
    stanza_home.fail.add("fr")
    clock = [1000.0]
    monkeypatch.setattr(analysis, "_now", lambda: clock[0])
    analysis.ensure_analysis("fr")
    assert wait_status("fr", "unavailable")
    assert analysis.ensure_analysis("fr") == "unavailable"
    assert stanza_home.downloads == ["fr"]
    stanza_home.fail.clear()
    clock[0] += analysis.COOLDOWN + 1
    assert analysis.ensure_analysis("fr") == "downloading" or stanza_home.downloads == ["fr", "fr"]
    assert wait_status("fr") and len(stanza_home.downloads) == 2


def test_partial_download_is_not_ready(stanza_home):
    (analysis.MODEL_DIR / "fr").mkdir(parents=True)  # a directory without the ready marker
    assert not analysis.model_ready("fr")


def test_core_set_is_downloaded_to_disk_only(stanza_home):
    install(stanza_home, "fr")
    analysis.predownload_core().join(10)
    assert stanza_home.downloads == ["ar", "zh", "en", "ru", "es"]
    assert stanza_home.built == [] and analysis.loaded() == []  # memory stays lazy
    stanza_home.downloads.clear()
    analysis.predownload_core().join(10)
    assert stanza_home.downloads == []  # everything on disk: a no-op


def test_core_download_survives_one_failure(stanza_home):
    stanza_home.fail.add("ar")
    analysis.predownload_core().join(10)
    assert "ru" in stanza_home.downloads and analysis.model_ready("ru") and not analysis.model_ready("ar")


# --------------------------------------------------------------------------- /lookup


class Stub:
    def __init__(self):
        self.calls = []

    def translate(self, items, src, tgt):
        out = []
        for text, context in items:
            self.calls.append((text, src, tgt))
            out.append(f"{tgt.upper()}<{text}>")
        return out


@pytest.fixture()
def client(stanza_home, tmp_path, monkeypatch):
    monkeypatch.setattr(dictionaries, "DATA_DIR", tmp_path / "data")
    dictionaries._reset()
    server.engines.dictionaries.clear()
    server.engines.translator = Stub()
    server.engines.ready.set()
    server._cache.clear()
    c = TestClient(server.app)
    c.env = stanza_home
    yield c
    dictionaries._reset()
    server.engines.dictionaries.clear()


def fr_dictionary():
    entries = [
        {"word": "mettre", "lang": "French", "lang_code": "fr", "pos": "verb", "senses": [{"glosses": ["to put"]}, {"glosses": ["to place"]}]},
        {"word": "mettait", "lang": "French", "lang_code": "fr", "pos": "verb",
         "senses": [{"glosses": ["first-person singular imperfect of mettre"], "form_of": [{"word": "mettre"}]}]},
        {"word": "table", "lang": "French", "lang_code": "fr", "pos": "noun", "senses": [{"glosses": ["table"]}]},
    ]
    src = dictionaries.DATA_DIR / "fr.jsonl.gz"
    src.parent.mkdir(parents=True, exist_ok=True)
    with gzip.open(src, "wt", encoding="utf-8") as fh:
        fh.writelines(json.dumps(e, ensure_ascii=False) + "\n" for e in entries)
    build_dict.build(src, "fr", dictionaries.dict_path("fr"))


def test_lookup_arabic_clitic_word_finds_the_lemma_entry(client):
    build_dict.build(FIXTURE, "ar", dictionaries.dict_path("ar"))
    install(client.env, "ar")
    r = client.post("/lookup", json={"word": "والمزارعين", "sentence": "رأيت والمزارعين", "lang": "ar", "tgt": "en"}).json()
    assert [g for s in r["senses"] for g in s["glosses"]] == ["farmer"]
    assert [p["text"] for p in r["parts"]] == ["و", "مُزَارِع"]
    assert r["lemma"] == "مُزَارِع" and r["pos"] == "NOUN" and r["morph"] == {"Case": "Gen", "Number": "Plur"}
    assert r["analysis"] == "ready" and r["ipa"] == "/mu.zaː.rik/"


def test_lookup_arabic_four_part_word_uses_the_noun(client):
    build_dict.build(FIXTURE, "ar", dictionaries.dict_path("ar"))
    install(client.env, "ar")
    r = client.post("/lookup", json={"word": "وبمساعدتهم", "sentence": "وبمساعدتهم", "lang": "ar", "tgt": "en"}).json()
    assert [p["text"] for p in r["parts"]] == ["و", "ب", "مُسَاعَدَة", "هم"]
    assert [g for s in r["senses"] for g in s["glosses"]] == ["help", "assistance"]


def test_lookup_offset_picks_the_clicked_occurrence(client):
    install(client.env, "ar")
    client.env.sentences["ar"] = {"a a": [tok("a", 0, word("a", "first", "NOUN")), tok("a", 2, word("a", "second", "NOUN"))]}
    r = client.post("/lookup", json={"word": "a", "sentence": "a a", "lang": "ar", "offset": 2}).json()
    assert r["lemma"] == "second"
    r = client.post("/lookup", json={"word": "a", "sentence": "a a", "lang": "ar"}).json()
    assert r["lemma"] == "first"  # no offset: the first match


def test_lookup_french_resolves_through_the_stanza_lemma(client):
    fr_dictionary()
    install(client.env, "fr")
    r = client.post("/lookup", json={"word": "mettait", "sentence": "Il mettait la table.", "lang": "fr", "tgt": "en"}).json()
    assert r["lemma"] == "mettre" and r["pos"] == "VERB"
    assert [g for s in r["senses"] for g in s["glosses"]] == ["to put", "to place"]
    assert r["mtGloss"] == "EN<mettre>"  # verbs are glossed from the infinitive
    assert [p["text"] for p in r["parts"]] == ["mettait"]


def test_lookup_without_a_model_falls_back_and_asks_for_one(client):
    fr_dictionary()
    r = client.post("/lookup", json={"word": "mettait", "sentence": "Il mettait la table.", "lang": "fr"}).json()
    assert r["analysis"] == "downloading" and r["parts"] == []
    # The dictionary's own form-of link still finds the lemma.
    assert r["lemma"] == "mettre" and r["senses"][0]["glosses"][0] == "to put"


def test_lookup_reports_unavailable_analysis(client):
    r = client.post("/lookup", json={"word": "ཀ", "sentence": "", "lang": "bo"}).json()
    assert r["analysis"] == "unavailable"


def test_ensure_endpoint_also_asks_for_the_analysis_model(client, monkeypatch):
    monkeypatch.setattr(dictionaries, "ensure", lambda lang: "ready")
    body = client.post("/dictionaries/ensure", json={"lang": "ar"}).json()
    assert body == {"lang": "ar", "status": "ready", "analysis": "downloading"}


def test_warm_endpoint_never_downloads(client):
    install(client.env, "fr")
    assert client.post("/analysis/warm", json={"lang": "fr"}).json() == {"lang": "fr", "analysis": "ready"}
    assert client.post("/analysis/warm", json={"lang": "ar"}).json() == {"lang": "ar", "analysis": "unavailable"}
    assert client.env.downloads == []


def test_health_reports_stanza(client):
    body = client.get("/health").json()
    assert "stanza" in body and "spacy" not in body


def build_lines(entries, lang="ar"):
    out = dictionaries.dict_path(lang)
    build_dict.build(iter(json.dumps(e, ensure_ascii=False) for e in entries), lang, out)
    return server.Dictionary(out)


def ar(word, pos, senses, **extra):
    return {"word": word, "lang": "Arabic", "lang_code": "ar", "pos": pos, "senses": senses, **extra}


def test_vocalised_lemma_follows_its_own_form_of_link_not_its_look_alikes(client):
    d = build_lines([
        ar("مُزَارِع", "verb", [{"glosses": ["active participle of زارع"], "form_of": [{"word": "زارع"}]}]),
        ar("مَزَارِع", "noun", [{"glosses": ["plural of مَزْرَعَة"], "form_of": [{"word": "مزرعة"}]}]),
        ar("زارع", "verb", [{"glosses": ["to cultivate"]}, {"glosses": ["to farm"]}]),
        ar("مزرعة", "noun", [{"glosses": ["farm"]}]),
    ])
    senses, _ = server.senses_for(d, "المزارعين", "مُزَارِع", "NOUN")
    assert [g for s in senses for g in s["glosses"]] == ["to cultivate", "to farm"]


def test_a_form_of_entry_with_its_own_glosses_still_counts(client):
    d = build_lines([
        ar("حكومة", "noun", [{"glosses": ["verbal noun of حَكَمَ (form I)"], "form_of": [{"word": "حَكَمَ"}]}, {"glosses": ["government"], "form_of": [{"word": "حَكَمَ"}]}]),
        ar("حُكُومَة", "verb", [{"glosses": ["verbal noun of حَكَمَ"], "form_of": [{"word": "حكم"}]}]),
        ar("حكم", "verb", [{"glosses": ["to rule"]}]),
    ])
    senses, _ = server.senses_for(d, "الحكومة", "حُكُومَة", "NOUN")
    assert [g for s in senses for g in s["glosses"]] == ["government"]


# --------------------------------------------------------------------------- cross-process guard and threads


def test_model_download_lock_is_exclusive(stanza_home):
    a = analysis.try_lock(analysis.MODEL_DIR / ".download.lock")
    assert a is not None and analysis.try_lock(analysis.MODEL_DIR / ".download.lock") is None
    analysis.unlock(a)
    b = analysis.try_lock(analysis.MODEL_DIR / ".download.lock")
    assert b is not None
    analysis.unlock(b)


def test_predownload_core_skips_when_another_process_holds_the_lock(stanza_home):
    held = analysis.try_lock(analysis.MODEL_DIR / ".core.lock")
    try:
        analysis.predownload_core().join(5)
        assert stanza_home.downloads == []
    finally:
        analysis.unlock(held)


def test_a_download_waits_for_the_other_process_then_skips_what_it_fetched(stanza_home):
    held = analysis.try_lock(analysis.MODEL_DIR / ".download.lock")
    t = threading.Thread(target=analysis._job, args=("fr",))
    analysis._running.add("fr")
    t.start()
    t.join(0.3)
    assert t.is_alive() and stanza_home.downloads == []  # blocked behind the other process
    analysis.mark_ready("fr")  # ...which finished fr meanwhile
    analysis.unlock(held)
    t.join(5)
    assert stanza_home.downloads == []


def test_torch_threads_are_bounded_once(monkeypatch):
    calls = []
    fake = NS(set_num_threads=lambda n: calls.append(("intra", n)), set_num_interop_threads=lambda n: calls.append(("inter", n)))
    monkeypatch.setitem(__import__("sys").modules, "torch", fake)
    monkeypatch.setattr(analysis, "_threads_set", False)
    monkeypatch.setattr(analysis.os, "cpu_count", lambda: 10)
    assert analysis.torch_threads() == 4
    analysis.configure_torch()
    analysis.configure_torch()
    assert calls == [("intra", 4), ("inter", 1)]
    monkeypatch.setattr(analysis.os, "cpu_count", lambda: 2)
    assert analysis.torch_threads() == 1


def test_a_failed_torch_import_is_retried_not_marked_done(monkeypatch):
    import sys

    monkeypatch.setattr(analysis, "_threads_set", False)
    monkeypatch.setitem(sys.modules, "torch", None)  # import raises ImportError
    with pytest.raises(ImportError):
        analysis.configure_torch()
    assert analysis._threads_set is False
    fake = NS(set_num_threads=lambda n: None, set_num_interop_threads=lambda n: None)
    monkeypatch.setitem(sys.modules, "torch", fake)
    analysis.configure_torch()
    assert analysis._threads_set is True


def test_interop_failure_is_logged_not_swallowed(monkeypatch, caplog):
    import logging
    import sys

    def refuse(n):
        raise RuntimeError("cannot set number of interop threads after parallel work has started")

    fake = NS(set_num_threads=lambda n: None, set_num_interop_threads=refuse)
    monkeypatch.setitem(sys.modules, "torch", fake)
    monkeypatch.setattr(analysis, "_threads_set", False)
    with caplog.at_level(logging.WARNING, logger="readr"):
        analysis.configure_torch()
    assert "interop" in caplog.text and analysis._threads_set is True


def test_health_reports_the_live_torch_thread_count(client, monkeypatch):
    import sys

    monkeypatch.setitem(sys.modules, "torch", NS(get_num_threads=lambda: 3))
    assert client.get("/health").json()["torchThreads"] == 3
    monkeypatch.delitem(sys.modules, "torch")
    assert client.get("/health").json()["torchThreads"] == analysis.torch_threads()  # not loaded: the planned bound


def test_models_shipped_with_the_app_are_used_and_downloads_go_to_the_users(tmp_path, monkeypatch):
    bundled, user = tmp_path / "app", tmp_path / "user"
    (bundled / "fr").mkdir(parents=True)
    (bundled / "fr" / analysis.READY_MARKER).touch()
    (bundled / "resources.json").write_text('{"fr": {"tokenize": {}, "mwt": {}, "pos": {}, "lemma": {}}, "de": {"tokenize": {}, "pos": {}}}')
    monkeypatch.setenv("READR_BUNDLED_STANZA", str(bundled))
    monkeypatch.setattr(analysis, "MODEL_DIR", user)
    assert analysis.model_ready("fr") and analysis._model_dir("fr") == bundled
    assert not analysis.model_ready("de") and analysis._model_dir("de") == user
    assert analysis._supported("de")  # known from the app's list before anything was downloaded
    analysis.mark_ready("de")
    assert (user / "de" / analysis.READY_MARKER).exists() and analysis.model_ready("de")
    assert not (bundled / "de").exists()  # nothing is ever written into the app


def test_thread_count_while_torch_is_still_being_imported(monkeypatch):
    # /health is asked while the models load: torch can be in sys.modules before it has finished importing.
    import types

    monkeypatch.setitem(sys.modules, "torch", types.ModuleType("torch"))
    assert analysis.live_torch_threads() == analysis.torch_threads()
