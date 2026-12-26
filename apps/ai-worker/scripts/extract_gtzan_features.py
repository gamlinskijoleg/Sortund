"""Discogs-EffNet embeddings of GTZAN (data/genres/<genre>/*.wav) for scripts.build_base_dataset.

uv run python -m scripts.extract_gtzan_features data/genres data/library/gtzan_effnet.npz
"""

import sys
from pathlib import Path

import librosa
import numpy as np

from app.ml.effnet import SAMPLE_RATE, Effnet
from app.ml.models import ESSENTIA_DIR, download_models


def main(source: Path, output: Path) -> None:
    effnet = Effnet(download_models() / ESSENTIA_DIR)
    names, labels, embeddings = [], [], []
    # Copies unpacked on a Mac also hold "._name.wav" resource files.
    for path in sorted(p for p in source.rglob("*.wav") if not p.name.startswith("._")):
        try:
            y, _ = librosa.load(str(path), sr=SAMPLE_RATE, mono=True)
        except Exception as e:  # noqa: BLE001 - GTZAN holds one unreadable clip (jazz.00054)
            print(f"skip {path.name}: {e}", flush=True)
            continue
        names.append(path.name)
        labels.append(path.parent.name)
        embeddings.append(effnet.run(y).embedding)
    output.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(output, names=np.array(names), labels=np.array(labels), emb=np.array(embeddings))
    print(f"{len(names)} clips -> {output}")


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]))
