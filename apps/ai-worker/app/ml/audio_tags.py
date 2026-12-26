"""Everything the analysis takes from the audio, from one Discogs-EffNet pass over the fragment.

Discogs-EffNet gives 400 Discogs styles and an embedding; small heads trained by MTG on that embedding
give vocals, voice gender, moods and instruments. The own genre model (``genre_model``) also runs on
the embedding.
"""

from __future__ import annotations

import logging
import threading
import urllib.request
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from app.core.genres import GENRES, genre_of_style
from app.core.settings import settings
from app.ml import gender_model
from app.ml.effnet import METADATA_FILE, Effnet, EffnetOutput, Head
from app.ml.gender_model import GenderModel

# MTG Jamendo instrument classes -> the instrument names the app already translates.
_INSTRUMENTS = {
    "accordion": "accordion",
    "acousticguitar": "acoustic guitar",
    "bass": "bass guitar",
    "brass": "brass",
    "cello": "cello",
    "clarinet": "clarinet",
    "doublebass": "double bass",
    "drummachine": "drum machine",
    "drums": "drum kit",
    "electricguitar": "electric guitar",
    "electricpiano": "electric piano",
    "flute": "flute",
    "guitar": "guitar",
    "harmonica": "harmonica",
    "harp": "harp",
    "orchestra": "orchestra",
    "organ": "organ",
    "piano": "piano",
    "sampler": "sampler",
    "saxophone": "saxophone",
    "strings": "string section",
    "synthesizer": "synthesizer",
    "trombone": "trombone",
    "trumpet": "trumpet",
    "violin": "violin",
}
# A generic class is dropped when a more specific one is present.
_INSTRUMENT_PARENTS = {"guitar": ("electric guitar", "acoustic guitar", "bass guitar")}

# Binary MTG mood heads: (head, positive class) -> the app's mood.
_MOOD_HEADS = {
    "happy": ("mood_happy", "happy"),
    "sad": ("mood_sad", "sad"),
    "aggressive": ("mood_aggressive", "aggressive"),
    "calm": ("mood_relaxed", "relaxed"),
    "energetic": ("mood_party", "party"),
}

VOICE_THRESHOLD = 0.5
# Discogs "Hip Hop" share above which a vocal track is labelled rap rather than by voice gender.
RAP_THRESHOLD = 0.5
# Below this certainty of the voice gender the label is just "vocal". On the benchmark's dev half 0.6
# named a gender on 88 % of sung tracks and was right on 91 % of those; 0.7 named it on 77 %.
GENDER_THRESHOLD = 0.6

logger = logging.getLogger("sortund-ai-pipeline")
EFFNET_NAME = METADATA_FILE.removesuffix(".json")

HEAD_FILES = {
    "voice": "voice_instrumental-discogs-effnet-1",
    "gender": "gender-discogs-effnet-1",
    "instrument": "mtg_jamendo_instrument-discogs-effnet-1",
    **{name: f"{head}-discogs-effnet-1" for name, (head, _) in _MOOD_HEADS.items()},
}


@dataclass
class AudioTags:
    embedding: np.ndarray
    genre_scores: dict[str, float]
    """Discogs styles summed per app genre (no training), normalised to sum to 1."""
    styles: list[tuple[str, float]]
    vocal: str
    """"male", "female", "vocal" (gender unsure), "rap" or "instrumental"."""
    vocal_confidence: float
    has_vocals: bool
    sung_vocal: str
    """What ``vocal`` would be if the track has a voice, for when published lyrics prove it does."""
    sung_vocal_confidence: float
    moods: dict[str, float]
    instruments: list[tuple[str, float]]


class _Models:
    lock = threading.Lock()
    effnet: Effnet | None = None
    heads: dict[str, Head] = {}  # noqa: RUF012 - filled once under the lock
    gender: GenderModel | None = None


ESSENTIA_MODELS_URL = "https://essentia.upf.edu/models"


def model_files() -> dict[str, str]:
    """Every file the audio tags need -> its path under ESSENTIA_MODELS_URL."""
    files = {
        f"{EFFNET_NAME}.{ext}": f"feature-extractors/discogs-effnet/{EFFNET_NAME}.{ext}" for ext in ("onnx", "json")
    }
    for name in HEAD_FILES.values():
        head = name.removesuffix("-discogs-effnet-1")
        files.update({f"{name}.{ext}": f"classification-heads/{head}/{name}.{ext}" for ext in ("onnx", "json")})
    return files


def model_directory(bundled: Path, cache: Path) -> Path:
    """``bundled`` when it holds every model file, else ``cache`` with the missing files downloaded."""
    if all((bundled / name).exists() for name in model_files()):
        return bundled
    cache.mkdir(parents=True, exist_ok=True)
    for name, path in model_files().items():
        if not (cache / name).exists():
            logger.info("Downloading %s from the Essentia model site", name)
            urllib.request.urlretrieve(f"{ESSENTIA_MODELS_URL}/{path}", cache / name)  # noqa: S310 - fixed https URL
    return cache


def load(bundled: Path, cache: Path) -> None:
    """Loads Discogs-EffNet and the heads (idempotent)."""
    with _Models.lock:
        if _Models.effnet is None:
            model_dir = model_directory(bundled, cache)
            _Models.heads = {name: Head(model_dir, file) for name, file in HEAD_FILES.items()}
            _Models.gender = gender_model.load()
            _Models.effnet = Effnet(model_dir)


def loaded() -> bool:
    return _Models.effnet is not None


def _genre_scores(output: EffnetOutput, styles: list[str]) -> dict[str, float]:
    scores = dict.fromkeys(GENRES, 0.0)
    for style, activation in zip(styles, output.styles, strict=True):
        genre = genre_of_style(style)
        if genre:
            scores[genre] += float(activation)
    total = sum(scores.values()) or 1.0
    return {genre: score / total for genre, score in scores.items()}


def voice_per_patch(output: EffnetOutput) -> np.ndarray:
    head = _Models.heads["voice"]
    return head.patch_probs(output)[:, head.classes.index("voice")]


def _voice_weights(voice: np.ndarray) -> np.ndarray:
    """Patch weights for the voice's traits: patches without a voice carry no gender."""
    weights = voice if voice.sum() > 0 else np.ones_like(voice)
    return weights / weights.sum()


def voiced_embedding(output: EffnetOutput, voice: np.ndarray) -> np.ndarray:
    """The embedding of the patches that hold a voice: the own gender model's input."""
    return _voice_weights(voice) @ output.patch_embeddings


def run_effnet(y: np.ndarray) -> EffnetOutput:
    if _Models.effnet is None:
        msg = "Discogs-EffNet is not loaded."
        raise RuntimeError(msg)
    return _Models.effnet.run(y)


def mtg_female_probability(output: EffnetOutput, voice: np.ndarray) -> float:
    """MTG's gender head over the voiced patches."""
    head = _Models.heads["gender"]
    return float(_voice_weights(voice) @ head.patch_probs(output)[:, head.classes.index("female")])


def _female_probability(output: EffnetOutput, voice: np.ndarray) -> float:
    """MTG's gender head and the own gender model, averaged; both over the voiced patches."""
    mtg = mtg_female_probability(output, voice)
    if _Models.gender is None:
        return mtg
    return (mtg + _Models.gender.female_probability(voiced_embedding(output, voice))) / 2


def _sung_vocal(output: EffnetOutput, voice: np.ndarray, genre_scores: dict[str, float]) -> tuple[str, float]:
    """Rap, the voice gender, or just "vocal" when the gender is unsure; with its certainty."""
    if genre_scores["hiphop"] >= RAP_THRESHOLD:
        return "rap", genre_scores["hiphop"]
    female = _female_probability(output, voice)
    label, confidence = ("female", female) if female >= 1 - female else ("male", 1 - female)
    if confidence < GENDER_THRESHOLD:
        return "vocal", float(voice.mean())
    return label, confidence


def _instruments(probs: dict[str, float]) -> list[tuple[str, float]]:
    found = {_INSTRUMENTS[k]: p for k, p in probs.items() if k in _INSTRUMENTS and p >= settings.INSTRUMENT_THRESHOLD}
    for parent, children in _INSTRUMENT_PARENTS.items():
        if parent in found and any(child in found for child in children):
            del found[parent]
    return sorted(found.items(), key=lambda kv: -kv[1])[:6]


def analyse(y: np.ndarray) -> AudioTags:
    """``y``: mono audio at 16 kHz (the 30-second fragment)."""
    effnet = _Models.effnet
    if effnet is None:
        msg = "Discogs-EffNet is not loaded."
        raise RuntimeError(msg)
    output = effnet.run(y)
    heads = {name: head.predict(output) for name, head in _Models.heads.items()}
    genre_scores = _genre_scores(output, effnet.styles)

    voice_patches = voice_per_patch(output)
    voice = float(voice_patches.mean())
    has_vocals = voice >= VOICE_THRESHOLD
    sung_vocal, sung_confidence = _sung_vocal(output, voice_patches, genre_scores)
    vocal, vocal_confidence = (sung_vocal, sung_confidence) if has_vocals else ("instrumental", 1 - voice)

    styles = [
        (effnet.styles[i].partition("---")[2], float(output.styles[i]))
        for i in np.argsort(-output.styles)[:3]
        if output.styles[i] >= settings.STYLE_THRESHOLD
    ]
    return AudioTags(
        embedding=output.embedding,
        genre_scores=genre_scores,
        styles=styles,
        vocal=vocal,
        vocal_confidence=round(float(vocal_confidence), 3),
        has_vocals=has_vocals,
        sung_vocal=sung_vocal,
        sung_vocal_confidence=round(float(sung_confidence), 3),
        moods={mood: heads[mood][positive] for mood, (_, positive) in _MOOD_HEADS.items()},
        instruments=_instruments(heads["instrument"]),
    )
