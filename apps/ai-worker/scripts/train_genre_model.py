"""Trains a genre-model version on the base dataset and stores it in the model directory.

Usage (from apps/ai-worker):
    uv run python -m scripts.train_genre_model --version v2 --tune
"""

from __future__ import annotations

import argparse
import json

import numpy as np

from app.ml.genre_model import LabeledFeatures, registry, split_indices, train_model


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--version", default="v1")
    parser.add_argument("--tune", action="store_true", help="Pick the regularisation strength by validation")
    args = parser.parse_args()

    base = registry.base_dataset()
    regularization = 0.01

    if args.tune:
        # Validation split carved out of the training part only — the test split stays untouched.
        train_idx, _ = split_indices(base)
        train_part = LabeledFeatures(base.features[train_idx], [base.labels[i] for i in train_idx])
        best = (-1.0, regularization)
        for c in [0.003, 0.01, 0.03, 0.1, 0.3, 1.0]:
            _, m = train_model("tune", train_part, regularization=c)
            print(f"C={c}: val accuracy={m['accuracy']} macro_f1={m['macro_f1']}")
            if m["macro_f1"] > best[0]:
                best = (m["macro_f1"], c)
        regularization = best[1]
        print(f"chosen C={regularization}")

    model, metrics = train_model(args.version, base, regularization=regularization)
    metrics["regularization"] = regularization
    registry.save(model, metrics)
    printable = {k: v for k, v in metrics.items() if k != "confusion_matrix"}
    print(json.dumps(printable, indent=2))
    print("confusion matrix (rows = true, cols = predicted):", metrics["labels"])
    for label, row in zip(metrics["labels"], metrics["confusion_matrix"], strict=True):
        print(f"{label:>10} {np.asarray(row)}")


if __name__ == "__main__":
    main()
