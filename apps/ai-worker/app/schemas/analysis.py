from fastapi import UploadFile
from pydantic import BaseModel, Field


class YTMetadata(BaseModel):
    """Artist and title after the YouTube Music check, and the album of the top hit."""

    artist: str
    title: str
    album: str | None = None
    # True when the YouTube Music hit replaced an unknown artist and its title.
    replaced: bool = False


class Recognition(BaseModel):
    """Result of acoustic-fingerprint recognition (Shazam)."""

    artist: str
    title: str
    artwork: str | None = None
    isrc: str | None = None
    shazam_key: str | None = None
    genre: str | None = None
    """Apple Music's genre of the recording ("Alternative", "Hip-Hop/Rap")."""
    year: int | None = None
    """Apple Music's release year of the recording."""


class FingerprintResult(BaseModel):
    fingerprint: str
    recognition: Recognition | None = None


class LabelScore(BaseModel):
    label: str
    confidence: float


class Tag(BaseModel):
    label: str
    category: str  # genre | style | mood | instrument | vocal | language | theme
    confidence: float


class AnalyzeResult(BaseModel):
    fingerprint: str
    model_version: str

    # Metadata
    title: str | None = None
    artist: str | None = None
    album: str | None = None
    artwork: str | None = None
    year: int | None = None
    date: str | None = None
    metadata_source: str
    year_source: str | None = None

    # Classification
    genre: str | None = None
    genre_confidence: float | None = None
    genre_scores: dict[str, float] = Field(default_factory=dict)
    mood: str | None = None
    mood_confidence: float | None = None
    moods: list[LabelScore] = Field(default_factory=list)
    instruments: list[LabelScore] = Field(default_factory=list)
    vocal: str | None = None
    vocal_confidence: float | None = None
    language: str | None = None
    language_confidence: float | None = None
    lyrics: str | None = None
    lyrics_source: str | None = None
    # LRC with line timestamps when the published lyrics are time-synced (LRCLIB).
    synced_lyrics: str | None = None
    # None: the lyrics' themes were not asked for yet (skip_themes), /v1/themes finds them.
    themes: list[LabelScore] | None = Field(default_factory=list)
    bpm: float | None = None
    key: str | None = None
    key_confidence: float | None = None
    tags: list[Tag] = Field(default_factory=list)

    # Vectors
    embedding: list[float] = Field(default_factory=list)
    features: list[float] = Field(default_factory=list)

    processing_ms: int = 0


class TrainSample(BaseModel):
    features: list[float]
    label: str


class TrainRequest(BaseModel):
    version: str
    samples: list[TrainSample] = Field(default_factory=list)


class TrainResponse(BaseModel):
    version: str
    metrics: dict
    weights_b64: str


class UploadModelRequest(BaseModel):
    weights_b64: str
    metrics: dict | None = None


class ModelInfo(BaseModel):
    version: str
    metrics: dict | None = None


class AnalyzeForm(BaseModel):
    """Multipart form of /v1/analyze-track: the audio file plus optional hints."""

    file: UploadFile
    model_version: str | None = None
    fingerprint: str | None = None
    recognition: str | None = Field(default=None, description="Recognition JSON from /v1/fingerprint")
    skip_recognition: bool = False
    skip_themes: bool = Field(default=False, description="Leave the slow theme step to /v1/themes")
    artist_hint: str | None = Field(default=None, description="The app's cleaned artist")
    title_hint: str | None = Field(default=None, description="The app's cleaned title")


class ThemesRequest(BaseModel):
    lyrics: str


class ThemesResult(BaseModel):
    themes: list[LabelScore]


class ModelExport(BaseModel):
    version: str
    metrics: dict | None = None
    weights_b64: str


class ModelStored(BaseModel):
    version: str
    status: str


class Health(BaseModel):
    status: str
    message: str
