from pathlib import Path

from app.core.settings import Settings


def test_settings_defaults():
    settings = Settings(_env_file=None)
    assert settings.WORKER_TOKEN == ""
    assert Path(__file__).resolve().parents[2] / "app" / "ml" / "genre_models" == settings.GENRE_MODEL_DIR


def test_settings_env_override(monkeypatch):
    monkeypatch.setenv("WORKER_TOKEN", "shared")
    monkeypatch.setenv("TAG_THRESHOLD", "0.5")

    settings = Settings(_env_file=None)
    assert settings.WORKER_TOKEN == "shared"
    assert settings.TAG_THRESHOLD == 0.5
