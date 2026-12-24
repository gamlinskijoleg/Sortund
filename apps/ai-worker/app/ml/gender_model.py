"""The own voice-gender model: logistic regression on the Discogs-EffNet embedding of the voiced patches.

MTG's gender head alone named the right gender on 83 % of the hand-labelled library tracks; averaged
with this model, on 87 % (5-fold cross-validation on the benchmark's dev half). Trained by
``scripts/train_gender_model.py``; the file is small enough to keep in git.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from pathlib import Path

import numpy as np

logger = logging.getLogger("sortund-ai-pipeline")

MODEL_FILE = Path(__file__).resolve().parent / "gender_model.npz"


@dataclass
class GenderModel:
    mean: np.ndarray
    scale: np.ndarray
    coef: np.ndarray
    intercept: float

    def female_probability(self, embedding: np.ndarray) -> float:
        z = float(((embedding - self.mean) / self.scale) @ self.coef + self.intercept)
        return float(1 / (1 + np.exp(-z)))

    def save(self, path: Path = MODEL_FILE) -> None:
        np.savez(path, mean=self.mean, scale=self.scale, coef=self.coef, intercept=np.array(self.intercept))


def load(path: Path = MODEL_FILE) -> GenderModel | None:
    """The trained model, or None (with a warning) when the file is missing: MTG's head then decides alone."""
    if not path.exists():
        logger.warning("No voice-gender model at %s; using the MTG gender head alone", path)
        return None
    with np.load(path) as data:
        return GenderModel(data["mean"], data["scale"], data["coef"], float(data["intercept"]))
