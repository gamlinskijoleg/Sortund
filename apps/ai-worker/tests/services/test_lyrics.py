from unittest.mock import AsyncMock

import numpy as np
import pytest

from app.services import lyrics
from app.services.lyrics import _strip_lrc, detect_text_language, get_lyrics


def test_strip_lrc_timestamps():
    assert _strip_lrc("[00:01.00] Hello\n[00:02.50]World\n\n") == "Hello\nWorld"


def test_detect_text_language():
    lang, conf = detect_text_language("Ти моя любов, і я завжди буду поруч з тобою в цьому місті")
    assert lang == "uk"
    assert conf > 0.5
    assert detect_text_language("short") == (None, 0.0)


@pytest.mark.asyncio
async def test_no_vocals_skips_everything(mocker):
    lrclib = mocker.patch("app.services.lyrics.fetch_lyrics_lrclib", new_callable=AsyncMock)
    result = await get_lyrics("A", "T", np.zeros(10, np.float32), has_vocals=False)
    assert result.text is None
    assert result.language is None
    lrclib.assert_not_called()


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
    whisper = mocker.patch("app.services.lyrics.transcribe_vocals")
    result = await get_lyrics("A", "T", np.zeros(10, np.float32), has_vocals=True)
    assert result.source == "lrclib"
    assert result.language == "en"
    assert result.synced.startswith("[00:01.00]")
    whisper.assert_not_called()


@pytest.mark.asyncio
async def test_whisper_fallback_uses_confident_language_only(mocker):
    mocker.patch("app.services.lyrics.fetch_lyrics_lrclib", new_callable=AsyncMock, return_value=None)
    mocker.patch("app.services.lyrics.transcribe_vocals", return_value=("la la la", "uk", 0.92))
    result = await get_lyrics("A", "T", np.zeros(10, np.float32), has_vocals=True)
    assert (result.source, result.language, result.language_confidence) == ("whisper", "uk", 0.92)

    mocker.patch("app.services.lyrics.transcribe_vocals", return_value=("garbage", "eu", 0.51))
    result = await get_lyrics("A", "T", np.zeros(10, np.float32), has_vocals=True)
    assert result.language is None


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
async def test_lrclib_instrumental_skips_whisper(mocker):
    mocker.patch(
        "app.services.lyrics.fetch_lyrics_lrclib", new_callable=AsyncMock, return_value=lyrics.LrclibLyrics("")
    )
    whisper = mocker.patch("app.services.lyrics.transcribe_vocals")
    result = await get_lyrics("Artist", "Track", np.zeros(16000, np.float32), has_vocals=True)
    assert result.text is None
    assert result.source is None
    whisper.assert_not_called()


@pytest.mark.asyncio
async def test_short_lrclib_text_respects_whisper_language_confidence(mocker):
    mocker.patch(
        "app.services.lyrics.fetch_lyrics_lrclib",
        new_callable=AsyncMock,
        return_value=lyrics.LrclibLyrics("La la la"),
    )
    mocker.patch("app.services.lyrics.transcribe_vocals", return_value=(None, "ja", 0.2))
    result = await get_lyrics("Artist", "Short", np.zeros(16000, np.float32), has_vocals=True)
    assert result.text == "La la la"
    assert result.source == "lrclib"
    assert result.language is None
    assert result.language_confidence == 0.0


def test_pick_lrclib_rejects_unrelated_same_script_title():
    results = [{"artistName": "Okean Elzy", "trackName": "Completely Different Song", "plainLyrics": "Wrong lyrics"}]
    assert lyrics.pick_lrclib(results, "Okean Elzy", require_artist=True, title="Obiymy") is None
    # Cross-script transliteration (Latin vs Japanese) still allowed
    jp = [{"artistName": "Ado", "trackName": "シャルル", "plainLyrics": "ok"}]
    assert lyrics.pick_lrclib(jp, "Ado", require_artist=True, title="Charles").text == "ok"
