from unittest.mock import AsyncMock

import pytest

from app.core.utils import UNKNOWN_ARTIST
from app.services.youtube import fetch_and_validate_youtube_metadata


def _hit(title, artist, album):
    return [{"title": title, "artists": [{"name": artist}], "album": {"name": album}}]


@pytest.mark.asyncio
async def test_known_artist_keeps_the_name_and_takes_the_album(mocker):
    mocker.patch("asyncio.to_thread", new_callable=AsyncMock, return_value=_hit("Other", "Someone", "Test Album"))

    result = await fetch_and_validate_youtube_metadata("Artist", "Title", "artist - title.mp3", may_replace=True)

    assert (result.artist, result.title, result.album, result.replaced) == ("Artist", "Title", "Test Album", False)


@pytest.mark.asyncio
async def test_unknown_artist_is_replaced_by_the_hit(mocker):
    mocker.patch("asyncio.to_thread", new_callable=AsyncMock, return_value=_hit("Real Title", "Real Artist", "Album"))

    result = await fetch_and_validate_youtube_metadata(
        UNKNOWN_ARTIST, "Long Enough Title", "title.mp3", may_replace=True
    )

    assert (result.artist, result.title, result.replaced) == ("Real Artist", "Real Title", True)


@pytest.mark.asyncio
async def test_recognised_names_are_never_replaced(mocker):
    mocker.patch("asyncio.to_thread", new_callable=AsyncMock, return_value=_hit("Real Title", "Real Artist", "Album"))

    result = await fetch_and_validate_youtube_metadata(UNKNOWN_ARTIST, "Long Title", "x.mp3", may_replace=False)

    assert (result.artist, result.title, result.replaced) == (UNKNOWN_ARTIST, "Long Title", False)


@pytest.mark.asyncio
async def test_short_title_needs_a_close_match(mocker):
    mocker.patch("asyncio.to_thread", new_callable=AsyncMock, return_value=_hit("Something else", "X", "Album"))

    result = await fetch_and_validate_youtube_metadata(UNKNOWN_ARTIST, "Hi", "hi.mp3", may_replace=True)

    assert (result.title, result.replaced) == ("Hi", False)


@pytest.mark.asyncio
async def test_covers_search_by_the_file_name(mocker):
    search = mocker.patch("asyncio.to_thread", new_callable=AsyncMock, return_value=[])

    await fetch_and_validate_youtube_metadata("A", "T", "Song_(ukr cover).mp3", may_replace=True)
    assert search.await_args.args[1] == "Song (ukr cover)"

    await fetch_and_validate_youtube_metadata("A", "Guardian", "A - Guardian.mp3", may_replace=True)
    assert search.await_args.args[1] == "A - Guardian"  # "ua" inside a word is not a marker


@pytest.mark.asyncio
async def test_youtube_failure_keeps_the_name(mocker):
    mocker.patch("asyncio.to_thread", new_callable=AsyncMock, side_effect=Exception("YT Error"))

    result = await fetch_and_validate_youtube_metadata("Artist", "Title", "artist - title.mp3", may_replace=True)

    assert (result.artist, result.title, result.album) == ("Artist", "Title", None)
