from unittest.mock import AsyncMock

import pytest

from app.services.shazam import recognize_via_shazam_local, shazam_client


@pytest.mark.asyncio
async def test_recognize_via_shazam_local_success(
    mocker,
):
    mock_shazam = mocker.patch("app.services.shazam.shazam_client")
    mock_shazam.recognize = AsyncMock(
        return_value={
            "track": {
                "title": "Test Title",
                "subtitle": "Test Artist",
                "images": {"coverart": "http://example.com/art.jpg"},
                "isrc": "TEST12345",
                "key": "12345",
                "sections": [
                    {
                        "type": "SONG",
                        "metadata": [{"title": "Album", "text": "X"}, {"title": "Released", "text": "1985"}],
                    },
                    {"type": "LYRICS"},
                ],
            }
        }
    )

    result = await recognize_via_shazam_local("dummy.mp3")
    assert result.artist == "Test Artist"
    assert result.title == "Test Title"
    assert result.artwork == "http://example.com/art.jpg"
    assert result.isrc == "TEST12345"
    assert result.shazam_key == "12345"
    assert result.year == 1985


@pytest.mark.asyncio
async def test_recognize_via_shazam_local_not_found(mocker):
    mock_shazam = mocker.patch("app.services.shazam.shazam_client")
    mock_shazam.recognize = AsyncMock(return_value={})  # No track key

    result = await recognize_via_shazam_local("dummy.mp3")
    assert result is None


@pytest.mark.asyncio
async def test_recognize_via_shazam_local_exception(mocker):
    mock_shazam = mocker.patch("app.services.shazam.shazam_client")
    mock_shazam.recognize = AsyncMock(side_effect=Exception("API Error"))

    result = await recognize_via_shazam_local("dummy.mp3")
    assert result is None


@pytest.mark.asyncio
async def test_m4a_is_handed_to_shazam_as_wav_bytes(mocker, tmp_path):
    """Shazam's core runs the ffmpeg program for AAC; the worker decodes it to WAV itself."""
    mocker.patch("app.services.shazam.needs_av", return_value=True)
    mocker.patch("app.services.shazam.wav_bytes_via_av", return_value=b"RIFF....WAVE")
    mock_shazam = mocker.patch("app.services.shazam.shazam_client")
    mock_shazam.recognize = AsyncMock(return_value={})

    await recognize_via_shazam_local(str(tmp_path / "track.m4a"))
    mock_shazam.recognize.assert_awaited_once_with(b"RIFF....WAVE")


@pytest.mark.asyncio
async def test_mp3_path_goes_to_shazam_unchanged(mocker):
    mocker.patch("app.services.shazam.needs_av", return_value=False)
    mock_shazam = mocker.patch("app.services.shazam.shazam_client")
    mock_shazam.recognize = AsyncMock(return_value={})

    await recognize_via_shazam_local("song.mp3")
    mock_shazam.recognize.assert_awaited_once_with("song.mp3")


@pytest.mark.asyncio
async def test_no_release_year_when_shazam_lists_none(mocker):
    mock_shazam = mocker.patch("app.services.shazam.shazam_client")
    mock_shazam.recognize = AsyncMock(
        return_value={"track": {"title": "T", "subtitle": "A", "sections": [{"metadata": [{"title": "Label"}]}]}}
    )
    assert (await recognize_via_shazam_local("dummy.mp3")).year is None


def test_retries_are_bounded():
    assert shazam_client.http_client.retry_options.attempts <= 3
