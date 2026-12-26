"""Earliest release year of a song in Apple's iTunes catalogue (iTunes Search API, no key).

Apple Music dates a recording by the album it is on now, often a reissue or a best-of ("Strangers in the
Night" on a 2008 compilation); the search lists the song's other releases too, the original among them.
"""

from __future__ import annotations

import logging
import re
from http import HTTPStatus

import aiohttp

from app.core.utils import name_key, plain_title, same_artist, year_of_date

logger = logging.getLogger("sortund-ai-pipeline")

SEARCH_URL = "https://itunes.apple.com/search"
TIMEOUT = aiohttp.ClientTimeout(total=8)
# Live, sped-up or remixed releases come out after the original, yet some are dated before it.
_OTHER_VERSION_RE = re.compile(
    r"[(\[][^)\]]*\b(?:live|sped|slowed|remix|mix|instrumental|karaoke|acoustic|demo|reverb|nightcore|cover|edit"
    r"|version)\b[^)\]]*[)\]]|\s-\s.*\b(?:live|remix|sped|slowed|version)\b",
    re.IGNORECASE,
)
_ORIGINAL_VERSION_RE = re.compile(r"\b(?:lp|album|single|original|mono|stereo) version\b", re.IGNORECASE)


def _is_other_version(track_name: str) -> bool:
    return bool(_OTHER_VERSION_RE.search(track_name)) and not _ORIGINAL_VERSION_RE.search(track_name)


async def fetch_earliest_year(artist: str, title: str) -> int | None:
    """Year of the artist's earliest release of the song, not counting live and other versions."""
    params = {"term": f"{artist} {plain_title(title)}", "media": "music", "entity": "song", "limit": "50"}
    try:
        async with (
            aiohttp.ClientSession(timeout=TIMEOUT) as session,
            session.get(SEARCH_URL, params=params) as response,
        ):
            if response.status != HTTPStatus.OK:
                # Apple allows about 20 searches a minute and answers more with 403.
                logger.warning("iTunes search answered HTTP %s", response.status)
                return None
            data = await response.json(content_type=None)
    except (aiohttp.ClientError, TimeoutError, ValueError) as e:
        logger.warning("iTunes search failed: %s", str(e) or type(e).__name__)
        return None
    song = name_key(plain_title(title))
    years = [
        year_of_date(item.get("releaseDate"))
        for item in data.get("results") or []
        if same_artist(artist, item.get("artistName") or "")
        and name_key(plain_title(item.get("trackName") or "")) == song
        and not _is_other_version(item.get("trackName") or "")
    ]
    return min((year for year in years if year), default=None)
