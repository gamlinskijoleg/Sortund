"""Lyrics and vocal-language detection.

1. LRCLIB (open lyrics database) is queried by artist / title — exact published lyrics.
2. If nothing is found, the vocal part of the fragment is transcribed with Whisper (faster-whisper),
   which also reports the spoken language.
3. The language of the text is detected with ``langdetect``; Whisper's own guess is the fallback.
"""

from __future__ import annotations

import asyncio
import logging
import re
from dataclasses import dataclass
from http import HTTPStatus
from typing import TYPE_CHECKING

import aiohttp
import numpy as np
from langdetect import DetectorFactory, LangDetectException, detect_langs

from app.core.settings import settings
from app.core.utils import is_known_artist

if TYPE_CHECKING:
    from faster_whisper import WhisperModel

logger = logging.getLogger("sortund-ai-pipeline")

# LRCLIB search response: a JSON array of track records.
LrclibResults = list[dict]

MIN_WHISPER_LANGUAGE_CONFIDENCE = 0.7
# Shorter texts give unreliable language detection.
MIN_TEXT_FOR_LANGUAGE = 20
# Whisper segment filters — it hallucinates on instrumental parts.
MAX_NO_SPEECH_PROB = 0.6
MIN_AVG_LOGPROB = -1.0
MAX_COMPRESSION_RATIO = 2.4
_LRC_TIMESTAMP_RE = re.compile(r"\[\d+:\d+(?:\.\d+)?\]")

# Deterministic langdetect results.
DetectorFactory.seed = 0


@dataclass
class _WhisperState:
    model: WhisperModel | None = None
    failed: bool = False


_whisper = _WhisperState()


@dataclass
class LyricsResult:
    text: str | None
    source: str | None  # "lrclib" | "whisper" | None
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
    """First usable LRCLIB result: plain text plus the time-synced version when it exists."""
    for item in results or []:
        if require_artist and not _same_artist(artist, item.get("artistName") or ""):
            continue
        if require_artist and title and not _same_title(title, item.get("trackName") or ""):
            continue
        found = _item_lyrics(item)
        if found is not None:
            return found
    return None


async def _lrclib_search(session: aiohttp.ClientSession, params: dict[str, str]) -> LrclibResults | None:
    async with session.get(f"{settings.LRCLIB_URL}/search", params=params) as response:
        if response.status != HTTPStatus.OK:
            return None
        data = await response.json()
    return data if isinstance(data, list) else None


async def fetch_lyrics_lrclib(artist: str, title: str) -> LrclibLyrics | None:
    """Published lyrics from LRCLIB.

    The field search needs the title exactly as stored, which fails for songs listed under their
    original-script title (e.g. Ado "Charles" is stored as "シャルル"). The free-text search finds
    those, so it is tried next, keeping only results by the same artist.
    """
    if not title or not is_known_artist(artist):
        return None
    try:
        timeout = aiohttp.ClientTimeout(total=8)
        headers = {"User-Agent": "Sortund/1.0 (music tagging)"}
        async with aiohttp.ClientSession(timeout=timeout, headers=headers) as session:
            results = await _lrclib_search(session, {"artist_name": artist, "track_name": title})
            found = pick_lrclib(results, artist, require_artist=False)
            if found is None:
                results = await _lrclib_search(session, {"q": f"{artist} {title}"})
                found = pick_lrclib(results, artist, require_artist=True, title=title)
    except (aiohttp.ClientError, TimeoutError, ValueError) as e:
        logger.warning("LRCLIB lookup failed: %s", e)
        return None
    return found


def detect_text_language(text: str) -> tuple[str | None, float]:
    if not text or len(text) < MIN_TEXT_FOR_LANGUAGE:
        return None, 0.0
    try:
        best = detect_langs(text)[0]
    except LangDetectException:
        return None, 0.0
    return best.lang, round(float(best.prob), 3)


def _get_whisper() -> WhisperModel | None:
    if _whisper.model is None and not _whisper.failed and settings.ENABLE_WHISPER:
        try:
            # faster-whisper pulls in CTranslate2; loaded on first use, not at worker start-up.
            from faster_whisper import WhisperModel  # noqa: PLC0415

            _whisper.model = WhisperModel(settings.WHISPER_MODEL, device="cpu", compute_type="int8")
            logger.info("Whisper model %r loaded.", settings.WHISPER_MODEL)
        except Exception:
            _whisper.failed = True
            logger.exception("Whisper unavailable")
    return _whisper.model


def transcribe_vocals(y: np.ndarray) -> tuple[str | None, str | None, float]:
    """Transcribes the fragment with Whisper. Returns (text, language, language_probability)."""
    model = _get_whisper()
    if model is None or y.size == 0:
        return None, None, 0.0
    try:
        segments, info = model.transcribe(
            y.astype(np.float32),
            beam_size=1,
            condition_on_previous_text=False,
            no_speech_threshold=MAX_NO_SPEECH_PROB,
        )
        lines = [
            s.text.strip()
            for s in segments
            # Drop low-confidence / repetitive segments.
            if s.no_speech_prob < MAX_NO_SPEECH_PROB
            and s.avg_logprob > MIN_AVG_LOGPROB
            and s.compression_ratio < MAX_COMPRESSION_RATIO
            and s.text.strip()
        ]
    except Exception:
        logger.exception("Whisper transcription failed")
        return None, None, 0.0
    return "\n".join(lines) or None, info.language, round(float(info.language_probability), 3)


async def get_lyrics(artist: str, title: str, y: np.ndarray, *, has_vocals: bool) -> LyricsResult:
    if not has_vocals:
        return LyricsResult(None, None, None, 0.0)

    found = await fetch_lyrics_lrclib(artist, title)
    if found is not None and not found.text:
        return LyricsResult(None, None, None, 0.0)
    text = found.text if found else None
    synced = found.synced if found else None
    if text:
        language, confidence = detect_text_language(text)
        if language:
            return LyricsResult(text, "lrclib", language, confidence, synced)

    transcript, whisper_lang, whisper_conf = await asyncio.to_thread(transcribe_vocals, y)
    # Whisper's audio-based language identification is far more reliable than text detection on a
    # short, noisy transcript, so it is used as is — but only when it is reasonably confident.
    if whisper_conf < MIN_WHISPER_LANGUAGE_CONFIDENCE:
        whisper_lang, whisper_conf = None, 0.0
    if text:
        # Lyrics found, but text language detection failed — rely on Whisper's language only.
        return LyricsResult(text, "lrclib", whisper_lang, whisper_conf, synced)
    return LyricsResult(transcript, "whisper" if transcript else None, whisper_lang, whisper_conf)
