import asyncio
import logging
from collections.abc import Callable
from http import HTTPStatus

import musicbrainzngs

from app.core.utils import is_known_artist, search_title

logger = logging.getLogger("sortund-ai-pipeline")

# MusicBrainz requires a useragent to be set
musicbrainzngs.set_useragent("SortundAIPipeline", "1.5.0", "sortund@example.com")

MAX_ATTEMPTS = 3
RETRY_DELAY_SECONDS = 2


def _is_not_found(error: musicbrainzngs.MusicBrainzError) -> bool:
    return getattr(getattr(error, "cause", None), "code", None) == HTTPStatus.NOT_FOUND


async def _query(call: Callable[[], dict], what: str) -> dict | None:
    """Runs a blocking MusicBrainz call, retrying transient errors; None when it keeps failing or 404s."""
    for attempt in range(1, MAX_ATTEMPTS + 1):
        try:
            return await asyncio.to_thread(call)
        except musicbrainzngs.MusicBrainzError as e:
            if _is_not_found(e):
                return None
            if attempt == MAX_ATTEMPTS:
                logger.warning("MusicBrainz %s failed after %d attempts: %s", what, MAX_ATTEMPTS, e)
                return None
            logger.warning("MusicBrainz %s error (attempt %d/%d): %s", what, attempt, MAX_ATTEMPTS, e)
            await asyncio.sleep(RETRY_DELAY_SECONDS)
    return None


def _earliest_year(recordings: list[dict]) -> int | None:
    """Oldest release year across all releases of the recordings — the original release."""
    years = []
    for recording in recordings:
        for release in recording.get("release-list", []):
            year = (release.get("date") or "").split("-")[0]
            if year.isdigit():
                years.append(int(year))
    return min(years, default=None)


async def fetch_release_year_from_musicbrainz_by_isrc(isrc: str) -> int | None:
    """Searches for track release year by ISRC code via MusicBrainz API."""
    if not isrc:
        return None
    result = await _query(
        lambda: musicbrainzngs.get_recordings_by_isrc(isrc, includes=["releases"]),
        "ISRC lookup",
    )
    recordings = ((result or {}).get("isrc") or {}).get("recording-list")
    return _earliest_year(recordings) if recordings else None


async def fetch_release_year_from_musicbrainz(artist: str, title: str) -> int | None:
    """Searches for track release year using MusicBrainz API."""
    if not is_known_artist(artist):
        return None

    clean_title = search_title(title)
    query = f'artist:"{artist}" AND recording:"{clean_title}"'
    result = await _query(lambda: musicbrainzngs.search_recordings(query=query, limit=50), "search")
    best_year = _earliest_year((result or {}).get("recording-list", []))
    if best_year:
        logger.info("MusicBrainz found release year %s for %s - %s", best_year, artist, clean_title)
    return best_year
