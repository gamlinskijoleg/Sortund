"""Regression tests for AI worker hardening (Package 2)."""

from types import SimpleNamespace

import numpy as np
import pytest
import soundfile as sf

from app.ml import audio_tags
from app.ml.effnet import PATCH_FRAMES, mel_spectrogram, patches
from app.ml.features import load_audio
from app.ml.models import _models, zero_shot
from app.services import musicbrainz
from app.services.shazam import shazam_client


def test_audio_tags_raise_when_the_models_are_not_loaded(monkeypatch):
    monkeypatch.setattr(audio_tags._Models, "effnet", None)
    with pytest.raises(RuntimeError, match="not loaded"):
        audio_tags.analyse(np.ones(16000, dtype=np.float32))


def test_zero_shot_scores_each_label_against_its_own_contradiction(monkeypatch):
    # Rows: [contradiction, neutral, entailment]. Each label is a softmax over its own
    # contradiction and entailment: sigmoid(6 - -5) for "sad", sigmoid(-4 - 3) for "dark".
    fake_session = SimpleNamespace(run=lambda _out, _feed: [np.array([[-5.0, 0.0, 6.0], [3.0, 0.0, -4.0]])])
    fake_tok = SimpleNamespace(
        encode_batch=lambda pairs: [SimpleNamespace(ids=[1, 2], attention_mask=[1, 1]) for _ in pairs]
    )
    monkeypatch.setattr(_models, "text_session", fake_session)
    monkeypatch.setattr(_models, "text_tokenizer", fake_tok)

    scores = zero_shot("sad song", {"sad": "sad", "dark": "dark"})
    assert scores["sad"] > 0.95
    assert scores["dark"] < 0.05


def test_one_sample_waveform_and_nan_wav_do_not_crash(tmp_path):
    # A one-sample waveform still makes one (silence-padded) model patch.
    assert patches(mel_spectrogram(np.array([0.1], dtype=np.float32))).shape == (1, PATCH_FRAMES, 96)

    # NaN float32 WAV used to crash librosa.to_mono / valid_audio
    wav = tmp_path / "nan.wav"
    sf.write(str(wav), np.array([0.0, float("nan"), 0.5] * 2000, dtype=np.float32), 16000, subtype="FLOAT")
    y = load_audio(str(wav))
    assert np.isfinite(y).all()


def test_shazam_retries_bounded():
    retry = getattr(shazam_client.http_client, "retry_options", None)
    assert retry is not None
    assert retry.attempts <= 3


def test_musicbrainz_requests_have_a_bounded_timeout():
    assert musicbrainz.TIMEOUT.total is not None
    assert musicbrainz.TIMEOUT.total <= 15
