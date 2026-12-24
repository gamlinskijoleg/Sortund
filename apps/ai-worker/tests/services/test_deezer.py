import aiohttp
import pytest

from app.services.deezer import fetch_genre


class FakeResponse:
    def __init__(self, body):
        self.body = body

    async def json(self, content_type=None):
        return self.body

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        pass


class FakeSession:
    def __init__(self, responses):
        self.responses = responses
        self.calls = []

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        pass

    def get(self, url, params=None):
        self.calls.append((url, params))
        response = self.responses.pop(0)
        if isinstance(response, Exception):
            raise response
        return FakeResponse(response)


@pytest.fixture
def session(mocker):
    fake = FakeSession([])
    mocker.patch("app.services.deezer.aiohttp.ClientSession", return_value=fake)
    return fake


@pytest.mark.asyncio
async def test_genre_of_the_matched_album(session):
    session.responses = [{"data": [{"album": {"id": 7}}]}, {"genres": {"data": [{"name": "Alternative"}]}}]
    assert await fetch_genre("Arctic Monkeys", "505") == "Alternative"
    assert session.calls[0][1]["q"] == 'artist:"Arctic Monkeys" track:"505"'
    assert session.calls[1][0].endswith("/album/7")


@pytest.mark.asyncio
async def test_plain_search_when_the_exact_fields_miss(session):
    session.responses = [{"data": []}, {"data": [{"album": {"id": 3}}]}, {"genres": {"data": [{"name": "Pop"}]}}]
    assert await fetch_genre("Мур", "1 травня 1986") == "Pop"
    assert session.calls[1][1]["q"] == "Мур 1 травня 1986"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "responses",
    [
        [{"data": []}, {"data": []}],  # nothing found
        [{"data": [{"album": {"id": 1}}]}, {"genres": {"data": []}}],  # album without genres
        [aiohttp.ClientConnectionError("down")],
        [{"error": {"code": 4}}, {"data": [{"no album": True}]}],  # quota answer, malformed match
    ],
)
async def test_no_genre_when_deezer_cannot_tell(session, responses):
    session.responses = responses
    assert await fetch_genre("A", "T") is None
