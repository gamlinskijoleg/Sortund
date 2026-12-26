"""Own genre classifier: a multinomial logistic regression trained on Discogs-EffNet embeddings.

Versions are stored as small ``.npz`` files (weights only — no pickles) in ``GENRE_MODEL_DIR``.
Every version is evaluated on the same held-out test split of the base dataset, so metrics of
different versions are directly comparable.
"""

from __future__ import annotations

import base64
import io
import json
import logging
import re
import threading
import zipfile
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

import numpy as np

from app.core.settings import settings
from app.ml.effnet import EMBEDDING_SIZE

# The model classifies Discogs-EffNet track embeddings.
FEATURE_SIZE = EMBEDDING_SIZE

logger = logging.getLogger("sortund-ai-pipeline")

BASE_DATASET_FILE = "base_dataset.npz"
BASE_DATASET_STEM = Path(BASE_DATASET_FILE).stem
TEST_FRACTION = 0.2
SPLIT_SEED = 42
VERSION_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
# Feature columns with a smaller standard deviation are left unscaled (constant columns).
MIN_FEATURE_STD = 1e-8


class InvalidModelVersionError(ValueError):
    def __init__(self, version: str) -> None:
        super().__init__(f"Invalid model version name: {version!r}")


@dataclass
class LabeledFeatures:
    """Feature vectors with their genre labels (the base dataset, or user corrections)."""

    features: np.ndarray
    labels: Sequence[str]
    splits: Sequence[str] | None = None
    """"train" / "test" per sample (the base dataset's fixed, artist-disjoint split)."""
    sources: Sequence[str] | None = None
    """Where each sample comes from ("gtzan", "library"), so test accuracy can be reported per source."""


@dataclass
class GenreModel:
    version: str
    labels: list[str]
    mean: np.ndarray
    scale: np.ndarray
    coef: np.ndarray
    intercept: np.ndarray

    def predict_proba(self, features: np.ndarray) -> np.ndarray:
        x = (np.atleast_2d(features) - self.mean) / self.scale
        logits = x @ self.coef.T + self.intercept
        logits -= logits.max(axis=1, keepdims=True)
        exp = np.exp(logits)
        return exp / exp.sum(axis=1, keepdims=True)

    def predict(self, features: np.ndarray) -> dict[str, float]:
        probs = self.predict_proba(features)[0]
        return {label: float(p) for label, p in zip(self.labels, probs, strict=True)}

    def to_bytes(self) -> bytes:
        buffer = io.BytesIO()
        np.savez_compressed(
            buffer,
            labels=np.asarray(self.labels),
            mean=self.mean,
            scale=self.scale,
            coef=self.coef,
            intercept=self.intercept,
        )
        return buffer.getvalue()

    @classmethod
    def from_bytes(cls, version: str, data: bytes) -> GenreModel:
        try:
            with np.load(io.BytesIO(data), allow_pickle=False) as npz:
                labels = [str(label) for label in npz["labels"]]
                mean = npz["mean"].astype(np.float64)
                scale = npz["scale"].astype(np.float64)
                coef = npz["coef"].astype(np.float64)
                intercept = npz["intercept"].astype(np.float64)
        except (KeyError, zipfile.BadZipFile, EOFError, OSError) as e:
            msg = f"Invalid genre model archive: {e}"
            raise ValueError(msg) from e

        if not labels:
            msg = "Genre model must have at least one label."
            raise ValueError(msg)
        if mean.ndim != 1 or mean.size == 0 or scale.shape != mean.shape:
            msg = "Genre model mean/scale must be matching non-empty 1-D arrays."
            raise ValueError(msg)
        if coef.shape != (len(labels), mean.size) or intercept.shape != (len(labels),):
            msg = "Genre model weight dimensions do not match labels/features."
            raise ValueError(msg)
        if not (
            np.isfinite(mean).all()
            and np.isfinite(scale).all()
            and np.isfinite(coef).all()
            and np.isfinite(intercept).all()
            and (scale > 0).all()
        ):
            msg = "Genre model weights must be finite with positive scale."
            raise ValueError(msg)
        return cls(version=version, labels=labels, mean=mean, scale=scale, coef=coef, intercept=intercept)


def _validate_version(version: str) -> str:
    if not VERSION_PATTERN.match(version) or version == BASE_DATASET_STEM:
        raise InvalidModelVersionError(version)
    return version


def split_indices(data: LabeledFeatures) -> tuple[np.ndarray, np.ndarray]:
    """Train and test indices: the dataset's own split, else a deterministic stratified one."""
    if data.splits is not None:
        splits = np.asarray(data.splits)
        return np.where(splits == "train")[0], np.where(splits == "test")[0]
    rng = np.random.default_rng(SPLIT_SEED)
    labels_arr = np.asarray(data.labels)
    train, test = [], []
    for label in sorted(set(labels_arr.tolist())):
        idx = np.where(labels_arr == label)[0]
        idx = idx[rng.permutation(len(idx))]
        n_test = max(1, round(len(idx) * TEST_FRACTION))
        test.extend(idx[:n_test].tolist())
        train.extend(idx[n_test:].tolist())
    return np.asarray(sorted(train)), np.asarray(sorted(test))


def evaluate(model: GenreModel, features: np.ndarray, labels: Sequence[str]) -> dict:
    """Accuracy, per-genre F1 and confusion matrix on the given samples."""
    label_list = model.labels
    index = {label: i for i, label in enumerate(label_list)}
    known = [i for i, label in enumerate(labels) if label in index]
    y_true = np.asarray([index[labels[i]] for i in known])
    y_pred = model.predict_proba(features[known]).argmax(axis=1)

    n = len(label_list)
    confusion = np.zeros((n, n), dtype=int)
    for t, p in zip(y_true, y_pred, strict=True):
        confusion[t, p] += 1

    f1: dict[str, float] = {}
    for i, label in enumerate(label_list):
        tp = confusion[i, i]
        fp = confusion[:, i].sum() - tp
        fn = confusion[i, :].sum() - tp
        precision = tp / (tp + fp) if tp + fp else 0.0
        recall = tp / (tp + fn) if tp + fn else 0.0
        f1[label] = round(2 * precision * recall / (precision + recall), 4) if precision + recall else 0.0

    accuracy = float((y_true == y_pred).mean()) if len(y_true) else 0.0
    return {
        "accuracy": round(accuracy, 4),
        "macro_f1": round(float(np.mean(list(f1.values()))) if f1 else 0.0, 4),
        "f1_per_genre": f1,
        "confusion_matrix": confusion.tolist(),
        "labels": label_list,
        "test_samples": len(y_true),
    }


def dataset_summary(model: GenreModel, base: LabeledFeatures, test_idx: np.ndarray) -> dict:
    """What the version was trained and tested on, with test accuracy per source of the data."""
    summary: dict = {"split": "fixed" if base.splits is not None else "random"}
    if base.sources is not None:
        sources = np.asarray(base.sources)
        summary["sources"] = sorted(set(sources.tolist()))
        summary["test_parts"] = {}
        for source in summary["sources"]:
            idx = test_idx[sources[test_idx] == source]
            part = evaluate(model, base.features[idx].astype(np.float64), np.asarray(base.labels)[idx].tolist())
            summary["test_parts"][source] = {"accuracy": part["accuracy"], "test_samples": part["test_samples"]}
    return summary


def train_model(
    version: str,
    base: LabeledFeatures,
    corrections: LabeledFeatures | None = None,
    *,
    regularization: float = 0.01,
    extra_weight: float = 2.0,
) -> tuple[GenreModel, dict]:
    """Trains a new version on the base train split plus optional user corrections."""
    # sklearn takes ~1 s to import and is needed only for training, not for inference.
    from sklearn.linear_model import LogisticRegression

    train_idx, test_idx = split_indices(base)
    labels_arr = np.asarray(base.labels)
    label_set = sorted(set(labels_arr.tolist()))

    x_train = base.features[train_idx].astype(np.float64)
    y_train = labels_arr[train_idx].tolist()
    weights = [1.0] * len(y_train)

    used_extra = 0
    if corrections is not None and len(corrections.labels):
        keep = [i for i, label in enumerate(corrections.labels) if label in label_set]
        if keep:
            x_train = np.vstack([x_train, np.asarray(corrections.features, dtype=np.float64)[keep]])
            y_train += [corrections.labels[i] for i in keep]
            weights += [extra_weight] * len(keep)
            used_extra = len(keep)

    mean = x_train.mean(axis=0)
    scale = x_train.std(axis=0)
    scale[scale < MIN_FEATURE_STD] = 1.0

    clf = LogisticRegression(C=regularization, max_iter=3000)
    clf.fit((x_train - mean) / scale, y_train, sample_weight=np.asarray(weights))

    coef = clf.coef_.astype(np.float64)
    intercept = clf.intercept_.astype(np.float64)
    if coef.shape[0] == 1:
        # Binary problem: sklearn stores a single logit for the second class; softmax over
        # [0, w·x + b] is the equivalent two-class form.
        coef = np.vstack([np.zeros_like(coef), coef])
        intercept = np.concatenate([[0.0], intercept])

    model = GenreModel(
        version=version,
        labels=[str(c) for c in clf.classes_],
        mean=mean,
        scale=scale,
        coef=coef,
        intercept=intercept,
    )
    metrics = evaluate(model, base.features[test_idx].astype(np.float64), labels_arr[test_idx].tolist())
    metrics["dataset"] = dataset_summary(model, base, test_idx)
    metrics.update(
        {
            "version": version,
            "train_samples": len(y_train),
            "corrections_used": used_extra,
            # Versions trained on different features cannot replace each other (see the backend).
            "feature_size": FEATURE_SIZE,
            "trained_at": datetime.now(UTC).isoformat(),
        }
    )
    return model, metrics


class GenreModelRegistry:
    """Loads, caches and stores genre model versions on disk."""

    def __init__(self, directory: Path | str) -> None:
        self.directory = Path(directory)
        self._cache: dict[str, GenreModel] = {}
        self._lock = threading.Lock()
        self._base: LabeledFeatures | None = None
        self._embedding_stats: tuple[np.ndarray, np.ndarray] | None = None

    # ── Base dataset ────────────────────────────────────────────────────────
    def base_dataset(self) -> LabeledFeatures:
        if self._base is None:
            with np.load(self.directory / BASE_DATASET_FILE, allow_pickle=False) as npz:
                self._base = LabeledFeatures(
                    npz["features"].astype(np.float32),
                    [str(x) for x in npz["labels"]],
                    [str(x) for x in npz["splits"]] if "splits" in npz.files else None,
                    [str(x).split("/")[0] for x in npz["names"]] if "names" in npz.files else None,
                )
        return self._base

    def embedding_stats(self) -> tuple[np.ndarray, np.ndarray]:
        """Mean / std of the base dataset — fixed across model versions so embeddings stay comparable."""
        if self._embedding_stats is None:
            try:
                features = self.base_dataset().features
                scale = features.std(axis=0)
                scale[scale < MIN_FEATURE_STD] = 1.0
                self._embedding_stats = (features.mean(axis=0), scale)
            except FileNotFoundError:
                self._embedding_stats = (np.zeros(FEATURE_SIZE, np.float32), np.ones(FEATURE_SIZE, np.float32))
        return self._embedding_stats

    # ── Versions ────────────────────────────────────────────────────────────
    def _paths(self, version: str) -> tuple[Path, Path]:
        _validate_version(version)
        return self.directory / f"{version}.npz", self.directory / f"{version}.json"

    def has(self, version: str) -> bool:
        return version in self._cache or self._paths(version)[0].exists()

    def get(self, version: str) -> GenreModel:
        with self._lock:
            if version not in self._cache:
                weights_path, _ = self._paths(version)
                self._cache[version] = GenreModel.from_bytes(version, weights_path.read_bytes())
            return self._cache[version]

    def metrics(self, version: str) -> dict | None:
        _, metrics_path = self._paths(version)
        if not metrics_path.exists():
            return None
        return json.loads(metrics_path.read_text(encoding="utf-8"))

    def list_versions(self) -> list[str]:
        if not self.directory.is_dir():
            return []
        return sorted(
            path.stem for path in self.directory.iterdir() if path.suffix == ".npz" and path.name != BASE_DATASET_FILE
        )

    def save(self, model: GenreModel, metrics: dict | None) -> None:
        weights_path, metrics_path = self._paths(model.version)
        self.directory.mkdir(parents=True, exist_ok=True)
        weights_path.write_bytes(model.to_bytes())
        if metrics is not None:
            metrics_path.write_text(json.dumps(metrics, ensure_ascii=False, indent=2), encoding="utf-8")
        with self._lock:
            self._cache[model.version] = model

    def export_b64(self, version: str) -> str:
        return base64.b64encode(self.get(version).to_bytes()).decode("ascii")

    def import_b64(self, version: str, weights_b64: str, metrics: dict | None = None) -> GenreModel:
        model = GenreModel.from_bytes(version, base64.b64decode(weights_b64))
        if model.mean.size != FEATURE_SIZE:
            # A version trained on other features (e.g. v1 on AST probabilities) cannot run here.
            msg = f"Genre model {version} expects {model.mean.size} features, this worker computes {FEATURE_SIZE}."
            raise ValueError(msg)
        self.save(model, metrics)
        return model

    def train(
        self,
        version: str,
        corrections: LabeledFeatures | None = None,
        *,
        regularization: float | None = None,
    ) -> tuple[GenreModel, dict]:
        _validate_version(version)
        c = settings.GENRE_REGULARIZATION if regularization is None else regularization
        model, metrics = train_model(version, self.base_dataset(), corrections, regularization=c)
        metrics["regularization"] = c
        self.save(model, metrics)
        logger.info(
            "Trained genre model %s: accuracy=%s macro_f1=%s", version, metrics["accuracy"], metrics["macro_f1"]
        )
        return model, metrics


registry = GenreModelRegistry(settings.GENRE_MODEL_DIR)
