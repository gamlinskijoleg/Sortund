from typing import Self

import pytest

from app.services import name_lookup
from app.services.name_lookup import CatalogueAnswers as Answers, NameQuery, remainder, resolve


def test_glued_name_is_split_by_a_matching_song():
    result = resolve(
        NameQuery("Cannibal Corpse Encased in Concrete"),
        Answers(ytm=[("Cannibal Corpse", "Encased in Concrete")]),
    )
    assert (result.artist, result.title, result.source) == ("Cannibal Corpse", "Encased in Concrete", "ytmusic")


def test_reversed_order_is_fixed_and_the_title_comes_from_the_file():
    result = resolve(NameQuery("I Got You - Bebe Rexha"), Answers(ytm=[("Bebe Rexha", "I Got You (Remix)")]))
    assert (result.artist, result.title) == ("Bebe Rexha", "I Got You")


def test_transliterated_catalogue_titles_are_not_used():
    result = resolve(
        NameQuery("Жадан і Собаки - Рогань"),
        Answers(ytm=[("Жадан і Собаки", "Rohan")], deezer=[("Жадан і Собаки", "Рогань")]),
    )
    assert (result.artist, result.title, result.source) == ("Жадан і Собаки", "Рогань", "deezer")


def test_unrelated_results_are_ignored():
    result = resolve(
        NameQuery("One Way Or Another - BlondieMusicOfficial"),
        Answers(ytm=[("Queen", "Another One Bites The Dust")]),
    )
    assert result.artist is None


def test_video_titles_find_the_split_point():
    result = resolve(
        NameQuery("Андрій Миколайчук Піду втоплюся"),
        Answers(
            ytm=[("ЗАЛІСКО", "Піду втоплюся (feat. ХАС)")],
            videos=["Андрій Миколайчук - Піду втоплюся", "other"],
        ),
    )
    assert (result.artist, result.title, result.source) == ("Андрій Миколайчук", "Піду втоплюся", "video")


def test_bare_title_needs_both_services_to_agree():
    agree = resolve(
        NameQuery("Доки Сили Маш"),
        Answers(ytm=[("Rohata Zhaba", "Доки Сили Маш")], deezer=[("Rohata Zhaba", "Доки Сили Маш")]),
    )
    assert (agree.artist, agree.title) == ("Rohata Zhaba", None)
    disagree = resolve(
        NameQuery("Тіні Забутих Предків"),
        Answers(ytm=[("Alina Pash", "Тіні Забутих Предків")], deezer=[("Мур", "Тіні Забутих Предків")]),
    )
    assert disagree.artist is None
    wrong_title = resolve(
        NameQuery("Just a Crush"),
        Answers(ytm=[("Jennifer Paige", "Crush")], deezer=[("Jennifer Paige", "Crush")]),
    )
    assert wrong_title.artist is None


def test_covers_never_take_the_catalogue_artist():
    answers = Answers(ytm=[("PSY", "Gangnam Style")], deezer=[("PSY", "Gangnam Style")])
    assert resolve(NameQuery("Gangnam Style", is_cover=True), answers).artist is None


def test_remainder():
    assert (
        remainder("Nick Cave & The Bad Seeds Up Jumped the Devil", "Nick Cave & The Bad Seeds") == "Up Jumped the Devil"
    )
    assert remainder("Kissing Someone Else - Caroline Kingsbury", "Caroline Kingsbury") == "Kissing Someone Else"
    assert remainder("Something else", "Nobody") is None


def test_the_apps_split_is_only_confirmed_or_swapped():
    confirmed = resolve(
        NameQuery(
            "Eurythmics, Annie Lennox, Dave Stewart - Sweet Dreams",
            hint_artist="Eurythmics, Annie Lennox, Dave Stewart",
            hint_title="Sweet Dreams",
        ),
        Answers(ytm=[("Eurythmics", "Sweet Dreams (Are Made of This)")]),
    )
    assert (confirmed.artist, confirmed.source) == (None, "confirmed")
    swapped = resolve(
        NameQuery("I Got You - Bebe Rexha", hint_artist="I Got You", hint_title="Bebe Rexha"),
        Answers(ytm=[("Bebe Rexha", "I Got You")]),
    )
    assert (swapped.artist, swapped.title) == ("Bebe Rexha", "I Got You")


def test_artist_and_title_must_not_overlap():
    assert resolve(NameQuery("Happy! Sorry!!"), Answers(ytm=[("Happy", "Happy! Sorry!!")])).artist is None


def test_short_names_are_not_split_by_video_titles():
    assert resolve(NameQuery("Happy! Sorry!!"), Answers(videos=["Happy - Sorry!!"])).artist is None


class FakeResponse:
    def __init__(self, status: int, body: object) -> None:
        self.status = status
        self._body = body

    async def json(self) -> object:
        return self._body

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(self, *_: object) -> None:
        return None


class FakeSession:
    """The part of aiohttp.ClientSession that search_deezer uses."""

    def __init__(self, status: int = 200, body: object = None) -> None:
        self.response = FakeResponse(status, body if body is not None else {"data": []})
        self.queries: list[str] = []

    def get(self, _url: str, params: dict[str, str]) -> FakeResponse:
        self.queries.append(params["q"])
        return self.response


def deezer_hit(artist: str, title: str) -> dict:
    return {"artist": {"name": artist}, "title": title}


def ytm_hit(artist: str, title: str) -> dict:
    return {"artists": [{"name": artist}], "title": title}


@pytest.mark.asyncio
async def test_deezer_answers_become_candidates():
    session = FakeSession(body={"data": [deezer_hit("Bebe Rexha", "I Got You")]})
    assert await name_lookup.search_deezer(session, "x") == [("Bebe Rexha", "I Got You")]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("status", "body"),
    [(500, {}), (200, {"data": [{"title": "no artist"}]}), (200, {"data": "not a list"})],
)
async def test_deezer_failures_mean_not_found(status, body):
    assert await name_lookup.search_deezer(FakeSession(status, body), "x") == []


@pytest.mark.asyncio
async def test_youtube_music_failure_means_not_found(mocker):
    mocker.patch.object(name_lookup.yt_music_client, "search", side_effect=Exception("quota"))
    assert await name_lookup.search_ytmusic("x", "songs") == []


@pytest.mark.asyncio
async def test_a_song_match_needs_no_video_search(mocker):
    search = mocker.patch.object(
        name_lookup.yt_music_client, "search", return_value=[ytm_hit("Cannibal Corpse", "Encased in Concrete")]
    )
    result = await name_lookup.lookup_name(FakeSession(), NameQuery("Cannibal Corpse Encased in Concrete"))

    assert (result.artist, result.title, result.source) == ("Cannibal Corpse", "Encased in Concrete", "ytmusic")
    assert [c.kwargs["filter"] for c in search.call_args_list] == ["songs"]


@pytest.mark.asyncio
async def test_without_a_song_match_video_titles_are_searched(mocker):
    video = {"title": "Андрій Миколайчук - Піду втоплюся (Official Video)"}
    mocker.patch.object(
        name_lookup.yt_music_client, "search", side_effect=lambda *_, **kw: [video] if kw["filter"] == "videos" else []
    )
    result = await name_lookup.lookup_name(FakeSession(), NameQuery("Андрій Миколайчук Піду втоплюся"))

    assert (result.artist, result.title, result.source) == ("Андрій Миколайчук", "Піду втоплюся", "video")


@pytest.mark.asyncio
async def test_the_apps_own_split_is_not_searched_in_videos(mocker):
    search = mocker.patch.object(name_lookup.yt_music_client, "search", return_value=[])
    await name_lookup.lookup_name(FakeSession(), NameQuery("A B C", hint_artist="A", hint_title="B C"))
    assert [c.kwargs["filter"] for c in search.call_args_list] == ["songs"]


@pytest.mark.asyncio
async def test_covers_are_not_looked_up(mocker):
    search = mocker.patch.object(name_lookup.yt_music_client, "search")
    session = FakeSession()

    result = await name_lookup.lookup_name(session, NameQuery("Song cover", is_cover=True))

    assert result == name_lookup.LookupResult()
    search.assert_not_called()
    assert session.queries == []
