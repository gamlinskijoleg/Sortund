import aiohttp
import pytest

from app.services.itunes import fetch_earliest_year


class FakeResponse:
    def __init__(self, status, body):
        self.status = status
        self.body = body

    async def json(self, content_type=None):
        return self.body

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        pass


class FakeSession:
    def __init__(self, response):
        self.response = response
        self.params = None

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        pass

    def get(self, _url, params=None):
        self.params = params
        if isinstance(self.response, Exception):
            raise self.response
        return self.response


def song(artist, track, date):
    return {"artistName": artist, "trackName": track, "releaseDate": f"{date}-01-01T08:00:00Z"}


@pytest.fixture
def search(mocker):
    def answer(results=(), status=200):
        session = FakeSession(FakeResponse(status, {"resultCount": len(results), "results": list(results)}))
        mocker.patch("app.services.itunes.aiohttp.ClientSession", return_value=session)
        return session

    return answer


@pytest.mark.asyncio
async def test_the_original_release_beats_a_later_best_of(search):
    session = search(
        [song("Frank Sinatra", "Strangers In the Night", 2008), song("Frank Sinatra", "Strangers in the Night", 1966)]
    )
    assert await fetch_earliest_year("Frank Sinatra", "Strangers in the Night (2008 Remastered)") == 1966
    assert session.params["term"] == "Frank Sinatra Strangers in the Night"


@pytest.mark.asyncio
async def test_only_the_artists_song_of_that_title_counts(search):
    search([song("Imagine Dragons", "Bones", 2022), song("Radiohead", "Bones", 1995), song("Radiohead", "Creep", 1992)])
    assert await fetch_earliest_year("Radiohead", "Bones") == 1995
    assert await fetch_earliest_year("Imagine Dragons", "Bones") == 2022
    assert await fetch_earliest_year("Muse", "Bones") is None


@pytest.mark.asyncio
async def test_a_credited_artist_counts(search):
    search([song("Ray Charles & The Raelettes", "Hit the Road Jack", 1961)])
    assert await fetch_earliest_year("Ray Charles", "Hit the Road Jack") == 1961


@pytest.mark.asyncio
async def test_live_and_sped_up_releases_dated_too_early_do_not_count(search):
    search(
        [
            song("Guns N' Roses", "Knockin' On Heaven's Door (Live At The Marquee Club, London / 1987)", 1987),
            song("Guns N' Roses", "Knockin' On Heaven's Door", 1991),
        ]
    )
    assert await fetch_earliest_year("Guns N' Roses", "Knockin' On Heaven's Door") == 1991
    search([song("AJR", "World's Smallest Violin (Sped Up)", 2020), song("AJR", "World's Smallest Violin", 2021)])
    assert await fetch_earliest_year("AJR", "World's Smallest Violin") == 2021


@pytest.mark.asyncio
async def test_an_lp_version_is_the_original(search):
    search([song("Pantera", "Domination (LP Version)", 1990), song("Pantera", "Domination", 2020)])
    assert await fetch_earliest_year("Pantera", "Domination") == 1990


@pytest.mark.asyncio
async def test_a_refused_or_failed_search_gives_no_year(search, mocker):
    search([song("Radiohead", "Bones", 1995)], status=403)  # past about 20 searches a minute
    assert await fetch_earliest_year("Radiohead", "Bones") is None
    mocker.patch("app.services.itunes.aiohttp.ClientSession", return_value=FakeSession(aiohttp.ClientError()))
    assert await fetch_earliest_year("Radiohead", "Bones") is None
