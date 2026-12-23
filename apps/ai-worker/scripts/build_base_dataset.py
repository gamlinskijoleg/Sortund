"""Builds the genre model's base dataset from Discogs-EffNet embeddings (app/ml/genre_models/base_dataset.npz).

Two sources, each with an honest test split (no artist in both parts):
  * GTZAN with the fault-filtered split of Kereliuk, Sturm and Larsen (2015): train + valid lists for
    training, the test list for testing; clips in neither list (repeats, mislabelled) are left out.
  * A labelled music library: genre from the catalogues (Apple Music through Shazam, else Deezer),
    test split by a hash of the artist.
Catalogue categories that are not a sound (soundtrack, anime, "Asian music") and GTZAN's disco are left
out: an audio model cannot learn them.

    uv run python -m scripts.build_base_dataset data/library <gtzan split dir>
"""

from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

import numpy as np

from app.core.genres import genre_of_catalogue
from app.core.settings import settings
from app.ml.genre_model import BASE_DATASET_FILE

GTZAN_GENRES = {"blues", "classical", "country", "hiphop", "jazz", "metal", "pop", "reggae", "rock"}
TEST_SHARE = 5  # one artist in five goes to the test split


def _ids(path: Path) -> set[str]:
    return {line.strip().split("/")[-1] for line in path.read_text(encoding="utf-8").splitlines() if line.strip()}


def gtzan(library: Path, split_dir: Path) -> tuple[list, list, list, list]:
    data = np.load(library / "gtzan_effnet.npz")
    train = _ids(split_dir / "train_filtered.txt") | _ids(split_dir / "valid_filtered.txt")
    test = _ids(split_dir / "test_filtered.txt")
    rows = ([], [], [], [])
    for name, label, emb in zip(data["names"], data["labels"], data["emb"], strict=True):
        if label not in GTZAN_GENRES or (name not in train and name not in test):
            continue
        for column, value in zip(rows, (emb, label, f"gtzan/{name}", "test" if name in test else "train"), strict=True):
            column.append(value)
    return rows


def library_rows(library: Path) -> tuple[list, list, list, list]:
    def read(file: str) -> dict:
        path = library / file
        if not path.exists():
            return {}
        return {r["file"]: r for r in map(json.loads, path.read_text(encoding="utf-8").splitlines()) if r}

    shazam, deezer = read("labels.jsonl"), read("deezer.jsonl")
    features = np.load(library / "features.npz")
    rows = ([], [], [], [])
    for name, emb in zip(features["name"], features["mid_emb"], strict=True):
        sz, dz = shazam.get(name) or {}, deezer.get(name) or {}
        genre = genre_of_catalogue(sz.get("genre")) or genre_of_catalogue((dz.get("genres") or [None])[0])
        artist = sz.get("artist") or dz.get("artist")
        if not genre or not artist:
            continue
        bucket = int(hashlib.sha1(artist.lower().encode(), usedforsecurity=False).hexdigest(), 16) % TEST_SHARE
        for column, value in zip(
            rows, (emb, genre, f"library/{name}", "test" if bucket == 0 else "train"), strict=True
        ):
            column.append(value)
    return rows


def main(library: Path, split_dir: Path) -> None:
    parts = [gtzan(library, split_dir), library_rows(library)]
    features, labels, names, splits = ([v for part in parts for v in part[i]] for i in range(4))
    out = settings.GENRE_MODEL_DIR / BASE_DATASET_FILE
    np.savez_compressed(
        out,
        features=np.asarray(features, dtype=np.float32),
        labels=np.asarray(labels),
        names=np.asarray(names),
        splits=np.asarray(splits),
    )
    counts = {label: labels.count(label) for label in sorted(set(labels))}
    print(f"{len(labels)} samples ({splits.count('test')} test) -> {out}\n{counts}")


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]))
