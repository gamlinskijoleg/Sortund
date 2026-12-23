"""Release year from MusicBrainz (JSON web service, https://musicbrainz.org/doc/MusicBrainz_API)."""

import asyncio
import logging
import time
from datetime import UTC, datetime
from http import HTTPStatus
from urllib.parse import quote

import aiohttp

from app.core.utils import is_known_artist, search_title

logger = logging.getLogger("sortund-ai-pipeline")

API_URL = "https://musicbrainz.org/ws/2"
# MusicBrainz requires an identifying User-Agent with a contact.
HEADERS = {"User-Agent": "SortundAIPipeline/1.5.0 ( sortund@example.com )", "Accept": "application/json"}
# The year is optional: a slow or busy MusicBrainz must not hold up the analysis.
TIMEOUT = aiohttp.ClientTimeout(total=5)
# MusicBrainz allows one request per second per client; faster ones get 503.
MIN_REQUEST_INTERVAL_S = 1.0
MIN_VALID_YEAR = 1900


class _RateLimit:
    next_request_at = 0.0


async def _wait_turn() -> None:
    """Spaces requests MIN_REQUEST_INTERVAL_S apart (one event loop, so no lock is needed)."""
    now = time.monotonic()
    start = max(now, _RateLimit.next_request_at)
    _RateLimit.next_request_at = start + MIN_REQUEST_INTERVAL_S
    await asyncio.sleep(start - now)


def _escape_lucene(value: str) -> str:
    return value.replace("\\", "\\\\").replace('"', '\\"')


async def _get(path: str, params: dict[str, str], what: str) -> dict | None:
    """One MusicBrainz request; None when nothing is found or MusicBrainz cannot answer in time."""
    await _wait_turn()
    try:
        async with (
            aiohttp.ClientSession(timeout=TIMEOUT, headers=HEADERS) as session,
            session.get(f"{API_URL}/{path}", params={**params, "fmt": "json"}) as response,
        ):
            if response.status == HTTPStatus.NOT_FOUND:
                return None
            if response.status != HTTPStatus.OK:
                logger.warning("MusicBrainz %s failed with HTTP %s", what, response.status)
                return None
            data = await response.json()
    except (aiohttp.ClientError, TimeoutError, ValueError) as e:
        logger.warning("MusicBrainz %s failed: %s", what, str(e) or type(e).__name__)
        return None
    return data if isinstance(data, dict) else None


def _earliest_year(recordings: list[dict]) -> int | None:
    """Oldest valid release year across all releases of the recordings: the original release."""
    max_year = datetime.now(UTC).year + 1
    years = []
    for recording in recordings:
        for release in recording.get("releases") or []:
            raw = (release.get("date") or "").split("-")[0]
            if raw.isdigit():
                year = int(raw)
                if MIN_VALID_YEAR <= year <= max_year:
                    years.append(year)
    return min(years, default=None)


async def fetch_release_year_from_musicbrainz_by_isrc(isrc: str) -> int | None:
    """Release year of the recordings with this ISRC."""
    if not isrc:
        return None
    result = await _get(f"isrc/{quote(isrc, safe='')}", {"inc": "releases"}, "ISRC lookup")
    return _earliest_year((result or {}).get("recordings") or [])


async def fetch_release_year_from_musicbrainz(artist: str, title: str) -> int | None:
    """Release year of recordings found by artist and title."""
    if not is_known_artist(artist):
        return None

    clean_title = search_title(title)
    query = f'artist:"{_escape_lucene(artist)}" AND recording:"{_escape_lucene(clean_title)}"'
    result = await _get("recording", {"query": query, "limit": "50"}, "search")
    best_year = _earliest_year((result or {}).get("recordings") or [])
    if best_year:
        logger.info("MusicBrainz found release year %s for %s - %s", best_year, artist, clean_title)
    return best_year
