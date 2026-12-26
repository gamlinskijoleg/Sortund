import asyncio
import logging

from aiohttp_retry import ExponentialRetry
from shazamio import Shazam
from shazamio.client import HTTPClient

from app.core.utils import UNKNOWN_ARTIST, year_of_date
from app.ml.features import needs_av, wav_bytes_via_av
from app.schemas.analysis import Recognition

logger = logging.getLogger("sortund-ai-pipeline")
SHAZAM_TIMEOUT_SECONDS = 15.0
shazam_client = Shazam(
    http_client=HTTPClient(
        retry_options=ExponentialRetry(attempts=3, max_timeout=5.0, statuses={500, 502, 503, 504, 429})
    )
)

# Longest audio handed to Shazam after our own decoding (the uploads are fragments or whole tracks).
MAX_DECODED_SECONDS = 600.0


async def close_shazam() -> None:
    await shazam_client.http_client.close()


async def _signature_source(file_path: str) -> str | bytes:
    """What Shazam's core can read itself: the file path, or the audio decoded to WAV.

    Its Linux build decodes MP3, FLAC, OGG and WAV natively but runs the ffmpeg program for anything
    else (AAC in .m4a); the image has no ffmpeg, so those files are decoded here with PyAV.
    """
    if not await asyncio.to_thread(needs_av, file_path):
        return file_path
    return await asyncio.to_thread(wav_bytes_via_av, file_path, MAX_DECODED_SECONDS)


def _release_year(track: dict) -> int | None:
    """Apple Music's release year, listed among the song's details ("Released": "1985")."""
    for section in track.get("sections") or []:
        for item in section.get("metadata") or []:
            if item.get("title") == "Released":
                return year_of_date(item.get("text"))
    return None


async def recognize_via_shazam_local(file_path: str) -> Recognition | None:
    """Recognises the track by its acoustic fingerprint via the Shazam API."""
    try:
        source = await _signature_source(file_path)
        out = await asyncio.wait_for(shazam_client.recognize(source), timeout=SHAZAM_TIMEOUT_SECONDS)
        track = out.get("track") if out else None
        if track:
            return Recognition(
                title=track.get("title") or "Unknown Title",
                artist=track.get("subtitle") or UNKNOWN_ARTIST,
                artwork=(track.get("images") or {}).get("coverart"),
                isrc=track.get("isrc"),
                shazam_key=str(track["key"]) if track.get("key") else None,
                genre=(track.get("genres") or {}).get("primary"),
                year=_release_year(track),
            )
    except Exception as e:  # noqa: BLE001 - recognition is optional; any Shazam failure falls back to tags
        logger.warning("Shazam recognition failure: %s", e)
    return None
