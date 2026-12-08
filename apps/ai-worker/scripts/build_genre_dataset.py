"""Builds the feature dataset for the genre classifier from a GTZAN-style folder.

Usage (from apps/ai-worker):
    uv run python -m scripts.build_genre_dataset --source data/genres --out app/ml/genre_models/base_dataset.npz

The source folder must contain one sub-folder per genre with audio files inside
(GTZAN: https://huggingface.co/datasets/marsyas/gtzan).
"""

from __future__ import annotations

import argparse
import time
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

import numpy as np
import onnxruntime as ort

from app.ml.features import ast_input_from_waveform, build_feature_vector, compute_dsp, load_audio, split_ast_windows

AUDIO_EXTENSIONS = (".wav", ".mp3", ".flac", ".ogg", ".m4a", ".au")
PROGRESS_EVERY = 50

# One ONNX session per worker process, created by the pool initializer.
_worker_sessions: dict[str, ort.InferenceSession] = {}


def _init_worker(model_path: str) -> None:
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 2
    opts.inter_op_num_threads = 1
    _worker_sessions["audio"] = ort.InferenceSession(model_path, sess_options=opts, providers=["CPUExecutionProvider"])


def _extract(path: Path) -> np.ndarray | None:
    try:
        y = load_audio(str(path))
        windows = np.stack([ast_input_from_waveform(w) for w in split_ast_windows(y)])
        logits = _worker_sessions["audio"].run(None, {"input_values": windows})[0]
        probs = (1 / (1 + np.exp(-logits))).mean(axis=0)
        return build_feature_vector(probs, compute_dsp(y))
    except Exception as e:  # noqa: BLE001 — corrupted files exist in GTZAN (e.g. jazz.00054); skip and go on
        print(f"skip {path}: {e}", flush=True)
        return None


def collect_files(source: Path) -> list[tuple[Path, str]]:
    return [
        (file, genre_dir.name)
        for genre_dir in sorted(source.iterdir())
        if genre_dir.is_dir()
        for file in sorted(genre_dir.iterdir())
        if file.name.lower().endswith(AUDIO_EXTENSIONS)
    ]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=Path, default=Path("data/genres"))
    parser.add_argument("--out", type=Path, default=Path("app/ml/genre_models/base_dataset.npz"))
    parser.add_argument("--model", default="app/ml/model/audio_tagger/model.onnx")
    parser.add_argument("--workers", type=int, default=4)
    args = parser.parse_args()

    files = collect_files(args.source)
    print(f"{len(files)} files found", flush=True)
    features, labels, names = [], [], []
    started = time.time()

    with ProcessPoolExecutor(max_workers=args.workers, initializer=_init_worker, initargs=(args.model,)) as pool:
        futures = {pool.submit(_extract, path): (path, genre) for path, genre in files}
        for done, future in enumerate(as_completed(futures), start=1):
            path, genre = futures[future]
            vector = future.result()
            if vector is not None:
                features.append(vector)
                labels.append(genre)
                names.append(path.name)
            if done % PROGRESS_EVERY == 0:
                print(f"{done}/{len(files)} in {time.time() - started:.0f}s", flush=True)

    order = np.argsort(names)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(
        args.out,
        features=np.asarray(features, dtype=np.float32)[order],
        labels=np.asarray(labels)[order],
        names=np.asarray(names)[order],
    )
    print(f"saved {len(features)} samples to {args.out} in {time.time() - started:.0f}s", flush=True)


if __name__ == "__main__":
    main()
