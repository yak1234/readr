"""Radio Browser routes, with a stub in place of the network client:
    python -m pytest test_radio.py
"""

import pytest
from fastapi.testclient import TestClient

import radio
from pyradios import radios
import server

RAW = {
    "stationuuid": "abc", "name": "Radio Test", "url": "http://old/stream", "url_resolved": "http://new/stream.m3u8",
    "homepage": "http://h", "favicon": "http://f.png", "country": "Egypt", "countrycode": "EG",
    "language": "arabic,French,klingon", "tags": "news,talk,", "codec": "AAC", "bitrate": 64, "hls": 1,
}


class Stub:
    def __init__(self, stations=None, error=None):
        self.calls = []
        self.stations = [RAW] if stations is None else stations
        self.error = error

    def _go(self):
        if self.error:
            raise self.error

    def search(self, **kwargs):
        self.calls.append(kwargs)
        self._go()
        return self.stations

    def countries(self):
        self._go()
        return [{"name": "Egypt", "iso_3166_1": "EG", "stationcount": 5}, {"name": "", "iso_3166_1": "", "stationcount": 1}]

    def languages(self):
        self._go()
        return [
            {"name": "arabic", "stationcount": 10}, {"name": "ar", "stationcount": 2}, {"name": "français", "stationcount": 4},
            {"name": "klingon", "stationcount": 9},
        ]


@pytest.fixture
def stub():
    s = Stub()
    radio.set_browser(s)
    yield s
    radio.set_browser(None)


client = TestClient(server.app)


def test_station_shape(stub):
    body = client.get("/radio/search").json()
    assert body == [{
        "id": "abc", "name": "Radio Test", "url": "http://new/stream.m3u8", "homepage": "http://h", "favicon": "http://f.png",
        "country": "Egypt", "countrycode": "EG", "languages": ["ar", "fr"], "tags": ["news", "talk"], "codec": "AAC",
        "bitrate": 64, "hls": True,
    }]


def test_url_falls_back_to_url(stub):
    stub.stations = [{**RAW, "url_resolved": ""}]
    assert client.get("/radio/search").json()[0]["url"] == "http://old/stream"


def test_search_params(stub):
    client.get("/radio/search?language=ar&tag=news&country=EG&name=nile&limit=5")
    call = stub.calls[0]
    assert call["language"] == "arabic" and call["language_exact"] is True and call["tag"] == "news" and call["name"] == "nile" and call["limit"] == 5
    assert call["countrycode"] == "EG" and call["order"] == "clickcount" and call["reverse"] is True and call["hidebroken"] is True


def test_search_omits_empty_filters(stub):
    client.get("/radio/search")
    assert set(stub.calls[0]) == {"order", "reverse", "hidebroken", "limit"}
    assert stub.calls[0]["limit"] == 50


def test_unknown_language_passes_through(stub):
    client.get("/radio/search?language=Klingon")
    assert stub.calls[0]["language"] == "klingon"


def test_countries_and_languages(stub):
    assert client.get("/radio/countries").json() == [{"code": "EG", "name": "Egypt", "count": 5}]
    assert client.get("/radio/languages").json() == [{"code": "ar", "name": "Arabic", "count": 12}, {"code": "fr", "name": "French", "count": 4}]


@pytest.mark.parametrize("path", ["/radio/search", "/radio/countries", "/radio/languages"])
def test_unreachable_is_503(path):
    radio.set_browser(Stub(error=ConnectionError("boom")))
    try:
        r = client.get(path)
    finally:
        radio.set_browser(None)
    assert r.status_code == 503 and r.json() == {"detail": "Radio Browser is unreachable."}


def test_normalise_matches_ts_twin():
    assert radio.normalise_language_tags("arabic,french") == ["ar", "fr"]
    assert radio.normalise_language_tags("ar,Arabic") == ["ar"]
    assert radio.normalise_language_tags("Français") == ["fr"]
    assert radio.normalise_language_tags("العربية") == ["ar"]
    assert radio.normalise_language_tags("") == []
    assert radio.normalise_language_tags("klingon") == []
    assert radio.normalise_language_tags("mandarin, farsi,flemish") == ["zh", "fa", "nl"]


def test_env_override_hits_that_server_and_reports_unreachable(monkeypatch):
    original = radios.pick_base_url
    monkeypatch.setenv("READR_RADIO_BROWSER", "http://127.0.0.1:9")
    radio.set_browser(None)
    try:
        r = client.get("/radio/search?language=ar")
        assert radio._browser.base_url == "http://127.0.0.1:9/"
    finally:
        radio.set_browser(None)
    assert r.status_code == 503 and r.json() == {"detail": "Radio Browser is unreachable."}
    assert radios.pick_base_url is original  # patch was restored


def test_programming_errors_are_not_reported_as_unreachable(monkeypatch):
    monkeypatch.setenv("READR_RADIO_BROWSER", "http://127.0.0.1:9")
    monkeypatch.delattr(radios, "pick_base_url")
    radio.set_browser(None)
    try:
        with pytest.raises(AttributeError, match="pick_base_url"):
            TestClient(server.app).get("/radio/search")
    finally:
        radio.set_browser(None)


def test_empty_discovery_is_503(monkeypatch):
    def no_hosts():
        raise IndexError("Cannot choose from an empty sequence")

    monkeypatch.delenv("READR_RADIO_BROWSER", raising=False)
    monkeypatch.setattr(radios, "pick_base_url", no_hosts)
    radio.set_browser(None)
    try:
        r = client.get("/radio/search")
    finally:
        radio.set_browser(None)
    assert r.status_code == 503 and r.json() == {"detail": "Radio Browser is unreachable."}
