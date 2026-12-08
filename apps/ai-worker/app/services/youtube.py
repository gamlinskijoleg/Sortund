import asyncio
import difflib
import logging

from ytmusicapi import YTMusic

from app.schemas.analysis import YTMetadata

logger = logging.getLogger("sortund-ai-pipeline")
yt_music_client = YTMusic()

# A short filename-only query is replaced by the YouTube hit only when the titles almost match.
SHORT_QUERY_LENGTH = 5
SHORT_QUERY_MIN_SIMILARITY = 0.9


async def fetch_and_validate_youtube_metadata(
    artist: str, title: str, source_analysis: str, original_filename: str
) -> YTMetadata:
    """Searches for a track on YouTube Music and validates the match to protect local releases."""
    enrichment = YTMetadata(
        extra_info=[],
        source=source_analysis,
        title=title,
        artist=artist,
        year=None,
    )

    try:
        fn_lower = original_filename.lower()
        is_cover_or_local = any(
            m in fn_lower
            for m in [
                "cover",
                "українською",
                "ukrainian",
                "ukr",
                "ua",
                "шмальцгаузен",
                "schmalgauzen",
            ]
        )

        if is_cover_or_local:
            search_query = original_filename.rsplit(".", 1)[0].replace("_", " ")
            logger.info("Searching YouTube Music specifically for cover/local track: %r", search_query)
            yt_search = await asyncio.to_thread(yt_music_client.search, search_query)
        else:
            search_query = f"{artist} - {title}" if artist != "Unknown Artist" else title
            yt_search = await asyncio.to_thread(yt_music_client.search, search_query, filter="songs")

        if yt_search:
            top_hit = yt_search[0]
            found_title = top_hit.get("title", "")
            found_artist = top_hit["artists"][0].get("name", "") if top_hit.get("artists") else "Unknown Artist"

            similarity = difflib.SequenceMatcher(None, title.lower(), found_title.lower()).ratio()

            if source_analysis == "Filename Local Parser" and artist == "Unknown Artist":
                if len(title) <= SHORT_QUERY_LENGTH and similarity < SHORT_QUERY_MIN_SIMILARITY:
                    logger.info("Query too short (%s), low match. YouTube result ignored.", title)
                else:
                    logger.info("Auto-replacing with YouTube Music metadata for %r", title)
                    enrichment.title = found_title
                    enrichment.artist = found_artist
                    enrichment.source = "YouTube Music Search Engine"

            album_name = (top_hit.get("album") or {}).get("name", "")
            if album_name:
                enrichment.extra_info.append(f"Album: {album_name}")

    except Exception as e:  # noqa: BLE001 — enrichment is optional; any YouTube failure keeps local metadata
        logger.warning("Failed to enrich metadata from YouTube: %s", e)

    return enrichment
