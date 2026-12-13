import asyncio
import logging
from collections.abc import Callable
from datetime import UTC, datetime
from http import HTTPStatus

import musicbrainzngs

from app.core.utils import is_known_artist, search_title

logger = logging.getLogger("sortund-ai-pipeline")

# MusicBrainz requires a useragent to be set
musicbrainzngs.set_useragent("SortundAIPipeline", "1.5.0", "sortund@example.com")

MUSICBRAINZ_TIMEOUT_SECONDS = 15.0
MIN_VALID_YEAR = 1900


def _is_not_found(error: musicbrainzngs.MusicBrainzError) -> bool:
    return getattr(getattr(error, "cause", None), "code", None) == HTTPStatus.NOT_FOUND


def _escape_lucene(value: str) -> str:
    return value.replace("\\", "\\\\").replace('"', '\\"')


async def _query(call: Callable[[], dict], what: str) -> dict | None:
    """Runs a blocking MusicBrainz call with a hard timeout; musicbrainzngs retries internally."""
    try:
        return await asyncio.wait_for(asyncio.to_thread(call), timeout=MUSICBRAINZ_TIMEOUT_SECONDS)
    except musicbrainzngs.MusicBrainzError as e:
        if not _is_not_found(e):
            logger.warning("MusicBrainz %s failed: %s", what, e)
    except TimeoutError:
        logger.warning("MusicBrainz %s timed out after %.0f s", what, MUSICBRAINZ_TIMEOUT_SECONDS)
    return None


def _earliest_year(recordings: list[dict]) -> int | None:
    """Oldest valid release year across all releases of the recordings — the original release."""
    max_year = datetime.now(UTC).year + 1
    years = []
    for recording in recordings:
        for release in recording.get("release-list", []):
            raw = (release.get("date") or "").split("-")[0]
            if raw.isdigit():
                year = int(raw)
                if MIN_VALID_YEAR <= year <= max_year:
                    years.append(year)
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
    query = f'artist:"{_escape_lucene(artist)}" AND recording:"{_escape_lucene(clean_title)}"'
    result = await _query(lambda: musicbrainzngs.search_recordings(query=query, limit=50), "search")
    best_year = _earliest_year((result or {}).get("recording-list", []))
    if best_year:
        logger.info("MusicBrainz found release year %s for %s - %s", best_year, artist, clean_title)
    return best_year
