import base64

import numpy as np
import pytest

from app.ml.features import SAMPLE_RATE, compute_dsp, embedding_from_features, estimate_key
from app.ml.genre_model import GenreModel, LabeledFeatures, evaluate, split_indices, train_model
from app.ml.tagging import Detections, build_tags, ranked
from app.schemas.analysis import LabelScore, Recognition
from app.services.fingerprint import fingerprint_for, local_fingerprint

# ── Tagging ─────────────────────────────────────────────────────────────────


def test_rank_keeps_labels_above_the_threshold():
    assert [r.label for r in ranked({"x": 0.1, "y": 0.5, "z": 0.3}, threshold=0.2)] == ["y", "z"]


def test_build_tags_applies_threshold():
    tags = build_tags(
        Detections(
            genre=LabelScore(label="rock", confidence=0.9),
            styles=[],
            moods=[LabelScore(label="sad", confidence=0.05)],
            instruments=[LabelScore(label="Piano", confidence=0.5)],
            vocal=LabelScore(label="male", confidence=0.2),
            language=None,
            themes=[LabelScore(label="love", confidence=0.6)],
        ),
        threshold=0.35,
    )
    labels = {t.label: t.category for t in tags}
    assert labels == {"rock": "genre", "Piano": "instrument", "love": "theme"}


# ── Features ────────────────────────────────────────────────────────────────


def test_estimate_key_recognises_c_major_profile():
    profile = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
    key, conf = estimate_key(profile)
    assert key == "C major"
    assert conf > 0
    key_a_minor, _ = estimate_key(
        np.roll(np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]), 9)
    )
    assert key_a_minor == "A minor"


def test_compute_dsp_tempo_of_click_track():
    sr = SAMPLE_RATE
    y = np.zeros(sr * 12, dtype=np.float32)
    beat = int(sr * 60 / 120)
    for start in range(0, len(y), beat):
        y[start : start + 200] = np.hanning(200) * 0.8
    dsp = compute_dsp(y)
    assert dsp.bpm is not None
    assert abs(dsp.bpm - 120) < 6


def test_compute_dsp_silence():
    dsp = compute_dsp(np.zeros(SAMPLE_RATE * 2, dtype=np.float32))
    assert dsp.bpm is None
    assert dsp.key is None


def test_embedding_is_normalised():
    emb = embedding_from_features(np.arange(5, dtype=np.float32), np.zeros(5), np.ones(5))
    assert np.linalg.norm(emb) == pytest.approx(1.0)


# ── Genre model ─────────────────────────────────────────────────────────────


def _dataset(n=40, d=8):
    rng = np.random.default_rng(3)
    x = rng.normal(size=(n * 2, d))
    x[:n, 0] += 4
    return x, ["a"] * n + ["b"] * n


def test_split_is_deterministic_and_stratified():
    x, labels = _dataset()
    train1, test1 = split_indices(LabeledFeatures(x, labels))
    train2, test2 = split_indices(LabeledFeatures(x, labels))
    assert (train1 == train2).all()
    assert (test1 == test2).all()
    assert sum(labels[i] == "a" for i in test1) == sum(labels[i] == "b" for i in test1) == 8
    assert not set(train1) & set(test1)


def test_split_follows_the_datasets_own_split():
    x, labels = _dataset()
    splits = ["test" if i % 4 == 0 else "train" for i in range(len(labels))]
    train, test = split_indices(LabeledFeatures(x, labels, splits))
    assert list(test) == [i for i in range(len(labels)) if i % 4 == 0]
    assert len(train) + len(test) == len(labels)


def test_train_evaluate_and_serialise():
    x, labels = _dataset()
    model, metrics = train_model("vt", LabeledFeatures(x, labels), regularization=1.0)
    assert metrics["accuracy"] > 0.9
    assert set(metrics["f1_per_genre"]) == {"a", "b"}
    assert np.asarray(metrics["confusion_matrix"]).sum() == metrics["test_samples"]

    restored = GenreModel.from_bytes("vt", model.to_bytes())
    assert restored.predict(x[0]) == pytest.approx(model.predict(x[0]))
    assert base64.b64encode(model.to_bytes())


def test_metrics_say_what_the_version_was_tested_on():
    x, labels = _dataset()
    splits = ["test" if i % 4 == 0 else "train" for i in range(len(labels))]
    sources = ["gtzan" if i % 2 == 0 else "library" for i in range(len(labels))]
    _, metrics = train_model("vt", LabeledFeatures(x, labels, splits, sources), regularization=1.0)
    dataset = metrics["dataset"]
    assert dataset["split"] == "fixed"
    assert dataset["sources"] == ["gtzan", "library"]
    parts = dataset["test_parts"]
    assert parts["gtzan"]["test_samples"] + parts["library"]["test_samples"] == metrics["test_samples"]
    assert parts["library"]["test_samples"] == 0  # every 4th sample is even, so all test samples are GTZAN


def test_metrics_without_sources_only_name_the_split():
    x, labels = _dataset()
    _, metrics = train_model("vt", LabeledFeatures(x, labels), regularization=1.0)
    assert metrics["dataset"] == {"split": "random"}


def test_corrections_with_unknown_labels_are_ignored():
    x, labels = _dataset()
    _, metrics = train_model(
        "vt", LabeledFeatures(x, labels), LabeledFeatures(x[:2], ["a", "unknown"]), regularization=1.0
    )
    assert metrics["corrections_used"] == 1


def test_evaluate_ignores_unknown_labels():
    x, labels = _dataset()
    model, _ = train_model("vt", LabeledFeatures(x, labels), regularization=1.0)
    assert evaluate(model, x[:2], ["a", "zzz"])["test_samples"] == 1


# ── Fingerprint ─────────────────────────────────────────────────────────────


def test_fingerprint_prefers_shazam_key():
    y = np.zeros(10, dtype=np.float32)
    assert fingerprint_for(Recognition(artist="a", title="b", shazam_key="77"), y) == "shz:77"


def test_local_fingerprint_is_deterministic_and_content_based():
    t = np.arange(SAMPLE_RATE * 6) / SAMPLE_RATE
    a = (0.3 * np.sin(2 * np.pi * 440 * t)).astype(np.float32)
    b = (0.3 * np.sin(2 * np.pi * 330 * t)).astype(np.float32)
    assert local_fingerprint(a) == local_fingerprint(a.copy())
    assert local_fingerprint(a).startswith("loc:")
    assert local_fingerprint(a) != local_fingerprint(b)
