import pytest
from fastapi.testclient import TestClient

from app.main import app


@pytest.fixture
def client():
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture(autouse=True)
def mock_onnx_models(monkeypatch):
    # main.py imports the function directly, so it must be patched where it is used.
    monkeypatch.setattr("app.ml.models.load_onnx_models", lambda: None)
    monkeypatch.setattr("app.main.load_onnx_models", lambda: None)
    monkeypatch.setattr("app.main.models_ready", lambda: True)


@pytest.fixture
def sample_audio_content():
    return b"dummy_mp3_content"
