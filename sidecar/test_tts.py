"""Tests for the Magpie TTS server with a stub engine (no NeMo, no download):
    python -m pytest test_tts.py
"""

import io
import wave

import pytest
from fastapi.testclient import TestClient

import tts_server


class StubEngine:
    voices = ["Aria", "Jason", "John", "Leo", "Sofia"]

    def __init__(self):
        self.calls = []

    def speak(self, text, lang, voice, quality):
        self.calls.append((text, lang, voice, quality))
        return [0.0] * 2205, 22050  # 0.1 s of silence


@pytest.fixture()
def client():
    engine = StubEngine()
    tts_server.state.engine = engine
    tts_server.state.error = ""
    tts_server.state.ready.set()
    tts_server.cache.clear()
    c = TestClient(tts_server.app)
    c.engine = engine
    yield c
    tts_server.state.ready.clear()
    tts_server.state.engine = None


def test_speak_returns_wav(client):
    r = client.post("/speak", json={"text": "Bonjour à tous.", "lang": "fr", "voice": "Sofia"})
    assert r.status_code == 200
    assert r.headers["content-type"] == "audio/wav"
    assert r.content[:4] == b"RIFF"
    with wave.open(io.BytesIO(r.content)) as w:
        assert w.getframerate() == 22050 and w.getnchannels() == 1 and w.getnframes() == 2205


def test_speak_rejects_empty(client):
    assert client.post("/speak", json={"text": "  ", "lang": "fr"}).status_code == 400


def test_speak_rejects_unknown_language(client):
    assert client.post("/speak", json={"text": "Hallo", "lang": "xx"}).status_code == 400


def test_speak_503_while_loading():
    tts_server.state.ready.clear()
    tts_server.state.engine = None
    r = TestClient(tts_server.app).post("/speak", json={"text": "Bonjour.", "lang": "fr"})
    assert r.status_code == 503


def test_voices_lists_magpie_speakers(client):
    body = client.get("/voices").json()
    assert body["ready"] is True
    assert "Sofia" in body["voices"]


def test_repeat_requests_are_cached(client):
    for _ in range(2):
        client.post("/speak", json={"text": "Encore une fois.", "lang": "fr", "voice": "Leo"})
    assert len(client.engine.calls) == 1


def test_quality_defaults_to_fast_and_unknown_voice_falls_back(client):
    client.post("/speak", json={"text": "Un mot.", "lang": "fr", "voice": "Nobody"})
    text, lang, voice, quality = client.engine.calls[0]
    assert voice == "Sofia" and quality == "fast"


def test_arabic_uses_the_models_arabic_tokenizer():
    keys = ["english_phoneme", "arabic_AE_chartokenizer", "arabic_MSA_chartokenizer", "french_chartokenizer"]
    fallback = lambda lang, available: "english_phoneme"  # NeMo 3.0.0's mapping has no Arabic
    assert tts_server.tokenizer_for("ar", keys, fallback) == "arabic_MSA_chartokenizer"
    assert tts_server.tokenizer_for("fr", keys, lambda l, k: "french_chartokenizer") == "french_chartokenizer"
    # A model without Arabic tokenizers keeps NeMo's own answer.
    assert tts_server.tokenizer_for("ar", ["english_phoneme"], fallback) == "english_phoneme"


def test_normalise_french_numbers_percent_and_titles():
    n = tts_server.normalise
    assert n("600000 selon la police", "fr") == "six cent mille selon la police"
    assert n("1 600 000 manifestants", "fr") == "un million six cent mille manifestants"
    assert n("85 % des sondés", "fr") == "quatre-vingt-cinq pour cent des sondés"
    assert n("un taux de 3,5 %", "fr") == "un taux de trois virgule cinq pour cent"
    assert n("M. Lecornu et Mme Dupont", "fr") == "Monsieur Lecornu et Madame Dupont"
    assert n("Il coûte 12 €.", "fr") == "Il coûte douze euros."


def test_normalise_arabic_and_unknown():
    out = tts_server.normalise("85 %", "ar")
    assert out.startswith("خمسة") and "بالمئة" in out
    assert tts_server.normalise("texte sans chiffres", "fr") == "texte sans chiffres"


def test_cpp_language_codes():
    assert tts_server.cpp_language("fr") == "fr-FR"
    assert tts_server.cpp_language("ar") == "ar-MSA"
    assert tts_server.cpp_language("en") == "en-US"


def test_cpp_engine_forwards_to_the_runner_and_returns_its_wav(monkeypatch):
    sent = {}
    fake_wav = b"RIFF....WAVEfake"

    class Reply(io.BytesIO):
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    def fake_urlopen(req, timeout=None):
        import json

        sent["url"] = req.full_url
        sent["body"] = json.loads(req.data)
        return Reply(fake_wav)

    monkeypatch.setattr(tts_server.urllib.request, "urlopen", fake_urlopen)
    engine = tts_server.CppEngine(port=18799, start=False)
    tts_server.state.engine = engine
    tts_server.state.ready.set()
    tts_server.cache.clear()
    try:
        r = TestClient(tts_server.app).post("/speak", json={"text": "Il a 85 %.", "lang": "fr", "voice": "Leo"})
    finally:
        tts_server.state.ready.clear()
        tts_server.state.engine = None
    assert r.status_code == 200 and r.content == fake_wav
    assert sent["url"] == "http://127.0.0.1:18799/v1/audio/speech"
    assert sent["body"] == {"input": "Il a quatre-vingt-cinq pour cent.", "voice": "Leo", "language": "fr-FR"}


def test_normalise_thousands_decimals_and_currency_before_the_number():
    n = tts_server.normalise
    assert "one thousand" in n("1,000 people", "en")
    assert n("1,000 people", "en") == "one thousand people"
    assert n("$1,500", "en") == "one thousand five hundred dollars"
    assert n("3,05 €", "fr") == "trois virgule zéro cinq euros"
    assert n("3.14", "en") == "three point one four"
    assert n("1.000 personnes", "fr") == "mille personnes"
    assert n("1,5 million", "fr") == "un virgule cinq million"


def test_normalise_arabic_thousands_and_decimals():
    from num2words import num2words

    n = tts_server.normalise
    thousand = num2words(1000, lang="ar")
    assert n("1,000", "ar") == thousand
    assert n("1\u066c000", "ar") == thousand
    assert n("3,5", "ar") == f"{num2words(3, lang='ar')} فاصلة {num2words(5, lang='ar')}"
