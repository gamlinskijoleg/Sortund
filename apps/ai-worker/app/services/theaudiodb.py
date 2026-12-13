import logging
from http import HTTPStatus

import aiohttp

from app.core.utils import is_known_artist, search_title

logger = logging.getLogger("sortund-ai-pipeline")

API_URL = "https://www.theaudiodb.com/api/v1/json/2"


class TheAudioDBClient:
    session: aiohttp.ClientSession | None = None

    @classmethod
    def get_session(cls) -> aiohttp.ClientSession:
        if cls.session is None or cls.session.closed:
            cls.session = aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=10))
        return cls.session

    @classmethod
    async def close(cls) -> None:
        if cls.session:
            await cls.session.close()
            cls.session = None


async def _get_list(session: aiohttp.ClientSession, endpoint: str, params: dict[str, str], key: str) -> list[dict]:
    """The ``key`` array of a TheAudioDB response; empty when the request fails or nothing is found."""
    async with session.get(f"{API_URL}/{endpoint}", params=params) as response:
        if response.status != HTTPStatus.OK:
            return []
        data = await response.json()
    items = data.get(key) if isinstance(data, dict) else None
    return items if isinstance(items, list) else []


async def fetch_release_year_from_theaudiodb(artist: str, title: str) -> int | None:
    """Searches for track release year using TheAudioDB API: track search → its album → album year."""
    if not is_known_artist(artist):
        return None

    clean_title = search_title(title)
    session = TheAudioDBClient.get_session()
    try:
        tracks = await _get_list(session, "searchtrack.php", {"s": artist, "t": clean_title}, "track")
        id_album = next((track["idAlbum"] for track in tracks if track.get("idAlbum")), None)
        if not id_album:
            return None
        albums = await _get_list(session, "album.php", {"m": str(id_album)}, "album")
    except (aiohttp.ClientError, TimeoutError, ValueError) as e:
        logger.warning("TheAudioDB lookup failed: %s", e)
        return None

    year = str((albums[0] if albums else {}).get("intYearReleased") or "")
    if not year.isdigit() or year == "0":
        return None
    logger.info("TheAudioDB found release year %s for %s - %s", year, artist, clean_title)
    return int(year)
