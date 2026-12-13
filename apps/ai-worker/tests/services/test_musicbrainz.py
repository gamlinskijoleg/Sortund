from unittest.mock import AsyncMock

import pytest

from app.services.musicbrainz import (
    fetch_release_year_from_musicbrainz,
    fetch_release_year_from_musicbrainz_by_isrc,
)


@pytest.mark.asyncio
async def test_fetch_release_year_by_isrc_success(mocker):
    # Mock asyncio.to_thread and musicbrainzngs
    mock_get = mocker.patch("musicbrainzngs.get_recordings_by_isrc")
    mock_get.return_value = {
        "isrc": {
            "recording-list": [
                {
                    "release-list": [
                        {"date": "2010-05-01"},
                        {"date": "2008"},
                    ]
                }
            ]
        }
    }

    # Actually need to mock asyncio.to_thread because that's what's called
    mocker.patch("asyncio.to_thread", new_callable=AsyncMock, return_value=mock_get.return_value)

    year = await fetch_release_year_from_musicbrainz_by_isrc("ISRC123")
    assert year == 2008


@pytest.mark.asyncio
async def test_fetch_release_year_by_isrc_not_found(mocker):
    mocker.patch("asyncio.to_thread", new_callable=AsyncMock, return_value={})
    year = await fetch_release_year_from_musicbrainz_by_isrc("ISRC123")
    assert year is None


@pytest.mark.asyncio
async def test_fetch_release_year_by_isrc_empty_isrc():
    year = await fetch_release_year_from_musicbrainz_by_isrc("")
    assert year is None


@pytest.mark.asyncio
async def test_fetch_release_year_success(mocker):
    mock_result = {
        "recording-list": [
            {
                "release-list": [
                    {"date": "1999-12-31"},
                    {"date": "2005"},
                ]
            }
        ]
    }
    mocker.patch(
        "asyncio.to_thread",
        new_callable=AsyncMock,
        return_value=mock_result,
    )

    year = await fetch_release_year_from_musicbrainz("Artist", "Title")
    assert year == 1999


@pytest.mark.asyncio
async def test_fetch_release_year_unknown_artist():
    year = await fetch_release_year_from_musicbrainz("Unknown Artist", "Title")
    assert year is None


@pytest.mark.asyncio
async def test_musicbrainz_ignores_zero_year_and_escapes_quotes(mocker):
    captured = {}

    def fake_search(*, query, limit):
        captured["query"] = query
        captured["limit"] = limit
        return {
            "recording-list": [
                {"release-list": [{"date": "0000"}, {"date": "2019-05-01"}]},
            ]
        }

    mocker.patch("musicbrainzngs.search_recordings", side_effect=fake_search)
    year = await fetch_release_year_from_musicbrainz('"Weird Al" Yankovic', '"Heroes"')
    assert year == 2019
    assert r"\"Weird Al\"" in captured["query"]
    assert r"\"Heroes\"" in captured["query"]
