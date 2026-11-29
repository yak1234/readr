"""Tests for phrase snapping (/phrase): a temp French dictionary and fake Stanza tokens, no models, no network:
    python -m pytest test_phrase.py
"""

import gzip
import json
import sqlite3

import pytest
from fastapi.testclient import TestClient

import analysis
import build_dict
import dictionaries
import phrases
import server

ENTRIES = [
    {"word": "mettre en cause", "pos": "verb", "senses": [{"glosses": ["to call into question"]}, {"glosses": ["to implicate"]}]},
    {"word": "en cause", "pos": "adv", "senses": [{"glosses": ["at issue"]}]},
    {"word": "ministre", "pos": "noun", "senses": [{"glosses": ["minister"]}]},
    {"word": "élève", "pos": "noun", "senses": [{"glosses": ["pupil"]}]},
]


def tok(text, start, lemma=None):
    return {"text": text, "start": start, "end": start + len(text), "parts": [{"text": text, "lemma": lemma or text, "upos": "NOUN", "feats": None}]}


def stanza_tokens(sentence, lemmas=None):
    """What analysis.analyse returns for a sentence of space-separated words (punctuation split off)."""
    lemmas, out, pos = lemmas or {}, [], 0
    for word in sentence.split(" "):
        bare = word.rstrip(".,")
        out.append(tok(bare, pos, lemmas.get(bare)))
        if bare != word:
            out.append(tok(word[len(bare):], pos + len(bare)))
        pos += len(word) + 1
    return out


LEMMAS = {"mis": "mettre", "ministre": "ministre"}


def build_dictionary(tmp_path, lang, name, entries):
    src = tmp_path / f"{lang}.jsonl.gz"
    with gzip.open(src, "wt", encoding="utf-8") as fh:
        for e in entries:
            fh.write(json.dumps({**e, "lang": name, "lang_code": lang}, ensure_ascii=False) + "\n")
    build_dict.build(src, lang, dictionaries.dict_path(lang))


@pytest.fixture()
def data_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(dictionaries, "DATA_DIR", tmp_path / "data")
    (tmp_path / "data").mkdir()
    server.engines.dictionaries = {}
    server._analysis_failed.clear()
    monkeypatch.setattr(analysis, "model_ready", lambda lang: True)
    yield tmp_path
    server.engines.dictionaries = {}
    server._analysis_failed.clear()


@pytest.fixture()
def phrase_client(data_dir, monkeypatch):
    build_dictionary(data_dir, "fr", "French", ENTRIES)
    monkeypatch.setattr(analysis, "analyse", lambda sentence, lang: stanza_tokens(sentence, LEMMAS))
    return TestClient(server.app)


SENTENCE = "Il a mis en cause le ministre"


def post(client, sentence, selected, lang="fr", **over):
    start = sentence.index(selected)
    body = {"lang": lang, "sentence": sentence, "start": start, "end": start + len(selected), **over}
    return client.post("/phrase", json=body)


def test_snaps_inflected_selection(phrase_client):
    r = post(phrase_client, SENTENCE, "cause").json()
    assert SENTENCE[r["start"] : r["end"]] == "mis en cause"
    assert r["form"] == "mettre en cause"
    assert r["definition"] == "to call into question"
    assert r["snapped"] is True


def test_prefers_longest(phrase_client):
    r = post(phrase_client, SENTENCE, "en").json()
    assert SENTENCE[r["start"] : r["end"]] == "mis en cause"  # not "en cause"


def test_never_moves_selection(phrase_client):
    r = post(phrase_client, SENTENCE, "ministre").json()
    assert (r["start"], r["end"]) == (SENTENCE.index("ministre"), len(SENTENCE))
    assert r["form"] == "ministre" and r["snapped"] is False
    assert r["definition"] == "minister"


def test_selection_inside_a_word_covers_the_whole_phrase(phrase_client):
    r = post(phrase_client, SENTENCE, "aus").json()  # "cause"
    assert SENTENCE[r["start"] : r["end"]] == "mis en cause"


def test_stanza_down_surface_only(phrase_client, monkeypatch):
    def boom(sentence, lang):
        raise RuntimeError("model will not load")

    monkeypatch.setattr(analysis, "analyse", boom)
    r = post(phrase_client, "Ils ont mettre en cause", "cause")  # surface "mettre en cause" is a headword
    assert r.status_code == 200 and r.json()["form"] == "mettre en cause" and r.json()["snapped"] is True
    r = post(phrase_client, SENTENCE, "cause").json()  # "mis" cannot be lemmatised: only "en cause" matches
    assert SENTENCE[r["start"] : r["end"]] == "en cause" and r["snapped"] is True
    assert server.analysis_broken("fr")
    monkeypatch.setattr(analysis, "analyse", lambda *a: pytest.fail("analysis during the cooldown"))
    assert post(phrase_client, SENTENCE, "cause").status_code == 200


def test_no_models_or_no_dictionary_never_errors(phrase_client, monkeypatch):
    monkeypatch.setattr(analysis, "model_ready", lambda lang: False)
    assert post(phrase_client, SENTENCE, "cause").json()["form"] == "en cause"
    r = post(phrase_client, "Er hat Mut", "Mut", lang="de")  # no German dictionary on disk
    assert r.status_code == 200 and r.json() == {"start": 7, "end": 10, "form": "Mut", "definition": "", "snapped": False, "ready": False}


def test_ready_only_with_a_dictionary_or_an_analysis(phrase_client, monkeypatch):
    """While a first run is still downloading, the form is just the text as selected: `ready` says so,
    and the app adds no card (one keyed on "mis" now would be a duplicate of "mettre" later)."""
    assert post(phrase_client, SENTENCE, "mis").json()["ready"] is True  # dictionary and analysis
    monkeypatch.setattr(analysis, "model_ready", lambda lang: False)
    assert post(phrase_client, SENTENCE, "mis").json()["ready"] is True  # the dictionary alone
    monkeypatch.setattr(analysis, "model_ready", lambda lang: True)
    monkeypatch.setattr(analysis, "analyse", lambda sentence, lang: stanza_tokens(sentence, LEMMAS))
    r = post(phrase_client, "Er hat Mut", "Mut", lang="de")  # no German dictionary, but an analysis
    assert r.json()["ready"] is True
    monkeypatch.setattr(analysis, "model_ready", lambda lang: False)
    r = post(phrase_client, "Er hat Mut", "Mut", lang="de")  # neither
    assert r.json()["ready"] is False and r.json()["form"] == "Mut"


def test_offsets_outside_the_sentence_are_rejected(phrase_client):
    n = len(SENTENCE)
    for start, end in [(0, n + 1), (-1, 3), (5, 5), (6, 2), (n, n + 3)]:
        r = phrase_client.post("/phrase", json={"lang": "fr", "sentence": SENTENCE, "start": start, "end": end})
        assert r.status_code == 400, (start, end)


def test_offsets_are_characters_after_astral_and_decomposed_text(phrase_client):
    sentence = "😀 Cet élève a mis en cause"  # an emoji, then NFD accents, before the phrase
    r = post(phrase_client, sentence, "cause").json()
    assert sentence[r["start"] : r["end"]] == "mis en cause"
    r = post(phrase_client, sentence, "élève").json()  # NFD selection finds the NFC headword
    assert sentence[r["start"] : r["end"]] == "élève" and r["definition"] == "pupil"


# Wiktionary lists inflected spellings as entries of their own that only point at the lemma ("form of").
FORM_OF_ENTRIES = ENTRIES + [
    {"word": "mis en cause", "pos": "verb", "senses": [{"glosses": ["past participle of mettre en cause"], "form_of": [{"word": "mettre en cause"}]}]},
    {"word": "mettre", "pos": "verb", "senses": [{"glosses": ["to put"]}]},
    {"word": "mis", "pos": "verb", "senses": [{"glosses": ["past participle of mettre"], "form_of": [{"word": "mettre"}]}]},
]


def test_a_form_of_hit_gives_its_lemma_and_the_lemma_gloss(data_dir, monkeypatch):
    build_dictionary(data_dir, "fr", "French", FORM_OF_ENTRIES)
    monkeypatch.setattr(analysis, "analyse", lambda sentence, lang: stanza_tokens(sentence, LEMMAS))
    client = TestClient(server.app)
    r = post(client, SENTENCE, "cause").json()  # the surface "mis en cause" is the form-of entry
    assert SENTENCE[r["start"] : r["end"]] == "mis en cause"
    assert (r["form"], r["definition"], r["snapped"]) == ("mettre en cause", "to call into question", True)

    monkeypatch.setattr(analysis, "model_ready", lambda lang: False)  # no lemmas: only the surface form-of entry
    r = post(client, SENTENCE, "cause").json()
    assert (r["form"], r["definition"]) == ("mettre en cause", "to call into question")
    r = post(client, "Il a mis le livre ici", "mis").json()  # a single inflected word
    assert (r["form"], r["definition"], r["snapped"]) == ("mettre", "to put", False)


def test_lookup_keys_resolves_form_of_entries(data_dir):
    build_dictionary(data_dir, "fr", "French", FORM_OF_ENTRIES)
    conn = sqlite3.connect(dictionaries.dict_path("fr"))
    found = dictionaries.lookup_keys(conn, ["mis en cause", "mis", "ministre", "absent"])
    assert found["mis en cause"] == {"word": "mettre en cause", "glosses": ["to call into question", "to implicate"], "via": "mis en cause"}
    assert found["mis"]["word"] == "mettre" and found["mis"]["glosses"] == ["to put"]
    assert found["ministre"] == {"word": "ministre", "glosses": ["minister"]}
    assert "absent" not in found


def test_arabic_clitic_hits_through_its_vocalised_lemma(data_dir, monkeypatch):
    """وبيت ("and a house") is not a headword; Stanza splits off و and gives the vocalised lemma بَيْت,
    whose bare key is the dictionary's بيت."""
    build_dictionary(data_dir, "ar", "Arabic", [{"word": "بيت", "pos": "noun", "senses": [{"glosses": ["house"]}]}])
    sentence = "زار الوزير وبيت المدير"

    def analyse(text, lang):
        out = []
        for word in text.split(" "):
            start = text.index(word)
            parts = [{"text": word, "lemma": word, "upos": "NOUN", "feats": None}]
            if word == "وبيت":
                parts = [{"text": "و", "lemma": "وَ", "upos": "CCONJ", "feats": None}, {"text": "بيت", "lemma": "بَيْت", "upos": "NOUN", "feats": None}]
            out.append({"text": word, "start": start, "end": start + len(word), "parts": parts})
        return out

    monkeypatch.setattr(analysis, "analyse", analyse)
    client = TestClient(server.app)
    assert "وبيت" not in dictionaries.lookup_keys(sqlite3.connect(dictionaries.dict_path("ar")), [build_dict.norm_key("وبيت")])
    r = post(client, sentence, "وبيت", lang="ar").json()
    assert sentence[r["start"] : r["end"]] == "وبيت"
    assert r["definition"] == "house" and r["snapped"] is False
    assert build_dict.norm_key(r["form"]) == "بيت"


# --------------------------------------------------------------------------- the pure search


def toks(sentence, lemmas=None):
    return phrases.tokens_from_analysis(sentence, stanza_tokens(sentence, lemmas))


def test_spans_contain_the_selection_longest_first_then_leftmost():
    assert phrases.spans(5, 2, 3, max_len=3) == [(0, 3), (1, 4), (2, 5), (1, 3), (2, 4)]


def test_spans_never_exceed_the_limit_or_the_sentence_and_skip_single_tokens():
    got = phrases.spans(10, 4, 5, max_len=6)
    assert all(2 <= b - a <= 6 and a <= 4 and b >= 5 for a, b in got)
    assert phrases.spans(2, 0, 2, max_len=6) == [(0, 2)]
    assert phrases.spans(10, 0, 8, max_len=6) == []  # a selection wider than any phrase


def test_snap_picks_longest_and_asks_the_dictionary_once():
    calls = []

    def lookup(keys):
        calls.append(list(keys))
        return {"en cause": {"word": "en cause", "glosses": []}, "mettre en cause": {"word": "mettre en cause", "glosses": []}}

    sentence = "Il a mis en cause le ministre"
    hit = phrases.snap(sentence, toks(sentence, LEMMAS), 3, 4, lookup, key=str.lower)
    assert (hit.first, hit.end) == (2, 5) and hit.entry["word"] == "mettre en cause"
    assert len(calls) == 1 and len(set(calls[0])) == len(calls[0])


def test_snap_leftmost_wins_a_tie():
    sentence = "a b c d"
    hit = phrases.snap(sentence, toks(sentence), 1, 3, lambda keys: {"a b c": {"word": "x"}, "b c d": {"word": "y"}}, key=str.lower)
    assert hit.entry["word"] == "x"


def test_snap_returns_none_without_a_hit():
    sentence = "a b c"
    assert phrases.snap(sentence, toks(sentence), 1, 2, lambda keys: {}, key=str.lower) is None


def test_phrases_do_not_cross_punctuation():
    sentence = "il a mis, en cause"
    hit = phrases.snap(sentence, toks(sentence), 3, 4, lambda keys: {"mis en cause": {"word": "x"}}, key=str.lower)
    assert hit is None


def test_a_selection_cut_mid_word_takes_the_whole_words(phrase_client):
    # Dragging rarely lands on word edges: "e ministr" means "le ministre", never a card for half a word.
    r = post(phrase_client, SENTENCE, "e ministr").json()
    assert SENTENCE[r["start"] : r["end"]] == "le ministre"
    assert r["form"] == "le ministre" and r["snapped"] is False
    one = post(phrase_client, SENTENCE, "inistr").json()
    assert SENTENCE[one["start"] : one["end"]] == "ministre" and one["form"] == "ministre"
