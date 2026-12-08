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
from collections.abc import Sequence
from dataclasses import dataclass, field
from http import HTTPStatus

import aiohttp

from app.services.youtube import yt_music_client

logger = logging.getLogger("sortund-ai-pipeline")

Candidate = tuple[str, str]  # (artist, title)

# A multi-word part matches when at least this share of its words occur in the file name.
MIN_WORD_SHARE = 0.8
MIN_PARTIAL_MATCH_WORDS = 2
# Names shorter than this need both catalogues to agree on the artist.
SHORT_NAME_WORDS = 4
# A video title "Left - Right" may split the name only when "Left" looks like an artist name.
MAX_VIDEO_ARTIST_WORDS = 4
MIN_VIDEO_QUERY_WORDS = 3
# Single-word names are not worth a video search.
MIN_VIDEO_SEARCH_WORDS = 2
CATALOGUE_RESULTS = 3
MAX_PARALLEL_LOOKUPS = 4


@dataclass
class NameQuery:
    """A file name to look up, with the app's own split of "Left - Right" when it has one."""

    query: str
    is_cover: bool = False
    hint_artist: str | None = None
    hint_title: str | None = None


@dataclass
class CatalogueAnswers:
    ytm: Sequence[Candidate] = field(default_factory=list)
    deezer: Sequence[Candidate] = field(default_factory=list)
    videos: Sequence[str] = field(default_factory=list)


@dataclass
class LookupResult:
    artist: str | None = None
    title: str | None = None
    source: str | None = None  # "ytmusic" | "deezer" | "agreement" | "video"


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
    return len(words) >= MIN_PARTIAL_MATCH_WORDS and hits / len(words) >= MIN_WORD_SHARE


def split_artists(artist: str) -> list[str]:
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


def remainder(query: str, artist: str) -> str | None:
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
    text = re.sub(r"^(?:[-–—|:]\s*|by\s+)+", "", text, flags=re.IGNORECASE)
    text = re.sub(r"(?:\s*[-–—|:]|\s+by|\s+feat\.?|\s+ft\.?)+$", "", text, flags=re.IGNORECASE).strip()
    return text or None


def _first(artist: str) -> str:
    return (split_artists(artist) or [artist])[0]


def _confirm_hint(name: NameQuery, candidates: list[tuple[Candidate, str]]) -> LookupResult:
    """The app's own split may only be confirmed or turned around, never cut differently."""
    hint_artist, hint_title = name.hint_artist or "", name.hint_title or ""
    for (artist, title), source in candidates:
        if not consistent((artist, title), name.query):
            continue
        main = _first(artist)
        if part_in(main, hint_artist) and part_in(strip_version(title), hint_title):
            return LookupResult(source="confirmed")
        if part_in(main, hint_title) and part_in(strip_version(title), hint_artist):
            # "I Got You - Bebe Rexha": the file's own spelling, sides swapped.
            return LookupResult(artist=hint_title, title=hint_artist, source=source)
    return LookupResult()


def _split_glued(query: str, answers: CatalogueAnswers, candidates: list[tuple[Candidate, str]]) -> LookupResult | None:
    """A glued name: a song whose artist and title both appear in it, in different words.

    Short names ("Happy! Sorry!!") need both services to agree on the artist.
    """
    agreed = {key(_first(a)) for a, t in answers.ytm if consistent((a, t), query)} & {
        key(_first(a)) for a, t in answers.deezer if consistent((a, t), query)
    }
    is_short = len(query.split()) < SHORT_NAME_WORDS
    for (artist, title), source in candidates:
        if not consistent((artist, title), query) or (is_short and key(_first(artist)) not in agreed):
            continue
        found_artist = matched_artist(artist, query)
        rest = remainder(query, found_artist)
        if rest and part_in(strip_version(title), rest):
            return LookupResult(artist=found_artist, title=rest, source=source)
    return None


_VIDEO_SPLIT_RE = re.compile(r"^(.+?)\s+[-–—]\s+(.+)$")
_TRAILING_BRACKETS_RE = re.compile(r"\s*[\(\[].*$")


def _split_by_video(query: str, videos: Sequence[str]) -> LookupResult | None:
    """Video titles show where the dash belongs: "Андрій Миколайчук - Піду втоплюся"."""
    if len(query.split()) < MIN_VIDEO_QUERY_WORDS:
        return None
    qkey = key(query)
    for video in videos:
        m = _VIDEO_SPLIT_RE.match(video or "")
        if not m:
            continue
        left, right = m.group(1).strip(), _TRAILING_BRACKETS_RE.sub("", m.group(2)).strip()
        if key(left) and key(right) and key(left) + key(right) == qkey and len(left.split()) <= MAX_VIDEO_ARTIST_WORDS:
            return LookupResult(artist=left, title=right, source="video")
    return None


def _artist_for_bare_title(query: str, answers: CatalogueAnswers) -> LookupResult | None:
    """A bare title ("Тетяна"): both services must agree and the title must match exactly.

    The app accepts this only for long titles or artists already in the library.
    """
    if not answers.ytm or not answers.deezer:
        return None
    (a1, t1), (a2, t2) = answers.ytm[0], answers.deezer[0]
    q = key(query)
    if key(_first(a1)) == key(_first(a2)) and key(strip_version(t1)) == q and key(strip_version(t2)) == q:
        return LookupResult(artist=_first(a1), source="agreement")
    return None


def resolve(name: NameQuery, answers: CatalogueAnswers) -> LookupResult:
    """Decides artist and title for one file name from catalogue answers (pure, testable)."""
    if name.is_cover or not name.query.strip():
        return LookupResult()
    candidates = [(c, "ytmusic") for c in answers.ytm] + [(c, "deezer") for c in answers.deezer]
    if name.hint_artist and name.hint_title:
        return _confirm_hint(name, candidates)
    return (
        _split_glued(name.query, answers, candidates)
        or _split_by_video(name.query, answers.videos)
        or _artist_for_bare_title(name.query, answers)
        or LookupResult()
    )


# ── Network ──────────────────────────────────────────────────────────────────


def _artists(item: dict) -> str:
    return ", ".join(a.get("name", "") for a in item.get("artists") or [] if a.get("name"))


async def search_ytmusic(query: str, kind: str) -> list[dict]:
    try:
        results = await asyncio.to_thread(yt_music_client.search, query, filter=kind, limit=CATALOGUE_RESULTS)
    except Exception as e:  # noqa: BLE001 — ytmusicapi raises bare Exception subclasses; a failure means "not found"
        logger.warning("YouTube Music lookup failed: %s", e)
        return []
    return list(results or [])[:CATALOGUE_RESULTS]


async def search_deezer(session: aiohttp.ClientSession, query: str) -> list[Candidate]:
    params = {"q": query, "limit": str(CATALOGUE_RESULTS)}
    try:
        async with session.get("https://api.deezer.com/search", params=params) as response:
            if response.status != HTTPStatus.OK:
                return []
            data = await response.json()
        return [(d["artist"]["name"], d["title"]) for d in (data.get("data") or [])[:CATALOGUE_RESULTS]]
    except (aiohttp.ClientError, TimeoutError, ValueError, KeyError, TypeError, AttributeError) as e:
        logger.warning("Deezer lookup failed: %s", e)
        return []


async def lookup_name(session: aiohttp.ClientSession, name: NameQuery) -> LookupResult:
    if name.is_cover:
        return LookupResult()
    songs, deezer = await asyncio.gather(search_ytmusic(name.query, "songs"), search_deezer(session, name.query))
    answers = CatalogueAnswers(ytm=[(_artists(s), s.get("title") or "") for s in songs], deezer=deezer)
    result = resolve(name, answers)
    if result.source is None and not name.hint_artist and len(name.query.split()) >= MIN_VIDEO_SEARCH_WORDS:
        answers.videos = [v.get("title") or "" for v in await search_ytmusic(name.query, "videos")]
        result = resolve(NameQuery(name.query, name.is_cover), answers)
    return result


async def lookup_names(names: Sequence[NameQuery]) -> list[LookupResult]:
    """Looks up several names; at most a few requests run at once (catalogue rate limits)."""
    semaphore = asyncio.Semaphore(MAX_PARALLEL_LOOKUPS)
    timeout = aiohttp.ClientTimeout(total=10)
    async with aiohttp.ClientSession(timeout=timeout, headers={"User-Agent": "Sortund/1.0"}) as session:

        async def one(name: NameQuery) -> LookupResult:
            async with semaphore:
                return await lookup_name(session, name)

        return list(await asyncio.gather(*(one(n) for n in names)))
