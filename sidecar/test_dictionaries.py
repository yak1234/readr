"""Tests for per-language dictionaries (fixture JSONL only; no network):
    python -m pytest test_dictionaries.py
"""

import gzip
import sqlite3
import zlib
import threading
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import build_dict
import dictionaries
import server

FIXTURE = Path(__file__).parent / "fixtures" / "kaikki-ar-sample.jsonl.gz"


@pytest.fixture()
def data_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(dictionaries, "DATA_DIR", tmp_path)
    dictionaries._reset()
    server.engines.dictionaries.clear()
    yield tmp_path
    dictionaries._reset()
    server.engines.dictionaries.clear()


@pytest.fixture()
def ar_db(data_dir):
    out = dictionaries.dict_path("ar")
    build_dict.build(FIXTURE, "ar", out)
    return out


def fixture_lines(lang):
    return iter(gzip.open(FIXTURE, "rt", encoding="utf-8").read().splitlines())


class Stub:
    def __init__(self):
        self.calls = []

    def translate(self, items, src, tgt):
        out = []
        for text, context in items:
            self.calls.append((text, src, tgt, list(context)))
            out.append(f"{tgt.upper()}<{text}>")
        return out


@pytest.fixture()
def client(data_dir):
    stub = Stub()
    server.engines.translator = stub
    server.engines.ready.set()
    server._cache.clear()
    c = TestClient(server.app)
    c.stub = stub
    return c


def wait_for(lang, want="ready", timeout=5):
    done = threading.Event()
    for _ in range(int(timeout * 100)):
        if dictionaries.ensure(lang) == want:
            return True
        done.wait(0.01)
    return False


def test_dict_path_is_per_language(data_dir):
    assert dictionaries.dict_path("ar") == data_dir / "ar-en.sqlite"


def test_build_keeps_lemma_and_only_that_language(ar_db):
    conn = sqlite3.connect(ar_db)
    keys = [r[0] for r in conn.execute("SELECT word FROM entries")]
    assert "مكتبة" in keys and "کتاب" not in keys  # the Persian entry is skipped


def test_resolve_lemma_includes_form_of_target(ar_db):
    conn = sqlite3.connect(ar_db)
    assert dictionaries.resolve_lemma(conn, "مكتبات") == ["مكتبات", "مكتبة"]
    assert dictionaries.resolve_lemma(conn, "مكتبة") == ["مكتبة"]
    assert dictionaries.resolve_lemma(conn, "غير") == ["غير"]


def test_resolve_lemma_keeps_alt_of_and_ignores_diacritics(ar_db):
    conn = sqlite3.connect(ar_db)
    assert "كِتَاب" in dictionaries.resolve_lemma(conn, "كتابا")
    assert dictionaries.resolve_lemma(conn, "مَكْتَبَات")[1] == "مكتبة"


def test_ensure_unknown_language_is_unavailable(data_dir):
    assert dictionaries.ensure("xx") == "unavailable"


def test_ensure_ready_when_file_exists(ar_db):
    assert dictionaries.ensure("ar") == "ready"


def test_ensure_downloads_once_in_background_then_ready(data_dir, monkeypatch):
    gate, calls = threading.Event(), []

    def slow(lang):
        calls.append(lang)
        gate.wait(5)
        return fixture_lines(lang)

    monkeypatch.setattr(dictionaries, "_fetch_lines", slow)
    assert dictionaries.ensure("ar") == "downloading"
    assert dictionaries.ensure("ar") == "downloading"
    gate.set()
    assert wait_for("ar")
    assert calls == ["ar"]
    assert dictionaries.dict_path("ar").exists()
    assert not list(data_dir.glob("*.building"))


def test_failed_download_is_unavailable_and_leaves_no_file(data_dir, monkeypatch):
    def boom(lang):
        raise dictionaries.Unavailable("404")

    monkeypatch.setattr(dictionaries, "_fetch_lines", boom)
    dictionaries.ensure("ar")
    assert wait_for("ar", "unavailable")
    assert not dictionaries.dict_path("ar").exists()


def test_lookup_arabic_returns_fixture_senses(client, ar_db):
    r = client.post("/lookup", json={"word": "مكتبات", "sentence": "ذهبت إلى المكتبات.", "lang": "ar", "tgt": "en"}).json()
    glosses = [g for s in r["senses"] for g in s["glosses"]]
    assert glosses == ["library", "bookshop"]
    assert r["lemma"] == "مكتبة" and r["ipa"] == "/mak.ta.ba/"
    assert r["dictionary"] == "ready" and r["dictionaryAvailable"] is True
    assert r["gloss_target"] == ""  # tgt is English: no second gloss


def test_lookup_gloss_target_when_not_english(client, ar_db):
    r = client.post("/lookup", json={"word": "مكتبات", "sentence": "ذهبت إلى المكتبات.", "lang": "ar", "tgt": "de"}).json()
    assert r["gloss_target"] == "DE<مكتبات>"
    assert client.stub.calls[-1] == ("مكتبات", "ar", "de", ["ذهبت إلى المكتبات."])


def test_lookup_unknown_language_still_glosses(client):
    r = client.post("/lookup", json={"word": "habari", "sentence": "Habari.", "lang": "xx", "tgt": "en"}).json()
    assert r["dictionary"] == "unavailable" and r["senses"] == []
    assert r["mtGloss"] == "EN<habari>"


def test_lookup_reports_downloading(client, monkeypatch):
    monkeypatch.setattr(dictionaries, "ensure", lambda lang: "downloading")
    r = client.post("/lookup", json={"word": "مكتبة", "sentence": "", "lang": "ar"}).json()
    assert r["dictionary"] == "downloading" and r["mtGloss"]


def test_ensure_endpoint(client, ar_db):
    body = client.post("/dictionaries/ensure", json={"lang": "ar"}).json()
    assert body["lang"] == "ar" and body["status"] == "ready"


def test_path_traversal_language_is_rejected(data_dir, monkeypatch):
    (data_dir.parent / "x-en.sqlite").write_bytes(b"")
    monkeypatch.setattr(dictionaries, "_fetch_lines", lambda lang: pytest.fail("fetched"))
    assert dictionaries.ensure("../x") == "unavailable"
    with pytest.raises(ValueError):
        dictionaries.dict_path("../x")
    assert server.engines.dictionary_for("../x") is None
    assert server.engines.dictionaries == {}


def test_failure_has_a_cooldown_before_retry(data_dir, monkeypatch):
    calls = []

    def boom(lang):
        calls.append(lang)
        raise OSError("network down")

    clock = [1000.0]
    monkeypatch.setattr(dictionaries, "_now", lambda: clock[0])
    monkeypatch.setattr(dictionaries, "_fetch_lines", boom)
    dictionaries.ensure("ar")
    assert wait_for("ar", "unavailable")
    assert dictionaries.ensure("ar") == "unavailable"
    assert calls == ["ar"]
    clock[0] += dictionaries.COOLDOWN + 1
    assert dictionaries.ensure("ar") == "downloading" or calls == ["ar", "ar"]
    assert wait_for("ar", "unavailable") and len(calls) == 2


def test_empty_stream_is_a_failure_not_a_ready_dictionary(data_dir, monkeypatch):
    monkeypatch.setattr(dictionaries, "_fetch_lines", lambda lang: iter([]))
    dictionaries.ensure("ar")
    assert wait_for("ar", "unavailable")
    assert not dictionaries.dict_path("ar").exists()
    assert not list(data_dir.glob("*.building"))
    with pytest.raises(ValueError):
        build_dict.build(iter(["not json"]), "ar", dictionaries.dict_path("ar"))


def test_english_is_never_auto_downloaded(data_dir, monkeypatch):
    monkeypatch.setattr(dictionaries, "_fetch_lines", lambda lang: pytest.fail("fetched"))
    assert dictionaries.ensure("en") == "unavailable"


# --------------------------------------------------------------------------- forms[] and Arabic keys


def test_forms_table_rows_point_at_their_lemma(ar_db):
    conn = sqlite3.connect(ar_db)
    # The inflected form (with vowel marks) is indexed and resolves to the lemma, without table junk.
    assert dictionaries.resolve_lemma(conn, "مزارعين")[-1] == "مُزَارِع"
    words = [r[0] for r in conn.execute("SELECT word FROM entries")]
    assert not any(w in words for w in ("no-table-tags", "ar-decl-noun", "-", "mazāriʕ"))


def test_arabic_keys_unify_alef_and_drop_vowel_marks():
    assert build_dict.norm_key("أَحْمَد") == build_dict.norm_key("احمد")
    assert build_dict.norm_key("Économie") == "économie"


# --------------------------------------------------------------------------- verified downloads


def gz_bytes():
    return FIXTURE.read_bytes()


def chunks(data, size=64):
    return [data[i:i + size] for i in range(0, len(data), size)]


def test_complete_stream_builds_with_marker(data_dir):
    data = gz_bytes()
    lines = dictionaries.GzipLines(chunks(data), expected_length=len(data))
    out = dictionaries.dict_path("ar")
    build_dict.build(lines, "ar", out)
    meta = dict(sqlite3.connect(out).execute("SELECT key, value FROM meta"))
    assert meta["complete"] == "1" and int(meta["source_bytes"]) == len(data) and int(meta["entries"]) > 5
    assert dictionaries.is_complete(out)


def test_gzip_cut_midway_raises_and_publishes_nothing(data_dir):
    data = gz_bytes()
    cut = chunks(data[: len(data) // 2])
    out = dictionaries.dict_path("ar")
    with pytest.raises(dictionaries.IncompleteDownload):
        build_dict.build(dictionaries.GzipLines(cut, expected_length=None), "ar", out)
    assert not out.exists() and not list(data_dir.glob("*.building"))


def test_gzip_missing_its_trailer_is_incomplete(data_dir):
    data = gz_bytes()
    lines = dictionaries.GzipLines(chunks(data[:-8]), expected_length=None)  # CRC/length trailer lost
    with pytest.raises(dictionaries.IncompleteDownload):
        list(lines)


def test_content_length_mismatch_raises_even_if_gzip_looks_whole(data_dir):
    data = gz_bytes()
    out = dictionaries.dict_path("ar")
    with pytest.raises(dictionaries.IncompleteDownload):
        build_dict.build(dictionaries.GzipLines(chunks(data), expected_length=len(data) + 10), "ar", out)
    assert not out.exists()


def test_fetch_streams_gz_and_checks_content_length(data_dir, monkeypatch):
    data = gz_bytes()

    class Resp:
        def __init__(self, body, length):
            self.body, self.headers = body, ({"Content-Length": str(length)} if length is not None else {})

        def read(self, n=-1):  # like HTTPResponse: a dropped connection is a silent b""
            out, self.body = self.body[:n], self.body[n:]
            return out

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    seen = []
    monkeypatch.setattr(dictionaries.urllib.request, "urlopen", lambda url, timeout=0: seen.append(url) or Resp(data, len(data)))
    out = dictionaries.dict_path("ar")
    build_dict.build(dictionaries._fetch_lines("ar"), "ar", out)
    assert seen[0].endswith("/Arabic/kaikki.org-dictionary-Arabic.jsonl.gz") and dictionaries.is_complete(out)

    out.unlink()
    monkeypatch.setattr(dictionaries.urllib.request, "urlopen", lambda url, timeout=0: Resp(data[:100], len(data)))
    with pytest.raises(dictionaries.IncompleteDownload):
        build_dict.build(dictionaries._fetch_lines("ar"), "ar", out)
    assert not out.exists()


def legacy_db(path):
    """A dictionary built before the completeness marker existed."""
    db = sqlite3.connect(path)
    db.execute("CREATE TABLE entries (key TEXT NOT NULL, word TEXT NOT NULL, pos TEXT, glosses TEXT, tags TEXT, ipa TEXT, form_of TEXT, rank INTEGER)")
    db.execute("INSERT INTO entries VALUES ('old', 'old', 'noun', '[\"legacy\"]', '[]', '', '', 0)")
    db.commit()
    db.close()


def test_legacy_db_is_rebuilt_but_stays_readable_until_the_swap(data_dir, monkeypatch):
    path = dictionaries.dict_path("ar")
    legacy_db(path)
    assert not dictionaries.is_complete(path)
    gate = threading.Event()

    def slow(lang):
        gate.wait(5)
        return fixture_lines(lang)

    monkeypatch.setattr(dictionaries, "_fetch_lines", slow)
    assert dictionaries.ensure("ar") == "downloading"
    assert dictionaries.ensure("ar") == "downloading"
    # Mid-rebuild the old file still answers lookups.
    assert server.Dictionary(path).entries("old")[0]["glosses"] == ["legacy"]
    gate.set()
    assert wait_for("ar")
    assert dictionaries.is_complete(path)
    assert server.Dictionary(path).entries("مكتبة")


def test_failed_rebuild_keeps_the_legacy_db(data_dir, monkeypatch):
    path = dictionaries.dict_path("ar")
    legacy_db(path)

    def boom(lang):
        raise OSError("down")

    monkeypatch.setattr(dictionaries, "_fetch_lines", boom)
    dictionaries.ensure("ar")
    for _ in range(300):
        if "ar" in dictionaries._failed:
            break
        threading.Event().wait(0.01)
    assert server.Dictionary(path).entries("old")


def test_lookup_serves_legacy_db_while_it_rebuilds(client, data_dir, monkeypatch):
    legacy_db(dictionaries.dict_path("ar"))
    monkeypatch.setattr(dictionaries, "ensure", lambda lang: "downloading")
    r = client.post("/lookup", json={"word": "old", "sentence": "", "lang": "ar"}).json()
    assert r["dictionary"] == "ready" and r["senses"][0]["glosses"] == ["legacy"]


def test_open_dictionary_notices_the_swapped_file(data_dir):
    path = dictionaries.dict_path("ar")
    legacy_db(path)
    d = server.Dictionary(path)
    assert d.entries("old") and not d.entries("مكتبة")
    build_dict.build(FIXTURE, "ar", path)  # atomic replace under an open reader
    assert d.entries("مكتبة")


# --------------------------------------------------------------------------- cross-process guard


def test_lock_held_by_another_process_means_no_second_build(data_dir, monkeypatch):
    monkeypatch.setattr(dictionaries, "_fetch_lines", lambda lang: pytest.fail("second build started"))
    first = dictionaries.try_lock(dictionaries.lock_path("ar"))
    assert first is not None
    try:
        # flock conflicts between separate open file descriptions, as between processes.
        assert dictionaries.try_lock(dictionaries.lock_path("ar")) is None
        assert dictionaries.ensure("ar") == "downloading"  # someone else is building it
        assert "ar" not in dictionaries._running
    finally:
        dictionaries.unlock(first)
    second = dictionaries.try_lock(dictionaries.lock_path("ar"))
    assert second is not None
    dictionaries.unlock(second)


def test_build_temp_files_are_unique_per_process(data_dir, monkeypatch):
    seen = []
    real_connect = sqlite3.connect
    monkeypatch.setattr(build_dict.sqlite3, "connect", lambda p, *a, **k: seen.append(str(p)) or real_connect(p, *a, **k))
    build_dict.build(FIXTURE, "ar", dictionaries.dict_path("ar"))
    import os
    assert str(os.getpid()) in seen[0] and seen[0].endswith(".building")


def test_stale_building_files_are_removed_when_a_build_starts(data_dir, monkeypatch):
    stale = data_dir / "ar-en.99999.building"
    other_lang = data_dir / "fr-en.99999.building"
    stale.write_bytes(b"x" * 10)
    other_lang.write_bytes(b"x")
    monkeypatch.setattr(dictionaries, "_fetch_lines", fixture_lines)
    assert dictionaries.ensure("ar") == "downloading"
    assert wait_for("ar")
    assert not stale.exists() and other_lang.exists()  # only this language's leftovers


def test_failed_build_removes_its_own_temp_file(data_dir):
    def lines():
        yield next(fixture_lines("ar"))
        raise OSError("connection reset")

    with pytest.raises(OSError):
        build_dict.build(lines(), "ar", dictionaries.dict_path("ar"))
    assert not list(data_dir.glob("*.building")) and not dictionaries.dict_path("ar").exists()


def test_lock_is_released_if_the_thread_cannot_start(data_dir, monkeypatch):
    class Boom:
        def __init__(self, *a, **k):
            pass

        def start(self):
            raise RuntimeError("can't start new thread")

    monkeypatch.setattr(dictionaries.threading, "Thread", Boom)
    with pytest.raises(RuntimeError):
        dictionaries.ensure("ar")
    assert "ar" not in dictionaries._running
    again = dictionaries.try_lock(dictionaries.lock_path("ar"))
    assert again is not None  # the failed start did not leak the lock
    dictionaries.unlock(again)
