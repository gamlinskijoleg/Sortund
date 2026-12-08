from pathlib import Path

from app.core.settings import Settings


def test_settings_defaults(monkeypatch):
    monkeypatch.delenv("HF_TOKEN", raising=False)
    settings = Settings(_env_file=None)
    assert settings.HF_TOKEN is None
    assert settings.WORKER_TOKEN == ""
    assert Path(__file__).resolve().parents[2] / "app" / "ml" / "genre_models" == settings.GENRE_MODEL_DIR


def test_settings_env_override(monkeypatch):
    monkeypatch.setenv("HF_TOKEN", "new_token")
    monkeypatch.setenv("WORKER_TOKEN", "shared")
    monkeypatch.setenv("TAG_THRESHOLD", "0.5")

    settings = Settings(_env_file=None)
    assert settings.HF_TOKEN == "new_token"
    assert settings.WORKER_TOKEN == "shared"
    assert settings.TAG_THRESHOLD == 0.5
