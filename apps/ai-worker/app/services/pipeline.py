"""Orchestrates recognition, metadata lookup and multi-model classification of one audio fragment."""

import asyncio
import logging
import time
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from app.core.genres import genre_of_catalogue, is_soundtrack_category
from app.core.settings import settings
from app.core.taxonomy import THEME_HYPOTHESES
from app.core.utils import (
    UNKNOWN_ARTIST,
    extract_year_from_filename,
    is_cover_track,
    is_known_artist,
    original_script,
)
from app.ml import audio_tags
from app.ml.features import compute_dsp, embedding_from_features, load_audio
from app.ml.genre_model import registry
from app.ml.models import zero_shot
from app.ml.tagging import Detections, build_tags, ranked
from app.schemas.analysis import AnalyzeResult, FingerprintResult, LabelScore, Recognition
from app.services.deezer import fetch_release, fetch_year_by_isrc
from app.services.fingerprint import fingerprint_for
from app.services.itunes import fetch_earliest_year
from app.services.lyrics import distinct_lines, get_lyrics, language_of_name
from app.services.shazam import recognize_via_shazam_local
from app.services.youtube import fetch_and_validate_youtube_metadata

logger = logging.getLogger("sortund-ai-pipeline")

GENRE_MIN_CONFIDENCE = 0.2
# Moods are independent yes / no heads: one counts when the head says yes.
MOOD_MIN_CONFIDENCE = 0.5
# On hand-labelled library lyrics a third theme was right less often than wrong.
MAX_THEMES = 2
# A language told by the letters of the name is a guess, weaker than any detection on lyrics.
NAME_LANGUAGE_CONFIDENCE = 0.5


class GenreModelMissingError(Exception):
    """The requested genre model version is not present on this worker."""

    def __init__(self, version: str) -> None:
        super().__init__(version)
        self.version = version


@dataclass
class AnalysisOptions:
    model_version: str | None = None
    # Recognition from an earlier /v1/fingerprint call, so Shazam is not asked twice.
    recognition: Recognition | None = None
    skip_recognition: bool = False
    # Leaves `themes` None when there are lyrics: the caller asks for them separately.
    skip_themes: bool = False
    fingerprint: str | None = None
    # The app's cleaned (artist, title) for tracks Shazam does not know.
    name_hint: tuple[str, str] | None = None


@dataclass
class BaseMetadata:
    artist: str
    title: str
    album: str | None
    artwork: str | None
    isrc: str | None
    source: str
    genre: str | None = None
    """Apple Music's genre of a recognised track, mapped to the app's genres."""
    year: int | None = None
    """Apple Music's release year of a recognised track."""


@dataclass
class CatalogueDetails:
    genre: str | None
    year: int | None
    year_source: str | None


async def recognize(temp_file_path: str, original_filename: str) -> Recognition | None:
    if is_cover_track(original_filename):
        # Covers are recognised as the original recording, which would give wrong metadata.
        return None
    return await recognize_via_shazam_local(temp_file_path)


async def get_base_metadata(
    recognition: Recognition | None,
    original_filename: str,
    name_hint: tuple[str, str] | None = None,
) -> BaseMetadata:
    """Artist / title from the acoustic fingerprint; otherwise the app's cleaned name.

    The app cleans file names itself (apps/frontend/src/library/title-parser.ts) and sends the
    result as `name_hint`; without one the file name is the title and YouTube Music may name the artist.
    """
    if recognition:
        # Shazam spells Ukrainian names in Latin ("Skryabin"); the app's own name keeps the original.
        hint_artist, hint_title = name_hint or ("", "")
        artist = original_script(recognition.artist, hint_artist)
        title = original_script(recognition.title, hint_title)
        yt = await fetch_and_validate_youtube_metadata(artist, title, original_filename, may_replace=False)
        source = "Shazam (acoustic fingerprint)" + (" + YouTube Music" if yt.album else "")
        return BaseMetadata(
            artist,
            title,
            yt.album,
            recognition.artwork,
            recognition.isrc,
            source,
            genre_of_catalogue(recognition.genre),
            recognition.year,
        )

    hint_artist, hint_title = name_hint or ("", "")
    yt = await fetch_and_validate_youtube_metadata(
        hint_artist or UNKNOWN_ARTIST,
        hint_title or Path(original_filename).stem,
        original_filename,
        may_replace=True,
    )
    source = "File name + YouTube Music" if yt.replaced else "File name"
    return BaseMetadata(yt.artist, yt.title, yt.album, None, None, source)


async def catalogue_details(meta: BaseMetadata, filename: str) -> CatalogueDetails:
    """Genre and year of first release from the catalogues; the file name's year as the last resort.

    Apple Music dates the album a recording is on now (often a reissue), Deezer by ISRC the recording's
    own release, and the iTunes search finds the song's earliest release among its other albums. The
    earliest of them was the labelled year of 91% of the benchmark's test half, Apple and Deezer alone of 80%.
    A track Shazam does not know gets Deezer's best match by name.
    """
    genre, year, source = meta.genre, meta.year, "Shazam (Apple Music)" if meta.year else None
    if meta.isrc:
        deezer_year = await fetch_year_by_isrc(meta.isrc)
        if deezer_year and (year is None or deezer_year < year):
            year, source = deezer_year, "Deezer (ISRC)"

    if is_known_artist(meta.artist):
        if genre is None or year is None:
            release = await fetch_release(meta.artist, meta.title)
            if release:
                genre = genre or genre_of_catalogue(release.genre)
                if year is None and release.year:
                    year, source = release.year, "Deezer"
        earliest = await fetch_earliest_year(meta.artist, meta.title)
        if earliest and (year is None or earliest < year):
            year, source = earliest, "iTunes"

    if year is None and (year := extract_year_from_filename(filename)):
        source = "File name"
    return CatalogueDetails(genre, year, source)


def classify_genre(embedding: np.ndarray, catalogue: str | None, model_version: str) -> tuple[LabelScore | None, dict]:
    """The own model's genre scores, combined with the catalogue's genre when there is one.

    On a labelled library the catalogue agrees with listeners far more often than any audio model can:
    its genre gets CATALOGUE_GENRE_WEIGHT, so it wins unless it is not a genre the model knows.
    """
    scores = registry.get(model_version).predict(embedding)
    if catalogue:
        weight = settings.CATALOGUE_GENRE_WEIGHT
        scores = {g: (1 - weight) * p for g, p in scores.items()}
        scores[catalogue] = scores.get(catalogue, 0.0) + weight
    best = max(scores, key=scores.__getitem__)
    rounded = {k: round(v, 4) for k, v in sorted(scores.items(), key=lambda kv: kv[1], reverse=True)}
    if scores[best] < GENRE_MIN_CONFIDENCE:
        return None, rounded
    return LabelScore(label=best, confidence=round(scores[best], 3)), rounded


async def fingerprint_track(temp_file_path: str, original_filename: str) -> FingerprintResult:
    y_task = asyncio.to_thread(load_audio, temp_file_path, 20.0)
    recognition, y = await asyncio.gather(recognize(temp_file_path, original_filename), y_task)
    return FingerprintResult(fingerprint=fingerprint_for(recognition, y), recognition=recognition)


async def find_themes(lyrics: str) -> list[LabelScore]:
    """What the song is about. The model reads the lyrics once per theme, the slowest step of an analysis."""
    scores = await asyncio.to_thread(zero_shot, distinct_lines(lyrics), THEME_HYPOTHESES, "This song is about {}.")
    return ranked(scores, threshold=settings.THEME_THRESHOLD, limit=MAX_THEMES)


async def execute_analysis_pipeline(
    temp_file_path: str, original_filename: str, options: AnalysisOptions | None = None
) -> AnalyzeResult:
    started = time.perf_counter()
    options = options or AnalysisOptions()
    model_version = options.model_version or settings.DEFAULT_GENRE_MODEL_VERSION
    if not registry.has(model_version):
        raise GenreModelMissingError(model_version)

    y = await asyncio.to_thread(load_audio, temp_file_path)
    audio_task = asyncio.create_task(asyncio.to_thread(audio_tags.analyse, y))
    dsp_task = asyncio.create_task(asyncio.to_thread(compute_dsp, y))

    recognition = options.recognition
    if recognition is None and not options.skip_recognition:
        recognition = await recognize(temp_file_path, original_filename)

    meta = await get_base_metadata(recognition, original_filename, options.name_hint)
    details_task = asyncio.create_task(catalogue_details(meta, original_filename))

    audio = await audio_task
    # The app's own name for the file, in case the catalogue's spelling is not LRCLIB's.
    alternatives = [options.name_hint] if options.name_hint else []
    lyrics = await get_lyrics(meta.artist, meta.title, alternatives=alternatives)
    # Published lyrics prove a voice the voice head missed: growls, whispers, a fragment that falls on a
    # solo. On the benchmark these were 18 of 428 sung tracks, all left without lyrics and language.
    has_vocals = audio.has_vocals or bool(lyrics.text)
    vocal, vocal_confidence = (
        (audio.sung_vocal, audio.sung_vocal_confidence) if has_vocals else (audio.vocal, audio.vocal_confidence)
    )

    themes: list[LabelScore] | None = []
    if lyrics.text:
        themes = None if options.skip_themes else await find_themes(lyrics.text)
    moods = ranked(audio.moods, threshold=MOOD_MIN_CONFIDENCE, limit=3)

    if not has_vocals:
        language, language_conf = "instrumental", audio.vocal_confidence
    elif lyrics.language:
        language, language_conf = lyrics.language, lyrics.language_confidence
    else:
        language = language_of_name(meta.artist, meta.title)
        language_conf = NAME_LANGUAGE_CONFIDENCE if language else None

    details = await details_task
    genre, genre_scores = classify_genre(audio.embedding, details.genre, model_version)
    # The model does not know film and game music. Songs from films sound like pop or rock, but an
    # instrumental that Apple files there is the score.
    if not has_vocals and recognition and is_soundtrack_category(recognition.genre):
        genre = LabelScore(label="soundtrack", confidence=settings.CATALOGUE_GENRE_WEIGHT)
    dsp = await dsp_task
    mean, scale = registry.embedding_stats()
    embedding = embedding_from_features(audio.embedding, mean, scale)
    styles = [LabelScore(label=name, confidence=round(conf, 3)) for name, conf in audio.styles]
    instruments = [LabelScore(label=name, confidence=round(conf, 3)) for name, conf in audio.instruments]

    language_tag = LabelScore(label=language, confidence=language_conf) if language and language_conf else None
    tags = build_tags(
        Detections(
            genre=genre,
            styles=styles,
            moods=moods,
            instruments=instruments,
            vocal=LabelScore(label=vocal, confidence=vocal_confidence),
            language=language_tag,
            themes=themes or [],
        )
    )

    result = AnalyzeResult(
        fingerprint=options.fingerprint or fingerprint_for(recognition, y),
        model_version=model_version,
        title=meta.title,
        artist=meta.artist,
        album=meta.album,
        artwork=meta.artwork,
        year=details.year,
        date=str(details.year) if details.year else None,
        metadata_source=meta.source,
        year_source=details.year_source,
        genre=genre.label if genre else None,
        genre_confidence=genre.confidence if genre else None,
        genre_scores=genre_scores,
        mood=moods[0].label if moods else None,
        mood_confidence=moods[0].confidence if moods else None,
        moods=moods,
        instruments=instruments,
        vocal=vocal,
        vocal_confidence=vocal_confidence,
        language=language,
        language_confidence=language_conf,
        lyrics=lyrics.text,
        lyrics_source=lyrics.source,
        synced_lyrics=lyrics.synced,
        themes=themes,
        bpm=dsp.bpm,
        key=dsp.key,
        key_confidence=dsp.key_confidence if dsp.key else None,
        tags=tags,
        embedding=[round(float(v), 5) for v in embedding],
        features=[round(float(v), 6) for v in audio.embedding],
        processing_ms=int((time.perf_counter() - started) * 1000),
    )
    logger.info(
        "Analysis complete: %s - %s | genre=%s (catalogue %s) mood=%s vocal=%s lang=%s in %d ms",
        result.artist,
        result.title,
        result.genre,
        details.genre,
        result.mood,
        result.vocal,
        result.language,
        result.processing_ms,
    )
    return result
