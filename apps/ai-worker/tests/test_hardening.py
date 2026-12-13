"""Regression tests for AI worker hardening (Package 2)."""

from types import SimpleNamespace

import numpy as np
import pytest
import soundfile as sf

from app.ml.features import ast_input_from_waveform, load_audio
from app.ml.models import ModelNotReadyError, _models, audioset_probabilities, zero_shot_single_label
from app.services.shazam import shazam_client
from app.services.theaudiodb import TheAudioDBClient


def test_audioset_probabilities_raises_when_model_not_loaded(monkeypatch):
    monkeypatch.setattr(_models, "audio_session", None)
    with pytest.raises(ModelNotReadyError):
        audioset_probabilities(np.ones(16000, dtype=np.float32))


def test_zero_shot_single_label_uses_raw_entailment_logits(monkeypatch):
    # Contradiction logits = -5, Entailment logits = [6.0, 2.0]
    # Sigmoid(ent - contra): p1 = sigmoid(11) ≈ 0.99998, p2 = sigmoid(7) ≈ 0.99909
    # Old broken math (p / sum(p)) gave 0.5002 vs 0.4998!
    # True softmax([6.0, 2.0]) gives exp(4)/(exp(4)+1) ≈ 0.9820 vs 0.0180.
    fake_session = SimpleNamespace(run=lambda _out, _feed: [np.array([[-5.0, 0.0, 6.0], [-5.0, 0.0, 2.0]])])
    fake_tok = SimpleNamespace(
        encode_batch=lambda pairs: [SimpleNamespace(ids=[1, 2], attention_mask=[1, 1]) for _ in pairs]
    )
    monkeypatch.setattr(_models, "text_session", fake_session)
    monkeypatch.setattr(_models, "text_tokenizer", fake_tok)

    scores = zero_shot_single_label("sad song", {"sad": "sad", "dark": "dark"})
    assert scores["sad"] > 0.95
    assert scores["dark"] < 0.05


def test_one_sample_waveform_and_nan_wav_do_not_crash(tmp_path):
    # 1-sample waveform used to crash np.squeeze() -> 0-D scalar
    out = ast_input_from_waveform(np.array([0.1], dtype=np.float32))
    assert out.shape == (1024, 128)

    # NaN float32 WAV used to crash librosa.to_mono / valid_audio
    wav = tmp_path / "nan.wav"
    sf.write(str(wav), np.array([0.0, float("nan"), 0.5] * 2000, dtype=np.float32), 16000, subtype="FLOAT")
    y = load_audio(str(wav))
    assert np.isfinite(y).all()


def test_shazam_retries_bounded():
    retry = getattr(shazam_client.http_client, "retry_options", None)
    assert retry is not None
    assert retry.attempts <= 3


@pytest.mark.asyncio
async def test_theaudiodb_session_has_bounded_timeout():
    await TheAudioDBClient.close()
    session = TheAudioDBClient.get_session()
    try:
        assert session.timeout.total is not None
        assert session.timeout.total <= 15
    finally:
        await TheAudioDBClient.close()
