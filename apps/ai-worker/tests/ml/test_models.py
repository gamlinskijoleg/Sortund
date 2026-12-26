"""The ONNX models: the pinned download, what happens when it fails or lacks a model, and theme scores."""

from types import SimpleNamespace

import numpy as np
import pytest
from huggingface_hub.errors import LocalEntryNotFoundError

from app.ml import models
from app.ml.models import load_onnx_models


@pytest.fixture(autouse=True)
def load_audio_models(monkeypatch, mocker):
    monkeypatch.setattr(models, "_models", models._LoadedModels())
    return mocker.patch("app.ml.models.audio_tags.load")


def test_loads_every_model_from_the_pinned_version(mocker, tmp_path, load_audio_models):
    download = mocker.patch("app.ml.models.snapshot_download", return_value=str(tmp_path))
    load_tokenizer = mocker.patch("app.ml.models.load_tokenizer")
    session = mocker.patch("app.ml.models.ort.InferenceSession")
    load_onnx_models()
    assert download.call_args.kwargs["revision"] == models.MODELS_REVISION
    assert session.call_args.args == (str(tmp_path / "themes_nli" / "model.onnx"),)
    load_tokenizer.assert_called_once_with(tmp_path / "themes_nli" / "tokenizer.json")
    load_audio_models.assert_called_once_with(tmp_path / "essentia")


def test_an_outdated_token_in_the_environment_is_not_sent(mocker, monkeypatch, tmp_path):
    monkeypatch.setenv("HF_TOKEN", "revoked")
    download = mocker.patch("app.ml.models.snapshot_download", return_value=str(tmp_path))
    load_onnx_models()
    assert download.call_args.kwargs["token"] is False


def test_a_version_without_the_theme_model_is_logged(mocker, tmp_path, caplog):
    mocker.patch("app.ml.models.snapshot_download", return_value=str(tmp_path))
    load_onnx_models()
    assert "Error initializing text model" in caplog.text
    assert not models.models_ready()


def test_a_failed_download_is_logged(mocker, caplog, load_audio_models):
    mocker.patch("app.ml.models.snapshot_download", side_effect=LocalEntryNotFoundError("offline"))
    load_onnx_models()
    assert "Failed to download the models" in caplog.text
    load_audio_models.assert_not_called()


def test_zero_shot_scores_each_label_by_its_own_entailment(monkeypatch):
    # Rows: [entailment, not entailment]. Each label is a softmax over its own pair:
    # sigmoid(6 - -5) for "sad", sigmoid(-4 - 3) for "dark".
    fake_session = SimpleNamespace(run=lambda _out, _feed: [np.array([[6.0, -5.0], [-4.0, 3.0]])])
    fake_tok = SimpleNamespace(
        encode_batch=lambda pairs: [SimpleNamespace(ids=[1, 2], attention_mask=[1, 1]) for _ in pairs]
    )
    monkeypatch.setattr(models._models, "text_session", fake_session)
    monkeypatch.setattr(models._models, "text_tokenizer", fake_tok)

    scores = models.zero_shot("sad song", {"sad": "sad", "dark": "dark"})
    assert scores["sad"] > 0.95
    assert scores["dark"] < 0.05
