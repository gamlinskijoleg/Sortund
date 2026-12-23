import time

import aiohttp
import pytest

from app.services import musicbrainz
from app.services.musicbrainz import (
    fetch_release_year_from_musicbrainz,
    fetch_release_year_from_musicbrainz_by_isrc,
)


class FakeResponse:
    def __init__(self, status: int, body: object):
        self.status = status
        self.body = body

    async def json(self):
        return self.body

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        pass


class FakeSession:
    """Answers every GET with the next prepared response (or raises it) and records the call."""

    def __init__(self, responses: list):
        self.responses = responses
        self.calls: list[tuple[str, dict]] = []

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        pass

    def get(self, url: str, params: dict):
        self.calls.append((url, params))
        response = self.responses.pop(0)
        if isinstance(response, Exception):
            raise response
        return response


@pytest.fixture
def session(mocker):
    """MusicBrainz without the network and without waiting for the rate limit."""
    fake = FakeSession([])
    mocker.patch("app.services.musicbrainz.aiohttp.ClientSession", return_value=fake)
    mocker.patch("app.services.musicbrainz._wait_turn", return_value=None)
    return fake


def releases(*dates: str) -> dict:
    return {"recordings": [{"releases": [{"date": d} for d in dates]}]}


@pytest.mark.asyncio
async def test_isrc_lookup_returns_the_earliest_release(session):
    session.responses = [FakeResponse(200, releases("2010-05-01", "2008"))]

    assert await fetch_release_year_from_musicbrainz_by_isrc("GBAYE0601498") == 2008
    url, params = session.calls[0]
    assert url.endswith("/isrc/GBAYE0601498")
    assert params == {"inc": "releases", "fmt": "json"}


@pytest.mark.asyncio
async def test_unknown_isrc_is_no_year(session):
    session.responses = [FakeResponse(404, {"error": "Not Found"})]

    assert await fetch_release_year_from_musicbrainz_by_isrc("XX0000000000") is None


@pytest.mark.asyncio
async def test_empty_isrc_is_not_looked_up(session):
    assert await fetch_release_year_from_musicbrainz_by_isrc("") is None
    assert session.calls == []


@pytest.mark.asyncio
async def test_search_returns_the_earliest_valid_year_and_escapes_quotes(session):
    session.responses = [FakeResponse(200, releases("0000", "2019-05-01", "2021"))]

    assert await fetch_release_year_from_musicbrainz('"Weird Al" Yankovic', '"Heroes"') == 2019
    query = session.calls[0][1]["query"]
    assert r"\"Weird Al\"" in query
    assert r"\"Heroes\"" in query


@pytest.mark.asyncio
async def test_unknown_artist_is_not_searched(session):
    assert await fetch_release_year_from_musicbrainz("Unknown Artist", "Title") is None
    assert session.calls == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "response",
    [
        FakeResponse(503, {"error": "rate limited"}),
        TimeoutError(),
        aiohttp.ClientConnectionError("refused"),
        FakeResponse(200, ["not", "an", "object"]),
    ],
)
async def test_a_busy_or_broken_musicbrainz_gives_no_year_at_once(session, response):
    # A 503 (rate limit) is not retried: the year is optional and the analysis must not wait.
    session.responses = [response]

    assert await fetch_release_year_from_musicbrainz("Muse", "Starlight") is None
    assert len(session.calls) == 1


@pytest.mark.asyncio
async def test_requests_are_spaced_by_the_rate_limit(mocker):
    slept: list[float] = []

    async def fake_sleep(seconds: float):
        slept.append(seconds)

    mocker.patch("app.services.musicbrainz.asyncio.sleep", side_effect=fake_sleep)
    musicbrainz._RateLimit.next_request_at = time.monotonic()

    await musicbrainz._wait_turn()
    await musicbrainz._wait_turn()

    assert slept[0] == pytest.approx(0, abs=0.05)
    assert slept[1] == pytest.approx(musicbrainz.MIN_REQUEST_INTERVAL_S, abs=0.05)
