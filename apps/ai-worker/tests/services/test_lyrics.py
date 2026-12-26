from unittest.mock import AsyncMock

import pytest

from app.services import lyrics
from app.services.lyrics import (
    _lrclib_search,
    _strip_lrc,
    detect_text_language,
    distinct_lines,
    get_lyrics,
    language_of_name,
)


def test_strip_lrc_timestamps():
    assert _strip_lrc("[00:01.00] Hello\n[00:02.50]World\n\n") == "Hello\nWorld"


def test_detect_text_language():
    lang, conf = detect_text_language("Ти моя любов, і я завжди буду поруч з тобою в цьому місті")
    assert lang == "uk"
    assert conf > 0.5
    assert detect_text_language("short") == (None, 0.0)


ROMAJI = (
    "Kyou wa ame ga futte iru kara watashi wa ie de hon wo yonde imasu\n"
    "Ashita wa hareru to ii na tomodachi to kouen ni iku yotei desu\n"
    "Sakura no hana ga saite ite totemo kirei desu ne"
)


def test_romaji_lyrics_are_japanese():
    lang, conf = detect_text_language(ROMAJI)
    assert lang == "ja"
    assert conf >= 0.85


ENGLISH = (
    "I do not want to go to the party tonight, because I have to finish my work before the morning\n"
    "comes and the sun rises over the city again, so stay here with me and wait for the rain"
)
ITALIAN = (
    "Amore mio, sono qui per te, come la luna nel cielo sereno, ti amo e ti aspetto sempre,\n"
    "anche se la notte e lunga e fredda, io canto per te una canzone d'amore"
)


@pytest.mark.parametrize(("text", "language"), [(ENGLISH, "en"), (ITALIAN, "it")])
def test_vowel_rich_lyrics_in_other_languages_are_not_romaji(text, language):
    assert detect_text_language(text)[0] == language


def test_japanese_lyrics_with_english_lines_are_japanese():
    text = (
        "Come on everybody, let's dance tonight, this is the time\n"
        "今日はとても楽しい日です\n"
        "We will never stop, we will sing until the morning light\n"
        "明日もまた会いましょう"
    )
    assert detect_text_language(text)[0] == "ja"


@pytest.mark.parametrize(
    ("artist", "title", "language"),
    [
        ("туди-сюди і смерть", "Шкода", "uk"),
        ("Targan", "ти більше не маєш куди йти", "uk"),
        ("Hosomichi Okuno", "フールフールフール (feat. Ado)", "ja"),
        ("Кино", "Группа крови", None),  # Cyrillic, but no letter only Ukrainian writes
        ("Daughter", "The Right Way Around", None),
    ],
)
def test_language_of_name(artist, title, language):
    assert language_of_name(artist, title) == language


def test_ukrainian_typed_with_a_latin_i_is_ukrainian():
    # langdetect alone reads this as Russian.
    lang, conf = detect_text_language("Я iду додому через мiсто, i бачу знайомi вулицi, де ми колись гуляли до ночi")
    assert lang == "uk"
    assert conf > 0.5


def test_latin_i_in_ukrainian_words_is_not_romaji():
    # 21 Latin "i" in Cyrillic words are also 21 one-letter romaji words.
    text = (
        "Я iду додому через мiсто, i бачу знайомi вулицi, де ми колись гуляли до ночi\n"
        "Тут нiхто не знає, що в мене на серцi, i тiльки вiтер спiває менi пiсню\n"
        "Ти казала, що повернешся навеснi, i я чекаю тебе бiля рiки щодня\n"
        "Ми будемо разом, i нiщо не зупинить нас, бо в нас є мрiя"
    )
    assert detect_text_language(text)[0] == "uk"


@pytest.mark.asyncio
async def test_lrclib_lyrics_used_first(mocker):
    mocker.patch(
        "app.services.lyrics.fetch_lyrics_lrclib",
        new_callable=AsyncMock,
        return_value=lyrics.LrclibLyrics(
            "I will always love you and I will never leave you alone tonight",
            "[00:01.00] I will always love you\n[00:04.00] and I will never leave you alone tonight",
        ),
    )
    result = await get_lyrics("A", "T")
    assert result.source == "lrclib"
    assert result.language == "en"
    assert result.synced.startswith("[00:01.00]")


@pytest.mark.asyncio
async def test_no_lyrics_found_means_no_text_and_no_language(mocker):
    mocker.patch("app.services.lyrics.fetch_lyrics_lrclib", new_callable=AsyncMock, return_value=None)
    result = await get_lyrics("A", "T")
    assert (result.text, result.source, result.language) == (None, None, None)


@pytest.mark.asyncio
async def test_lrclib_skipped_for_unknown_artist():
    assert await lyrics.fetch_lyrics_lrclib("Unknown Artist", "x") is None


def test_pick_lyrics_requires_same_artist_in_free_text_results():
    results = [
        {"artistName": "Mafumafu", "trackName": "シャルル", "plainLyrics": "cover"},
        {"artistName": "Adorable Band", "trackName": "x", "plainLyrics": "other"},
        {"artistName": "Ado", "trackName": "シャルル", "plainLyrics": "line 1\nline 2"},
    ]
    assert lyrics.pick_lrclib(results, "Ado", require_artist=True).text == "line 1\nline 2"
    assert lyrics.pick_lrclib(results, "Ado", require_artist=False).text == "cover"
    assert lyrics.pick_lrclib(results, "Nobody", require_artist=True) is None


def test_pick_lyrics_accepts_credited_artists_and_instrumentals():
    def text(results: list[dict]) -> str:
        return lyrics.pick_lrclib(results, "Ado", require_artist=True).text

    assert text([{"artistName": "Ado, Vaundy", "plainLyrics": "t"}]) == "t"
    assert text([{"artistName": "Ado feat. X", "plainLyrics": "t"}]) == "t"
    assert text([{"artistName": "Ado", "instrumental": True}]) == ""
    assert text([{"artistName": "Ado", "syncedLyrics": "[00:01.00] a\n[00:02.00] b"}]) == "a\nb"


@pytest.mark.asyncio
async def test_free_text_search_used_when_field_search_finds_nothing(mocker):
    search = mocker.patch(
        "app.services.lyrics._lrclib_search",
        new_callable=AsyncMock,
        side_effect=[[], [{"artistName": "Ado", "trackName": "シャルル", "plainLyrics": "full text"}]],
    )
    found = await lyrics.fetch_lyrics_lrclib("Ado", "Charles")
    assert found.text == "full text"
    assert found.synced is None
    assert search.await_args_list[1].args[1] == {"q": "Ado Charles"}


def test_synced_lyrics_kept_next_to_plain_text():
    item = {"artistName": "Muse", "plainLyrics": "Far away", "syncedLyrics": "[00:12.30] Far away\n"}
    found = lyrics.pick_lrclib([item], "Muse", require_artist=True)
    assert found.text == "Far away"
    assert found.synced == "[00:12.30] Far away"
    # Text without timestamps is not a synced version.
    assert lyrics.pick_lrclib([{"plainLyrics": "x", "syncedLyrics": "x"}], "", require_artist=False).synced is None


@pytest.mark.asyncio
async def test_lrclib_instrumental_has_no_text(mocker):
    mocker.patch(
        "app.services.lyrics.fetch_lyrics_lrclib", new_callable=AsyncMock, return_value=lyrics.LrclibLyrics("")
    )
    result = await get_lyrics("Artist", "Track")
    assert result.text is None
    assert result.source is None


@pytest.mark.asyncio
async def test_short_lrclib_text_keeps_the_text_without_a_language(mocker):
    mocker.patch(
        "app.services.lyrics.fetch_lyrics_lrclib",
        new_callable=AsyncMock,
        return_value=lyrics.LrclibLyrics("La la la"),
    )
    result = await get_lyrics("Artist", "Short")
    assert (result.text, result.source) == ("La la la", "lrclib")
    assert result.language is None


def test_pick_lrclib_rejects_unrelated_same_script_title():
    results = [{"artistName": "Okean Elzy", "trackName": "Completely Different Song", "plainLyrics": "Wrong lyrics"}]
    assert lyrics.pick_lrclib(results, "Okean Elzy", require_artist=True, title="Obiymy") is None
    # Cross-script transliteration (Latin vs Japanese) still allowed
    jp = [{"artistName": "Ado", "trackName": "シャルル", "plainLyrics": "ok"}]
    assert lyrics.pick_lrclib(jp, "Ado", require_artist=True, title="Charles").text == "ok"


class FakeLrclibResponse:
    def __init__(self, status, body=None, retry_after=None):
        self.status = status
        self.body = body
        self.headers = {"Retry-After": retry_after} if retry_after is not None else {}

    async def json(self):
        return self.body

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        pass


class FakeLrclibSession:
    def __init__(self, responses):
        self.responses = responses
        self.calls = 0

    def get(self, url, params=None):
        self.calls += 1
        return self.responses.pop(0)


@pytest.mark.asyncio
async def test_lrclib_rate_limit_is_waited_out(mocker):
    sleep = mocker.patch("app.services.lyrics.asyncio.sleep")
    session = FakeLrclibSession([FakeLrclibResponse(429, retry_after="1"), FakeLrclibResponse(200, [{"id": 1}])])
    assert await _lrclib_search(session, {"q": "x"}) == [{"id": 1}]
    sleep.assert_awaited_once_with(1.0)


@pytest.mark.asyncio
async def test_lrclib_retry_wait_is_capped_and_survives_a_bad_header(mocker):
    sleep = mocker.patch("app.services.lyrics.asyncio.sleep")
    session = FakeLrclibSession(
        [
            FakeLrclibResponse(429, retry_after="120"),
            FakeLrclibResponse(429, retry_after="soon"),
            FakeLrclibResponse(200, []),
        ]
    )
    assert await _lrclib_search(session, {"q": "x"}) == []
    assert [c.args[0] for c in sleep.await_args_list] == [5.0, 1.0]


@pytest.mark.asyncio
async def test_lrclib_gives_up_after_repeated_rate_limits(mocker):
    mocker.patch("app.services.lyrics.asyncio.sleep")
    session = FakeLrclibSession([FakeLrclibResponse(429, retry_after="1") for _ in range(10)])
    assert await _lrclib_search(session, {"q": "x"}) is None
    assert session.calls == 4


@pytest.mark.asyncio
async def test_lrclib_other_errors_are_not_retried(mocker):
    sleep = mocker.patch("app.services.lyrics.asyncio.sleep")
    session = FakeLrclibSession([FakeLrclibResponse(500)])
    assert await _lrclib_search(session, {"q": "x"}) is None
    sleep.assert_not_awaited()


def test_distinct_lines_keeps_the_first_of_each_line():
    text = "Thunder\n\n  thunder \nI was caught\nThunder\nIn the middle of a railroad track"
    assert distinct_lines(text) == "Thunder\nI was caught\nIn the middle of a railroad track"
    assert distinct_lines("") == ""


def test_lyrics_beat_a_wrong_instrumental_flag():
    results = [
        {"artistName": "Michael Bublé", "instrumental": True},
        {"artistName": "Michael Bublé", "plainLyrics": "t"},
    ]
    assert lyrics.pick_lrclib(results, "Michael Bublé", require_artist=False).text == "t"


def test_search_names_drop_version_notes_and_featured_artists():
    assert lyrics.search_names("Metallica", "Seek & Destroy (Remastered)") == [
        ("Metallica", "Seek & Destroy (Remastered)"),
        ("Metallica", "Seek & Destroy"),
    ]
    assert lyrics.search_names("туди-сюди і смерть & BaWN", "Я бачу тебе")[1] == ("туди-сюди і смерть", "Я бачу тебе")
    assert lyrics.search_names("Apparat", "Goodbye feat. Soap&Skin")[1] == ("Apparat", "Goodbye")


def test_search_names_add_the_apps_name_and_skip_unknown_artists():
    names = lyrics.search_names("Taras Chubai", "Пісня буде поміж нас", [("Тарас Чубай", "Пісня буде поміж нас")])
    assert names == [("Taras Chubai", "Пісня буде поміж нас"), ("Тарас Чубай", "Пісня буде поміж нас")]
    assert lyrics.search_names("Unknown Artist", "x", [("", "y")]) == []


@pytest.mark.asyncio
async def test_alternative_name_tried_when_the_catalogue_name_finds_nothing(mocker):
    search = mocker.patch(
        "app.services.lyrics._lrclib_search",
        new_callable=AsyncMock,
        side_effect=[[], [], [{"artistName": "Тарас Чубай", "plainLyrics": "text"}]],
    )
    found = await lyrics.fetch_lyrics_lrclib("Taras Chubai", "Водограй", [("Тарас Чубай", "Водограй")])
    assert found.text == "text"
    assert search.await_args_list[2].args[1] == {"artist_name": "Тарас Чубай", "track_name": "Водограй"}


@pytest.mark.asyncio
async def test_instrumental_only_when_no_name_finds_text(mocker):
    mocker.patch(
        "app.services.lyrics._lrclib_search",
        new_callable=AsyncMock,
        side_effect=[[{"artistName": "A", "instrumental": True}], [], [], []],
    )
    found = await lyrics.fetch_lyrics_lrclib("A", "T (Live)")
    assert found is not None
    assert found.text == ""
