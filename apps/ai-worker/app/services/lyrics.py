"""Lyrics and their language.

1. LRCLIB (crowd-sourced lyrics database, often time-synced) is searched by artist and title.
2. The language of the text is detected with ``langdetect``.
"""

from __future__ import annotations

import asyncio
import logging
import re
from collections.abc import Sequence
from dataclasses import dataclass
from http import HTTPStatus

import aiohttp
from langdetect import DetectorFactory, LangDetectException, detect_langs

from app.core.settings import settings
from app.core.utils import is_known_artist, plain_title

logger = logging.getLogger("sortund-ai-pipeline")

# LRCLIB search response: a JSON array of track records.
LrclibResults = list[dict]

# Shorter texts give unreliable language detection.
MIN_TEXT_FOR_LANGUAGE = 20
_LRC_TIMESTAMP_RE = re.compile(r"\[\d+:\d+(?:\.\d+)?\]")
# LRCLIB answers 429 with Retry-After (1 s) once one address sends ~20 quick requests, as a batch
# analysis does; without a retry those tracks silently lose their lyrics.
LRCLIB_ATTEMPTS = 4
MAX_RETRY_WAIT_S = 5.0

# Deterministic langdetect results.
DetectorFactory.seed = 0


@dataclass
class LyricsResult:
    text: str | None
    source: str | None  # "lrclib" | None
    language: str | None  # ISO 639-1 code
    language_confidence: float
    # LRC text with "[mm:ss.xx]" line timestamps (LRCLIB only) for lyrics that follow playback.
    synced: str | None = None


@dataclass
class LrclibLyrics:
    text: str  # "" marks an instrumental track
    synced: str | None = None


def _strip_lrc(text: str) -> str:
    return "\n".join(line.strip() for line in _LRC_TIMESTAMP_RE.sub("", text).splitlines() if line.strip())


def distinct_lines(text: str) -> str:
    """The lyrics without repeated lines, so a chorus does not fill a text model's token budget."""
    seen: set[str] = set()
    lines = []
    for line in text.splitlines():
        key = line.strip().casefold()
        if key and key not in seen:
            seen.add(key)
            lines.append(line.strip())
    return "\n".join(lines)


def _norm(value: str) -> str:
    """Case- and punctuation-insensitive form used to compare artist names."""
    return re.sub(r"[\W_]+", "", (value or "").casefold())


_ARTIST_SEPARATORS = re.compile(r",|&|;|/|\s+(?:feat\.?|ft\.?|x|with)\s+", re.IGNORECASE)


def _same_artist(wanted: str, found: str) -> bool:
    """Same artist, or one of the credited artists ("Ado, Vaundy", "A feat. B")."""
    target = _norm(wanted)
    if not target:
        return False
    if _norm(found) == target:
        return True
    return any(_norm(part) == target for part in _ARTIST_SEPARATORS.split(found or ""))


def _item_lyrics(item: dict) -> LrclibLyrics | None:
    if item.get("instrumental"):
        return LrclibLyrics("")
    synced = (item.get("syncedLyrics") or "").strip() or None
    if synced and not _LRC_TIMESTAMP_RE.search(synced):
        synced = None
    text = item.get("plainLyrics") or (synced and _strip_lrc(synced))
    if text:
        return LrclibLyrics(text.strip(), synced)
    return None


def _script_class(text: str) -> str:
    """Coarse Unicode script tag (latin / cyrillic / other) so cross-script titles stay allowed."""
    latin = sum("a" <= ch <= "z" for ch in text.casefold())
    cyrillic = sum("\u0400" <= ch <= "\u04ff" for ch in text)
    if latin >= cyrillic and latin > 0:
        return "latin"
    if cyrillic > 0:
        return "cyrillic"
    return "other"


def _same_title(wanted: str, found: str) -> bool:
    """Matches titles in the same script by substring or word overlap; allows cross-script aliases."""
    w_norm, f_norm = _norm(wanted), _norm(found)
    if not w_norm or not f_norm:
        return False
    if w_norm in f_norm or f_norm in w_norm:
        return True
    if _script_class(wanted) != _script_class(found):
        return True
    w_words = {w for w in re.findall(r"[^\W_]+", wanted.casefold()) if len(w) > 1}
    f_words = {w for w in re.findall(r"[^\W_]+", found.casefold()) if len(w) > 1}
    return bool(w_words & f_words)


def pick_lrclib(
    results: LrclibResults | None,
    artist: str,
    *,
    require_artist: bool,
    title: str = "",
) -> LrclibLyrics | None:
    """First LRCLIB result with lyrics (plain text plus the time-synced version when it exists).

    LRCLIB marks some sung recordings instrumental (Michael Bublé "Feeling Good", Ado "Chocolat
    Cadabra"), often next to a correct entry: an instrumental flag counts only when no result has text.
    """
    instrumental = None
    for item in results or []:
        if require_artist and not _same_artist(artist, item.get("artistName") or ""):
            continue
        if require_artist and title and not _same_title(title, item.get("trackName") or ""):
            continue
        found = _item_lyrics(item)
        if found is not None and found.text:
            return found
        instrumental = instrumental or found
    return instrumental


def search_names(artist: str, title: str, alternatives: Sequence[tuple[str, str]] = ()) -> list[tuple[str, str]]:
    """Artist and title pairs to look lyrics up by, most exact first.

    Catalogue names carry version notes ("Seek & Destroy (Remastered)") and every credited artist
    ("туди-сюди і смерть & BaWN") that LRCLIB does not; the app's own name is often in the original
    script ("Тарас Чубай" where Shazam says "Taras Chubai").
    """
    names: list[tuple[str, str]] = []
    for name_artist, name_title in [(artist, title), *alternatives]:
        if not is_known_artist(name_artist) or not name_title:
            continue
        main_artist = _ARTIST_SEPARATORS.split(name_artist)[0].strip() or name_artist
        for pair in ((name_artist, name_title), (main_artist, plain_title(name_title))):
            if pair not in names:
                names.append(pair)
    return names


def _retry_wait(retry_after: str | None) -> float:
    try:
        return min(max(float(retry_after or 1), 0.0), MAX_RETRY_WAIT_S)
    except ValueError:
        return 1.0


async def _lrclib_search(session: aiohttp.ClientSession, params: dict[str, str]) -> LrclibResults | None:
    for _ in range(LRCLIB_ATTEMPTS):
        async with session.get(f"{settings.LRCLIB_URL}/search", params=params) as response:
            if response.status == HTTPStatus.OK:
                data = await response.json()
                return data if isinstance(data, list) else None
            if response.status != HTTPStatus.TOO_MANY_REQUESTS:
                return None
            wait = _retry_wait(response.headers.get("Retry-After"))
        await asyncio.sleep(wait)
    logger.warning("LRCLIB kept answering 429 Too Many Requests")
    return None


async def fetch_lyrics_lrclib(
    artist: str, title: str, alternatives: Sequence[tuple[str, str]] = ()
) -> LrclibLyrics | None:
    """Published lyrics from LRCLIB, tried under each of `search_names` until one has text.

    The field search needs the title exactly as stored, which fails for songs listed under their
    original-script title (e.g. Ado "Charles" is stored as "シャルル"). The free-text search finds
    those, so it is tried next, keeping only results by the same artist.
    """
    instrumental = None
    try:
        timeout = aiohttp.ClientTimeout(total=8)
        headers = {"User-Agent": "Sortund/1.0 (music tagging)"}
        async with aiohttp.ClientSession(timeout=timeout, headers=headers) as session:
            for name_artist, name_title in search_names(artist, title, alternatives):
                results = await _lrclib_search(session, {"artist_name": name_artist, "track_name": name_title})
                found = pick_lrclib(results, name_artist, require_artist=False)
                if found is None or not found.text:
                    results = await _lrclib_search(session, {"q": f"{name_artist} {name_title}"})
                    found = pick_lrclib(results, name_artist, require_artist=True, title=name_title) or found
                if found is not None and found.text:
                    return found
                instrumental = instrumental or found
    except (aiohttp.ClientError, TimeoutError, ValueError) as e:
        logger.warning("LRCLIB lookup failed: %s", e)
        return None
    return instrumental


_LETTER_RE = re.compile(r"[^\W\d_]")
_LATIN_WORD_RE = re.compile(r"[A-Za-z]+")
_KANA_RE = re.compile(r"[\u3040-\u30ff]")
# Kana are only written in Japanese, yet langdetect reads a Japanese text by its English lines ("CAT'S EYE").
MIN_KANA_SHARE = 0.05
# A Latin "i" typed in Ukrainian words ("нiколи"), which langdetect then reads as Russian.
_LATIN_I_IN_CYRILLIC_RE = re.compile(r"(?<=[\u0400-\u04ff])i|i(?=[\u0400-\u04ff])", re.IGNORECASE)
# Romaji (Japanese in Latin letters, common on LRCLIB) has no langdetect profile and comes out as Swahili.
# In romaji nearly every word is a run of Japanese syllables; in English lyrics at most 65% of the words.
_ROMAJI_WORD_RE = re.compile(r"(?:(?:([kstp])(?=\1)|t(?=ch))?(?:[kgnhbpmr]y|sh|ch|ts|[kgsztdnhbpmyrwfj])?[aiueo]|n)+")
MIN_ROMAJI_WORDS = 20
MIN_ROMAJI_SHARE = 0.85


def _romaji_share(text: str) -> float:
    """Share of the words that read as Japanese syllables, in a text written mostly in Latin letters."""
    words = _LATIN_WORD_RE.findall(text.casefold())
    if len(words) < MIN_ROMAJI_WORDS or 2 * sum(map(len, words)) < len(_LETTER_RE.findall(text)):
        return 0.0
    return sum(1 for word in words if _ROMAJI_WORD_RE.fullmatch(word)) / len(words)


def _detectable_text(text: str) -> str:
    """The text as langdetect reads it right: Japanese without its English words, Ukrainian with Cyrillic і."""
    kana = len(_KANA_RE.findall(text))
    if kana and kana >= MIN_KANA_SHARE * len(_LETTER_RE.findall(text)):
        return _LATIN_WORD_RE.sub(" ", text)
    return _LATIN_I_IN_CYRILLIC_RE.sub(lambda m: "і" if m.group() == "i" else "І", text)


# Cyrillic letters that Russian does not write.
_UKRAINIAN_LETTER_RE = re.compile(r"[іїєґ]", re.IGNORECASE)


def language_of_name(artist: str, title: str) -> str | None:
    """The language of a song without published lyrics, told by the letters of its name: kana for Japanese,
    Ukrainian letters for Ukrainian. On the benchmark this named 14 of 31 such songs, all of them right."""
    name = f"{artist} {title}"
    if _KANA_RE.search(name):
        return "ja"
    if _UKRAINIAN_LETTER_RE.search(name):
        return "uk"
    return None


def detect_text_language(text: str) -> tuple[str | None, float]:
    if not text or len(text) < MIN_TEXT_FOR_LANGUAGE:
        return None, 0.0
    if (romaji := _romaji_share(text)) >= MIN_ROMAJI_SHARE:
        return "ja", round(romaji, 3)
    try:
        best = detect_langs(_detectable_text(text))[0]
    except LangDetectException:
        return None, 0.0
    return best.lang, round(float(best.prob), 3)


async def get_lyrics(artist: str, title: str, alternatives: Sequence[tuple[str, str]] = ()) -> LyricsResult:
    """LRCLIB's lyrics of the track and their language; nothing for an instrumental or unknown one."""
    found = await fetch_lyrics_lrclib(artist, title, alternatives)
    if found is None or not found.text:
        return LyricsResult(None, None, None, 0.0)
    language, confidence = detect_text_language(found.text)
    return LyricsResult(found.text, "lrclib", language, confidence, found.synced)
