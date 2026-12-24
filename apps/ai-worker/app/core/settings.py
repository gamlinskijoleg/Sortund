from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

_DEFAULT_GENRE_MODEL_DIR = Path(__file__).resolve().parent.parent / "ml" / "genre_models"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8")

    HF_TOKEN: str | None = None

    # Shared secret expected in the X-Worker-Token header. Empty = no auth (local development).
    WORKER_TOKEN: str = ""

    # Genre classifier
    GENRE_MODEL_DIR: Path = _DEFAULT_GENRE_MODEL_DIR
    DEFAULT_GENRE_MODEL_VERSION: str = "v2"
    # Weight of the catalogue's genre (Apple Music, Deezer) against the own audio model's scores.
    CATALOGUE_GENRE_WEIGHT: float = 0.7
    # Inverse L2 strength of the logistic regression, chosen by validation (scripts/train_genre_model).
    GENRE_REGULARIZATION: float = 0.1

    # Discogs-EffNet and the MTG heads (https://essentia.upf.edu/models/): the bundled copy, else
    # downloaded once into the cache directory (a volume in the container).
    ESSENTIA_MODEL_DIR: Path = _DEFAULT_GENRE_MODEL_DIR.parent / "model" / "essentia"
    ESSENTIA_CACHE_DIR: Path = Path.home() / ".cache" / "essentia"

    LRCLIB_URL: str = "https://lrclib.net/api"

    # Tags below these confidence values (0..1) are dropped.
    TAG_THRESHOLD: float = 0.35
    INSTRUMENT_THRESHOLD: float = 0.25
    STYLE_THRESHOLD: float = 0.2
    # Best precision at a useful recall on hand-labelled library lyrics (bge-m3-zeroshot-v2.0).
    THEME_THRESHOLD: float = 0.5


settings = Settings()
