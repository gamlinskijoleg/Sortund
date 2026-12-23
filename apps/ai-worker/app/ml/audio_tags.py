"""Everything the analysis takes from the audio, from one Discogs-EffNet pass over the fragment.

Discogs-EffNet gives 400 Discogs styles and an embedding; small heads trained by MTG on that embedding
give vocals, voice gender, moods and instruments. The own genre model (``genre_model``) also runs on
the embedding.
"""

from __future__ import annotations

import threading
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from app.ml.effnet import Effnet, EffnetOutput, Head

# The app's genres: Discogs parent genres, with metal split from rock (what people file it under).
GENRES: tuple[str, ...] = (
    "rock",
    "metal",
    "pop",
    "electronic",
    "hiphop",
    "r&b",
    "jazz",
    "blues",
    "classical",
    "country",
    "folk",
    "reggae",
    "latin",
    "soundtrack",
)

_DISCOGS_PARENTS = {
    "Rock": "rock",
    "Pop": "pop",
    "Electronic": "electronic",
    "Hip Hop": "hiphop",
    "Funk / Soul": "r&b",
    "Jazz": "jazz",
    "Blues": "blues",
    "Classical": "classical",
    "Folk, World, & Country": "folk",
    "Reggae": "reggae",
    "Latin": "latin",
    "Stage & Screen": "soundtrack",
}
_COUNTRY_STYLES = {"Country", "Bluegrass", "Honky Tonk", "Cajun"}


def genre_of_style(style: str) -> str | None:
    """'Rock---Heavy Metal' -> 'metal'; None for parents outside the app's genres (Non-Music...)."""
    parent, _, sub = style.partition("---")
    if parent == "Rock" and ("Metal" in sub or sub in {"Grindcore", "Thrash", "Deathcore", "Metalcore"}):
        return "metal"
    if parent == "Folk, World, & Country" and sub in _COUNTRY_STYLES:
        return "country"
    return _DISCOGS_PARENTS.get(parent)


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
INSTRUMENT_THRESHOLD = 0.25
STYLE_THRESHOLD = 0.2
# Discogs "Hip Hop" share above which a vocal track is labelled rap rather than by voice gender.
RAP_THRESHOLD = 0.5
# The gender head is unsure on many voices (it called Ian Brown female at 0.6): below this the
# label is just "vocal".
GENDER_THRESHOLD = 0.7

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
    moods: dict[str, float]
    instruments: list[tuple[str, float]]


class _Models:
    lock = threading.Lock()
    effnet: Effnet | None = None
    heads: dict[str, Head] = {}  # noqa: RUF012 - filled once under the lock


def load(model_dir: Path) -> None:
    """Loads Discogs-EffNet and the heads (idempotent)."""
    with _Models.lock:
        if _Models.effnet is None:
            _Models.heads = {name: Head(model_dir, file) for name, file in HEAD_FILES.items()}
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


def _instruments(probs: dict[str, float]) -> list[tuple[str, float]]:
    found = {_INSTRUMENTS[k]: p for k, p in probs.items() if k in _INSTRUMENTS and p >= INSTRUMENT_THRESHOLD}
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

    voice = heads["voice"]["voice"]
    has_vocals = voice >= VOICE_THRESHOLD
    if not has_vocals:
        vocal, vocal_confidence = "instrumental", 1 - voice
    elif genre_scores["hiphop"] >= RAP_THRESHOLD:
        vocal, vocal_confidence = "rap", genre_scores["hiphop"]
    else:
        vocal = max(heads["gender"], key=heads["gender"].__getitem__)
        vocal_confidence = heads["gender"][vocal]
        if vocal_confidence < GENDER_THRESHOLD:
            vocal, vocal_confidence = "vocal", voice

    styles = [
        (effnet.styles[i].partition("---")[2], float(output.styles[i]))
        for i in np.argsort(-output.styles)[:3]
        if output.styles[i] >= STYLE_THRESHOLD
    ]
    return AudioTags(
        embedding=output.embedding,
        genre_scores=genre_scores,
        styles=styles,
        vocal=vocal,
        vocal_confidence=round(float(vocal_confidence), 3),
        has_vocals=has_vocals,
        moods={mood: heads[mood][positive] for mood, (_, positive) in _MOOD_HEADS.items()},
        instruments=_instruments(heads["instrument"]),
    )
