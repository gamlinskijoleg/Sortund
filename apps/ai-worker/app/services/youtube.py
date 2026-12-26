import asyncio
import difflib
import logging
import re
from pathlib import Path

from ytmusicapi import YTMusic

from app.core.utils import UNKNOWN_ARTIST, is_known_artist
from app.schemas.analysis import YTMetadata

logger = logging.getLogger("sortund-ai-pipeline")
yt_music_client = YTMusic()

# A short title is replaced by the YouTube hit only when the titles almost match.
SHORT_QUERY_LENGTH = 5
SHORT_QUERY_MIN_SIMILARITY = 0.9

# Covers and Ukrainian versions are searched by the whole file name: "Artist - Title" would find
# the original recording.
LOCAL_VERSION = re.compile(r"\b(?:cover|українською|ukrainian|ukr|ua|шмальцгаузен|schmalgauzen)\b", re.IGNORECASE)


async def fetch_and_validate_youtube_metadata(
    artist: str, title: str, original_filename: str, *, may_replace: bool
) -> YTMetadata:
    """Looks the track up on YouTube Music for its album.

    With `may_replace`, a hit also replaces an unknown artist and its title (when the titles are
    close enough for short ones), so a bare file name still gets a real artist.
    """
    result = YTMetadata(artist=artist, title=title)
    try:
        if LOCAL_VERSION.search(original_filename):
            query = Path(original_filename).stem.replace("_", " ")
            logger.info("Searching YouTube Music specifically for cover/local track: %r", query)
            hits = await asyncio.to_thread(yt_music_client.search, query)
        else:
            query = f"{artist} - {title}" if is_known_artist(artist) else title
            hits = await asyncio.to_thread(yt_music_client.search, query, filter="songs")
        if not hits:
            return result

        top = hits[0]
        result.album = (top.get("album") or {}).get("name") or None
        if may_replace and not is_known_artist(artist):
            found_title = top.get("title", "")
            similarity = difflib.SequenceMatcher(None, title.lower(), found_title.lower()).ratio()
            if len(title) <= SHORT_QUERY_LENGTH and similarity < SHORT_QUERY_MIN_SIMILARITY:
                logger.info("Query too short (%s), low match. YouTube result ignored.", title)
            else:
                logger.info("Auto-replacing with YouTube Music metadata for %r", title)
                artists = top.get("artists") or [{}]
                result.artist = artists[0].get("name") or UNKNOWN_ARTIST
                result.title = found_title
                result.replaced = True
    except Exception as e:  # noqa: BLE001 - enrichment is optional; any YouTube failure keeps local metadata
        logger.warning("Failed to enrich metadata from YouTube: %s", e)
    return result
