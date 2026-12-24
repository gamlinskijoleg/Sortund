"""Genre of a recording from Deezer's catalogue, for tracks Shazam does not recognise."""

from __future__ import annotations

import logging

import aiohttp

logger = logging.getLogger("sortund-ai-pipeline")

API_URL = "https://api.deezer.com"
TIMEOUT = aiohttp.ClientTimeout(total=8)


async def fetch_genre(artist: str, title: str) -> str | None:
    """Genre of the album of the best search match ("Rock", "Rap/Hip Hop"), or None."""
    try:
        async with aiohttp.ClientSession(timeout=TIMEOUT) as session:
            found = []
            # The exact fields first; a plain search when a title variant ("feat. ...") misses.
            for query in (f'artist:"{artist}" track:"{title}"', f"{artist} {title}"):
                async with session.get(f"{API_URL}/search", params={"q": query, "limit": "1"}) as response:
                    found = (await response.json(content_type=None)).get("data") or []
                if found:
                    break
            if not found:
                return None
            async with session.get(f"{API_URL}/album/{found[0]['album']['id']}") as response:
                genres = ((await response.json(content_type=None)).get("genres") or {}).get("data") or []
    except (aiohttp.ClientError, TimeoutError, ValueError, KeyError, AttributeError) as e:
        logger.warning("Deezer genre lookup failed: %s", str(e) or type(e).__name__)
        return None
    return genres[0]["name"] if genres else None
