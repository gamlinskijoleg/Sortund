import base64
import io
import tempfile
from pathlib import Path
from unittest.mock import AsyncMock

import av
import numpy as np
import pytest

from app.main import MAX_UPLOAD_BYTES, app, cleanup_temp_file, lifespan
from app.ml.genre_model import BASE_DATASET_FILE, FEATURE_SIZE, GenreModelRegistry
from app.schemas.analysis import AnalyzeResult, FingerprintResult, Recognition
from app.services.pipeline import GenreModelMissingError


def _result(**overrides) -> AnalyzeResult:
    data = {
        "fingerprint": "shz:1",
        "model_version": "v1",
        "title": "Test Title",
        "artist": "Test Artist",
        "metadata_source": "Shazam (acoustic fingerprint)",
        "genre": "rock",
        "genre_confidence": 0.8,
    }
    data.update(overrides)
    return AnalyzeResult(**data)


def test_health_check(client):
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "message": "Sortund AI Worker is healthy."}


def test_health_check_returns_503_when_models_not_loaded(client, mocker):
    mocker.patch("app.main.models_ready", return_value=False)
    response = client.get("/health")
    assert response.status_code == 503


def test_analyze_track_invalid_format(client, sample_audio_content):
    response = client.post("/v1/analyze-track", files={"file": ("test.txt", sample_audio_content, "text/plain")})
    assert response.status_code == 400
    assert response.json() == {"detail": "Unsupported audio format."}


def test_analyze_track_too_large(client, mocker):
    pipeline = mocker.patch("app.main.execute_analysis_pipeline", new_callable=AsyncMock)
    oversized = b"\0" * (MAX_UPLOAD_BYTES + 1)
    response = client.post("/v1/analyze-track", files={"file": ("big.mp3", oversized, "audio/mpeg")})
    assert response.status_code == 413
    pipeline.assert_not_called()


def test_analyze_track_success(client, sample_audio_content, mocker):
    mock_pipeline = mocker.patch("app.main.execute_analysis_pipeline", new_callable=AsyncMock)
    mock_pipeline.return_value = _result()

    response = client.post(
        "/v1/analyze-track",
        files={"file": ("test.mp3", sample_audio_content, "audio/mpeg")},
        data={"model_version": "v2", "fingerprint": "shz:1"},
    )

    assert response.status_code == 200
    data = response.json()
    assert data["title"] == "Test Title"
    assert data["metadata_source"].startswith("Shazam")
    options = mock_pipeline.call_args.args[2]
    assert options.model_version == "v2"
    assert options.fingerprint == "shz:1"
    assert options.recognition is None
    assert options.skip_recognition is False


def test_analyze_track_reuses_recognition(client, sample_audio_content, mocker):
    mock_pipeline = mocker.patch("app.main.execute_analysis_pipeline", new_callable=AsyncMock)
    mock_pipeline.return_value = _result()
    recognition = Recognition(artist="A", title="T", shazam_key="1")

    response = client.post(
        "/v1/analyze-track",
        files={"file": ("test.mp3", sample_audio_content, "audio/mpeg")},
        data={"recognition": recognition.model_dump_json()},
    )

    assert response.status_code == 200
    options = mock_pipeline.call_args.args[2]
    assert options.recognition.artist == "A"
    assert options.skip_recognition is True


def test_analyze_track_leaves_the_themes_out_when_asked(client, sample_audio_content, mocker):
    pipeline = mocker.patch(
        "app.main.execute_analysis_pipeline", new_callable=AsyncMock, return_value=_result(themes=None)
    )
    response = client.post(
        "/v1/analyze-track",
        files={"file": ("a.mp3", sample_audio_content, "audio/mpeg")},
        data={"skip_themes": "true"},
    )
    assert response.json()["themes"] is None
    assert pipeline.call_args.args[2].skip_themes is True


def test_themes_of_lyrics(client, mocker):
    mocker.patch("app.services.pipeline.zero_shot", return_value={"love": 0.9, "war": 0.1})
    response = client.post("/v1/themes", json={"lyrics": "All you need is love"})
    assert response.status_code == 200
    assert response.json() == {"themes": [{"label": "love", "confidence": 0.9}]}


def test_analyze_track_missing_genre_model(client, sample_audio_content, mocker):
    mocker.patch("app.main.execute_analysis_pipeline", new_callable=AsyncMock, side_effect=GenreModelMissingError("v9"))
    tmp_dir = Path(tempfile.gettempdir())
    before = set(tmp_dir.glob("tmp*.mp3"))
    response = client.post("/v1/analyze-track", files={"file": ("a.mp3", sample_audio_content, "audio/mpeg")})
    assert response.status_code == 409
    assert response.json()["detail"] == "genre_model_missing:v9"
    assert set(tmp_dir.glob("tmp*.mp3")) - before == set()


def test_analyze_track_invalid_recognition_json_returns_422_without_leaking_temp(client, sample_audio_content):
    tmp_dir = Path(tempfile.gettempdir())
    before = set(tmp_dir.glob("tmp*.mp3"))
    response = client.post(
        "/v1/analyze-track",
        files={"file": ("a.mp3", sample_audio_content, "audio/mpeg")},
        data={"recognition": "{not-valid-json"},
    )
    assert response.status_code == 422
    assert set(tmp_dir.glob("tmp*.mp3")) - before == set()


def test_fingerprint_corrupt_audio_returns_422(client, sample_audio_content, mocker):
    mocker.patch(
        "app.main.fingerprint_track",
        new_callable=AsyncMock,
        side_effect=av.InvalidDataError(1, "invalid"),
    )
    response = client.post("/v1/fingerprint", files={"file": ("bad.mp3", sample_audio_content, "audio/mpeg")})
    assert response.status_code == 422


def test_analyze_track_internal_error(client, sample_audio_content, mocker):
    mocker.patch("app.main.execute_analysis_pipeline", new_callable=AsyncMock, side_effect=Exception("boom"))
    response = client.post("/v1/analyze-track", files={"file": ("test.mp3", sample_audio_content, "audio/mpeg")})
    assert response.status_code == 500
    assert response.json() == {"detail": "An internal error occurred during track analysis."}


def test_fingerprint_endpoint(client, sample_audio_content, mocker):
    mocker.patch(
        "app.main.fingerprint_track",
        new_callable=AsyncMock,
        return_value=FingerprintResult(fingerprint="loc:abc", recognition=None),
    )
    response = client.post("/v1/fingerprint", files={"file": ("a.flac", sample_audio_content, "audio/flac")})
    assert response.status_code == 200
    assert response.json() == {"fingerprint": "loc:abc", "recognition": None}


def test_worker_token_required_when_configured(client, sample_audio_content, mocker):
    mocker.patch("app.main.settings.WORKER_TOKEN", "secret")
    mocker.patch(
        "app.main.fingerprint_track",
        new_callable=AsyncMock,
        return_value=FingerprintResult(fingerprint="loc:abc"),
    )
    files = {"file": ("a.mp3", sample_audio_content, "audio/mpeg")}
    assert client.post("/v1/fingerprint", files=files).status_code == 401
    ok = client.post("/v1/fingerprint", files=files, headers={"X-Worker-Token": "secret"})
    assert ok.status_code == 200
    # Health check stays public.
    assert client.get("/health").status_code == 200


@pytest.fixture
def tmp_registry(tmp_path, mocker):
    rng = np.random.default_rng(0)
    labels = np.array(["rock"] * 30 + ["jazz"] * 30)
    features = rng.normal(size=(60, FEATURE_SIZE)).astype(np.float32)
    features[:30, :50] += 3  # make the classes clearly separable
    np.savez_compressed(tmp_path / BASE_DATASET_FILE, features=features, labels=labels, names=np.arange(60))
    registry = GenreModelRegistry(str(tmp_path))
    mocker.patch("app.main.registry", registry)
    mocker.patch("app.ml.genre_model.settings.GENRE_REGULARIZATION", 1.0)
    return registry


def test_genre_model_train_upload_and_list(client, tmp_registry):
    sample = {"features": [3.0] * 50 + [0.0] * (FEATURE_SIZE - 50), "label": "rock"}
    response = client.post("/v1/genre-models/train", json={"version": "v2", "samples": [sample]})
    assert response.status_code == 200
    body = response.json()
    assert body["version"] == "v2"
    assert body["metrics"]["corrections_used"] == 1
    assert body["metrics"]["accuracy"] > 0.9
    assert body["weights_b64"]

    listed = client.get("/v1/genre-models").json()
    assert [m["version"] for m in listed] == ["v2"]

    exported = client.get("/v1/genre-models/v2").json()
    assert client.put("/v1/genre-models/v3", json={"weights_b64": exported["weights_b64"]}).status_code == 200
    assert tmp_registry.has("v3")
    assert client.get("/v1/genre-models/missing").status_code == 404


def test_genre_model_rejects_bad_version_name(client, tmp_registry):
    assert client.post("/v1/genre-models/train", json={"version": "../evil", "samples": []}).status_code == 400
    assert client.post("/v1/genre-models/train", json={"version": "base_dataset", "samples": []}).status_code == 400
    buf = io.BytesIO()
    np.savez_compressed(buf, labels=np.array(["rock"]))
    bad_b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    assert client.put("/v1/genre-models/base_dataset", json={"weights_b64": bad_b64}).status_code == 400
    assert client.put("/v1/genre-models/v9", json={"weights_b64": bad_b64}).status_code == 400

    # Weights of a model trained on other features (v1 had 594 AST + DSP features) are refused.
    buf = io.BytesIO()
    np.savez_compressed(
        buf,
        labels=np.array(["rock"]),
        mean=np.zeros(594),
        scale=np.ones(594),
        coef=np.zeros((1, 594)),
        intercept=np.zeros(1),
    )
    legacy = client.put("/v1/genre-models/v1", json={"weights_b64": base64.b64encode(buf.getvalue()).decode("ascii")})
    assert legacy.status_code == 400
    assert "594 features" in legacy.json()["detail"]


@pytest.mark.asyncio
async def test_lifespan_loads_models_and_closes_clients(mocker):
    mock_load = mocker.patch("app.main.load_onnx_models")
    mock_close_shazam = mocker.patch("app.main.close_shazam", new_callable=AsyncMock)

    async with lifespan(app):
        mock_load.assert_called_once()
        mock_close_shazam.assert_not_called()
    mock_close_shazam.assert_called_once()


def test_cleanup_temp_file_exception(mocker):
    mocker.patch("pathlib.Path.unlink", side_effect=PermissionError("Mock permission denied"))
    cleanup_temp_file("some_dummy_path.mp3")
