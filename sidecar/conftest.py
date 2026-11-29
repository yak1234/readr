"""Tests never touch the network or the real data/model folders, and never load Stanza models or download anything: analysis starts with an empty model dir and
no way to fetch or build a real pipeline unless a test installs a fake."""

import pytest

import analysis
import dictionaries


@pytest.fixture(autouse=True)
def no_real_stanza(tmp_path, monkeypatch):
    monkeypatch.setattr(analysis, "MODEL_DIR", tmp_path / "no-stanza")

    def offline(lang):
        raise OSError("no network in tests")  # a background download just fails quietly

    monkeypatch.setattr(analysis, "_download", offline)
    monkeypatch.setattr(analysis, "_build_pipeline", lambda lang: pytest.fail(f"real Stanza pipeline for {lang}"))

    def no_network(*args, **kwargs):
        raise OSError("no network in tests")

    monkeypatch.setattr(dictionaries.urllib.request, "urlopen", no_network)
    monkeypatch.setattr(dictionaries, "DATA_DIR", tmp_path / "no-data")
    dictionaries._reset()
    analysis._reset()
    yield
    analysis._reset()
