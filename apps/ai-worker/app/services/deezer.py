"""Release year and genre of a recording from Deezer's catalogue (https://developers.deezer.com/api)."""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass

import aiohttp

from app.core.utils import year_of_date

logger = logging.getLogger("sortund-ai-pipeline")

API_URL = "https://api.deezer.com"
TIMEOUT = aiohttp.ClientTimeout(total=8)
# Deezer allows 50 requests per 5 s and answers more with error code 4 in an HTTP 200 body.
QUOTA_EXCEEDED = 4
ATTEMPTS = 3
QUOTA_WAIT_S = 1.0


@dataclass
class DeezerRelease:
    genre: str | None
    """Genre of the album ("Rock", "Rap/Hip Hop")."""
    year: int | None


async def _get(session: aiohttp.ClientSession, path: str, params: dict[str, str] | None = None) -> dict:
    for _ in range(ATTEMPTS):
        async with session.get(f"{API_URL}/{path}", params=params) as response:
            data = await response.json(content_type=None)
        if not isinstance(data, dict):
            return {}
        if (data.get("error") or {}).get("code") != QUOTA_EXCEEDED:
            return data
        await asyncio.sleep(QUOTA_WAIT_S)
    logger.warning("Deezer quota kept being exceeded")
    return {}


async def fetch_year_by_isrc(isrc: str) -> int | None:
    """Release date of the recording with this ISRC."""
    try:
        async with aiohttp.ClientSession(timeout=TIMEOUT) as session:
            track = await _get(session, f"track/isrc:{isrc}")
    except (aiohttp.ClientError, TimeoutError, ValueError) as e:
        logger.warning("Deezer ISRC lookup failed: %s", str(e) or type(e).__name__)
        return None
    return year_of_date(track.get("release_date"))


async def fetch_release(artist: str, title: str) -> DeezerRelease | None:
    """Year and album genre of the best search match, or None when Deezer does not know the track."""
    try:
        async with aiohttp.ClientSession(timeout=TIMEOUT) as session:
            found = []
            # The exact fields first; a plain search when a title variant ("feat. ...") misses.
            for query in (f'artist:"{artist}" track:"{title}"', f"{artist} {title}"):
                found = (await _get(session, "search", {"q": query, "limit": "1"})).get("data") or []
                if found:
                    break
            if not found:
                return None
            # Search results carry no dates; the track has its own, the album its genres.
            track = await _get(session, f"track/{found[0]['id']}")
            album = await _get(session, f"album/{found[0]['album']['id']}")
    except (aiohttp.ClientError, TimeoutError, ValueError, KeyError, TypeError) as e:
        logger.warning("Deezer lookup failed: %s", str(e) or type(e).__name__)
        return None
    genres = (album.get("genres") or {}).get("data") or []
    return DeezerRelease(genre=genres[0]["name"] if genres else None, year=year_of_date(track.get("release_date")))
