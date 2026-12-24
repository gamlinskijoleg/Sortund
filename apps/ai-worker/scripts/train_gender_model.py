"""Trains the own voice-gender model (app/ml/gender_model.npz) on the benchmark's dev half.

Only hand-labelled male and female leads of the dev half are used, so the test half stays a fair check.
Prints the 5-fold cross-validated accuracy next to MTG's gender head.

    uv run python -m scripts.train_gender_model
"""

from __future__ import annotations

import os
import tempfile
from pathlib import Path

import numpy as np

from app.core.settings import settings
from app.ml import audio_tags
from app.ml.features import load_audio
from app.ml.gender_model import GenderModel
from scripts.benchmark import LABELS, MUSIC, fragment, read_jsonl, split_of

REGULARIZATION = 0.03  # chosen by cross-validation on the dev half (0.01 to 0.3 within 1.5 points)
FOLDS = 5


def voiced_tracks() -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Voiced embedding, is-female and MTG's female probability of every usable dev track."""
    audio_tags.load(settings.ESSENTIA_MODEL_DIR, settings.ESSENTIA_CACHE_DIR)
    embeddings, female, mtg = [], [], []
    for row in read_jsonl(LABELS):
        if split_of(row["file"]) != "dev" or row["vocal"] not in ("male", "female"):
            continue
        data = fragment(MUSIC / row["file"])
        if data is None:
            continue
        fd, path = tempfile.mkstemp(suffix=Path(row["file"]).suffix)
        os.write(fd, data)
        os.close(fd)
        try:
            output = audio_tags.run_effnet(load_audio(path))
        finally:
            Path(path).unlink()
        voice = audio_tags.voice_per_patch(output)
        if voice.mean() < audio_tags.VOICE_THRESHOLD:
            continue  # the pipeline would call it instrumental and never ask its gender
        embeddings.append(audio_tags.voiced_embedding(output, voice))
        female.append(row["vocal"] == "female")
        mtg.append(audio_tags.mtg_female_probability(output, voice))
    return np.array(embeddings), np.array(female), np.array(mtg)


def pipeline() -> object:
    # sklearn takes ~1 s to import and is needed only here (the app loads the saved weights).
    from sklearn.linear_model import LogisticRegression
    from sklearn.pipeline import make_pipeline
    from sklearn.preprocessing import StandardScaler

    return make_pipeline(StandardScaler(), LogisticRegression(C=REGULARIZATION, max_iter=3000, class_weight="balanced"))


def main() -> None:
    from sklearn.model_selection import StratifiedKFold

    x, y, mtg = voiced_tracks()
    own = np.zeros(len(y))
    for train, test in StratifiedKFold(FOLDS, shuffle=True, random_state=0).split(x, y):
        own[test] = pipeline().fit(x[train], y[train]).predict_proba(x[test])[:, 1]
    for name, p in (("MTG head", mtg), ("own model", own), ("average", (own + mtg) / 2)):
        print(f"{name:10} accuracy {((p >= 0.5) == y).mean():.3f}")  # noqa: PLR2004 - the larger class
    model = pipeline().fit(x, y)
    scaler, clf = model[0], model[1]
    GenderModel(scaler.mean_, scaler.scale_, clf.coef_[0], float(clf.intercept_[0])).save()
    print(f"trained on {len(y)} dev tracks ({int(y.sum())} female)")


if __name__ == "__main__":
    main()
