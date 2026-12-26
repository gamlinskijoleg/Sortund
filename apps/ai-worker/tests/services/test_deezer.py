import aiohttp
import pytest

from app.services.deezer import TIMEOUT, DeezerRelease, fetch_release, fetch_year_by_isrc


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


@pytest.fixture(autouse=True)
def no_wait(mocker):
    return mocker.patch("app.services.deezer.asyncio.sleep")


MATCH = {"data": [{"id": 5, "album": {"id": 7}}]}


@pytest.mark.asyncio
async def test_year_of_the_track_and_genre_of_its_album(session):
    session.responses = [MATCH, {"release_date": "2007-04-23"}, {"genres": {"data": [{"name": "Alternative"}]}}]
    assert await fetch_release("Arctic Monkeys", "505") == DeezerRelease(genre="Alternative", year=2007)
    assert session.calls[0][1]["q"] == 'artist:"Arctic Monkeys" track:"505"'
    assert session.calls[1][0].endswith("/track/5")
    assert session.calls[2][0].endswith("/album/7")


@pytest.mark.asyncio
async def test_plain_search_when_the_exact_fields_miss(session):
    session.responses = [{"data": []}, MATCH, {"release_date": "0000-00-00"}, {"genres": {"data": [{"name": "Pop"}]}}]
    assert await fetch_release("Мур", "1 травня 1986") == DeezerRelease(genre="Pop", year=None)
    assert session.calls[1][1]["q"] == "Мур 1 травня 1986"


@pytest.mark.asyncio
async def test_quota_answer_is_waited_out(session, no_wait):
    session.responses = [{"error": {"code": 4}}, MATCH, {"release_date": "1999"}, {"genres": {"data": []}}]
    assert await fetch_release("A", "T") == DeezerRelease(genre=None, year=1999)
    no_wait.assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "responses",
    [
        [{"data": []}, {"data": []}],  # nothing found
        [aiohttp.ClientConnectionError("down")],
        [{"data": [{"no album": True}]}],  # malformed match
        [{"error": {"code": 4}}] * 3 + [{"data": []}],  # the quota never frees up
    ],
)
async def test_nothing_when_deezer_cannot_tell(session, responses):
    session.responses = responses
    assert await fetch_release("A", "T") is None


@pytest.mark.asyncio
async def test_year_by_isrc(session):
    session.responses = [{"id": 1, "release_date": "1984-10-19"}]
    assert await fetch_year_by_isrc("NOA") == 1984
    assert session.calls[0][0].endswith("/track/isrc:NOA")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "response", [{"error": {"type": "DataException", "code": 800}}, aiohttp.ClientConnectionError("down")]
)
async def test_no_year_for_an_unknown_isrc(session, response):
    session.responses = [response]
    assert await fetch_year_by_isrc("NOPE") is None


def test_requests_have_a_bounded_timeout():
    assert TIMEOUT.total <= 15
