"""Online check of artist / title for file names the app could not split with confidence.

The app parses names offline (apps/frontend/src/library/title-parser.ts) and sends only the
uncertain ones: "Cannibal Corpse Encased in Concrete", "I Got You - Bebe Rexha", "Тетяна".
Music catalogues decide which words are the artist; the title is always taken from the file name
itself (catalogues return transliterated or translated titles: "V Kolizei", "唱 - Show").

Rules (agreed in the design review):
- YouTube Music songs first, Deezer as a second opinion, YouTube videos to find the split point;
- a candidate counts only when both its artist and its title appear in the file name;
- a name without any artist words gets an artist only when both services agree and the title
  matches exactly;
- covers never take the artist from a catalogue (it would be the original performer).
"""

from __future__ import annotations

import asyncio
import logging
import re
import unicodedata
from dataclasses import dataclass
from typing import Any, List, Optional, Sequence, Tuple

import aiohttp

logger = logging.getLogger("sortund-ai-pipeline")

Candidate = Tuple[str, str]  # (artist, title)


@dataclass
class LookupResult:
    artist: Optional[str] = None
    title: Optional[str] = None
    source: Optional[str] = None  # "ytmusic" | "deezer" | "agreement" | "video"


def norm(s: str) -> str:
    s = unicodedata.normalize("NFKC", s or "").casefold().replace("’", "'").replace("ʼ", "'")
    s = re.sub(r"[^\w\s]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def key(s: str) -> str:
    return re.sub(r"[\W_]+", "", unicodedata.normalize("NFKC", s or "").casefold())


def strip_version(title: str) -> str:
    stripped = re.sub(r"\s*[\(\[].*?[\)\]]", "", title or "").strip()
    stripped = re.sub(r"\s+-\s+.*$", "", stripped)  # "唱 - Show": the translation after a dash
    return stripped or title


def part_in(part: str, query: str) -> bool:
    """All words of `part` (or at least 80 % of two or more) occur in the query."""
    p = norm(part)
    if not p:
        return False
    q = f" {norm(query)} "
    if f" {p} " in q:
        return True
    words = p.split()
    hits = sum(1 for w in words if f" {w} " in q)
    return len(words) >= 2 and hits / len(words) >= 0.8


def split_artists(artist: str) -> List[str]:
    return [a.strip() for a in re.split(r",|&| feat\.? | x | and ", artist or "") if a.strip()]


def consistent(candidate: Candidate, query: str) -> bool:
    artist, title = candidate
    artist_ok = part_in(artist, query) or any(part_in(a, query) for a in split_artists(artist))
    return artist_ok and part_in(strip_version(title), query)


def matched_artist(candidate_artist: str, query: str) -> str:
    """The catalogue artist, or the credited name of it that the file name actually contains."""
    if part_in(candidate_artist, query):
        return candidate_artist
    for a in split_artists(candidate_artist):
        if part_in(a, query):
            return a
    return candidate_artist


def remainder(query: str, artist: str) -> Optional[str]:
    """The file name without the artist's words at its start or end: the title."""
    words = query.split()
    target = key(artist)
    if not target:
        return None
    for i in range(1, len(words) + 1):  # artist at the start
        if key(" ".join(words[:i])) == target:
            rest = words[i:]
            break
    else:
        for i in range(len(words) - 1, -1, -1):  # artist at the end
            if key(" ".join(words[i:])) == target:
                rest = words[:i]
                break
        else:
            return None
    text = " ".join(rest)
    text = re.sub(r"^(?:[-–—|:]\s*|by\s+)+", "", text, flags=re.I)
    text = re.sub(r"(?:\s*[-–—|:]|\s+by|\s+feat\.?|\s+ft\.?)+$", "", text, flags=re.I).strip()
    return text or None


def _first(artist: str) -> str:
    return (split_artists(artist) or [artist])[0]


def resolve(
    query: str,
    is_cover: bool,
    ytm: Sequence[Candidate],
    deezer: Sequence[Candidate],
    videos: Sequence[str],
    hint_artist: Optional[str] = None,
    hint_title: Optional[str] = None,
) -> LookupResult:
    """Decides artist and title for one file name from catalogue answers (pure, testable).

    `hint_artist` / `hint_title` are the app's own split ("Left - Right"); the catalogue may only
    confirm it or turn it around, never cut it differently.
    """
    if is_cover or not query.strip():
        return LookupResult()
    candidates = [(c, "ytmusic") for c in ytm] + [(c, "deezer") for c in deezer]

    if hint_artist and hint_title:
        for (artist, title), source in candidates:
            if not consistent((artist, title), query):
                continue
            main = _first(artist)
            if part_in(main, hint_artist) and part_in(strip_version(title), hint_title):
                return LookupResult(source="confirmed")
            if part_in(main, hint_title) and part_in(strip_version(title), hint_artist):
                # "I Got You - Bebe Rexha": the file's own spelling, sides swapped.
                return LookupResult(artist=hint_title, title=hint_artist, source=source)
        return LookupResult()

    # 1. A glued name: a song whose artist and title both appear in it, in different words.
    #    Short names ("Happy! Sorry!!") need both services to agree on the artist.
    agreed = {key(_first(a)) for a, t in ytm if consistent((a, t), query)} & {
        key(_first(a)) for a, t in deezer if consistent((a, t), query)
    }
    for (artist, title), source in candidates:
        if not consistent((artist, title), query):
            continue
        if len(query.split()) < 4 and key(_first(artist)) not in agreed:
            continue
        found_artist = matched_artist(artist, query)
        rest = remainder(query, found_artist)
        if rest and part_in(strip_version(title), rest):
            return LookupResult(artist=found_artist, title=rest, source=source)

    # 2. Video titles show where the dash belongs: "Андрій Миколайчук - Піду втоплюся".
    qkey = key(query)
    for video in videos:
        m = re.match(r"^(.+?)\s+[-–—]\s+(.+)$", video or "")
        if not m:
            continue
        left, right = m.group(1).strip(), re.sub(r"\s*[\(\[].*$", "", m.group(2)).strip()
        if (
            key(left)
            and key(right)
            and key(left) + key(right) == qkey
            and len(left.split()) <= 4
            and len(query.split()) >= 3
        ):
            return LookupResult(artist=left, title=right, source="video")

    # 3. A bare title ("Тетяна"): both services must agree and the title must match exactly.
    #    The app accepts this only for long titles or artists already in the library.
    if ytm and deezer:
        a1, t1 = ytm[0]
        a2, t2 = deezer[0]
        q = key(query)
        if key(_first(a1)) == key(_first(a2)) and key(strip_version(t1)) == q and key(strip_version(t2)) == q:
            return LookupResult(artist=_first(a1), source="agreement")
    return LookupResult()


# ── Network ──────────────────────────────────────────────────────────────────

_ytm: Any = None


def _ytmusic() -> Any:
    global _ytm
    if _ytm is None:
        from ytmusicapi import YTMusic

        _ytm = YTMusic()
    return _ytm


def _artists(item: dict) -> str:
    return ", ".join(a.get("name", "") for a in item.get("artists") or [] if a.get("name"))


async def search_ytmusic(query: str, kind: str) -> List[Any]:
    try:
        results = await asyncio.to_thread(_ytmusic().search, query, filter=kind, limit=3)
        return list(results or [])[:3]
    except Exception as e:  # noqa: BLE001 - a failed lookup only means "not found"
        logger.warning(f"YouTube Music lookup failed: {e}")
        return []


async def search_deezer(session: aiohttp.ClientSession, query: str) -> List[Candidate]:
    try:
        async with session.get("https://api.deezer.com/search", params={"q": query, "limit": 3}) as response:
            if response.status != 200:
                return []
            data = await response.json()
            return [(d["artist"]["name"], d["title"]) for d in (data.get("data") or [])[:3]]
    except Exception as e:  # noqa: BLE001
        logger.warning(f"Deezer lookup failed: {e}")
        return []


Item = Tuple[str, bool, Optional[str], Optional[str]]  # query, is_cover, hint artist, hint title


async def lookup_name(session: aiohttp.ClientSession, item: Item) -> LookupResult:
    query, is_cover, hint_artist, hint_title = item
    if is_cover:
        return LookupResult()
    songs, deezer = await asyncio.gather(search_ytmusic(query, "songs"), search_deezer(session, query))
    ytm = [(_artists(s), s.get("title") or "") for s in songs]
    result = resolve(query, is_cover, ytm, deezer, [], hint_artist, hint_title)
    if result.source is None and not hint_artist and len(query.split()) >= 2:
        videos = [v.get("title") or "" for v in await search_ytmusic(query, "videos")]
        result = resolve(query, is_cover, ytm, deezer, videos)
    return result


async def lookup_names(items: Sequence[Item]) -> List[LookupResult]:
    """Looks up several names; at most a few requests run at once (catalogue rate limits)."""
    semaphore = asyncio.Semaphore(4)
    timeout = aiohttp.ClientTimeout(total=10)
    async with aiohttp.ClientSession(timeout=timeout, headers={"User-Agent": "Sortund/1.0"}) as session:

        async def one(item: Item) -> LookupResult:
            async with semaphore:
                return await lookup_name(session, item)

        return list(await asyncio.gather(*(one(i) for i in items)))
