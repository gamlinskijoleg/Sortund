"""Model outputs for every file of a music library, for offline evaluation and training.

For two 30-second fragments of each track (the first 30 s, which the app sent before, and 30 s from
the middle) it stores the Discogs-EffNet style activations and embedding and the voice probability.
With ``--baseline N`` it also runs the previous pipeline (AST AudioSet probabilities and the v1 genre
scores) on a random sample of N tracks, so old and new can be compared on the same files.
Every track is cached on its own, so a stopped run goes on where it stopped.

    uv run python -m scripts.extract_library_features "D:/Users/Oleg/Music" data/library/features.npz [--baseline 250]
"""

from __future__ import annotations

import hashlib
import random
import sys
from concurrent.futures import ProcessPoolExecutor
from functools import partial
from pathlib import Path

import librosa
import numpy as np
import onnxruntime as ort

from app.ml.effnet import SAMPLE_RATE, Effnet, mel_spectrogram, patches
from app.ml.features import build_feature_vector, compute_dsp
from app.ml.genre_model import registry
from app.ml.models import audioset_probabilities, load_onnx_models

AUDIO_SUFFIXES = {".mp3", ".m4a", ".flac", ".ogg", ".wav", ".opus"}
SEGMENT_SECONDS = 30.0
ESSENTIA_DIR = Path("data/essentia")
CACHE_DIR = Path("data/library/cache")


class _Models:
    effnet: Effnet
    voice: ort.InferenceSession


def _init(*, baseline: bool) -> None:
    if baseline:
        load_onnx_models()
    _Models.effnet = Effnet(ESSENTIA_DIR)
    _Models.voice = ort.InferenceSession(str(ESSENTIA_DIR / "voice_instrumental-discogs-effnet-1.onnx"))


def _effnet(y: np.ndarray) -> tuple[np.ndarray, np.ndarray, float]:
    """Style activations, embedding (patch means) and P(voice) averaged over the patches."""
    activations, embeddings = _Models.effnet.session.run(
        ["activations", "embeddings"], {"melspectrogram": patches(mel_spectrogram(y))}
    )
    voice = _Models.voice.run(None, {"embeddings": embeddings})[0][:, 1].mean()
    return activations.mean(axis=0), embeddings.mean(axis=0), float(voice)


def _cache_file(path: str, *, baseline: bool) -> Path:
    key = hashlib.sha1(path.encode(), usedforsecurity=False).hexdigest()[:16]
    return CACHE_DIR / f"{key}{'-baseline' if baseline else ''}.npz"


def _features(job: tuple[str, bool]) -> dict | None:
    path, baseline = job
    cached = _cache_file(path, baseline=baseline)
    if cached.exists():
        with np.load(cached) as data:
            return {key: data[key] for key in data.files}
    try:
        duration = librosa.get_duration(path=path)
        first, _ = librosa.load(path, sr=SAMPLE_RATE, mono=True, duration=SEGMENT_SECONDS, res_type="soxr_mq")
        offset = max(0.0, duration / 2 - SEGMENT_SECONDS / 2)
        middle, _ = librosa.load(
            path, sr=SAMPLE_RATE, mono=True, offset=offset, duration=SEGMENT_SECONDS, res_type="soxr_mq"
        )
    except Exception as e:  # noqa: BLE001 - skip unreadable files
        print(f"skip {Path(path).name}: {e}", flush=True)
        return None
    first_styles, first_emb, first_voice = _effnet(first)
    mid_styles, mid_emb, mid_voice = _effnet(middle)
    row = {
        "name": Path(path).name,
        "duration": duration,
        "first_styles": first_styles,
        "first_emb": first_emb,
        "first_voice": first_voice,
        "mid_styles": mid_styles,
        "mid_emb": mid_emb,
        "mid_voice": mid_voice,
    }
    if baseline:
        probs = audioset_probabilities(first)
        v1 = registry.get("v1").predict(build_feature_vector(probs, compute_dsp(first)))
        row["ast_probs"] = probs
        row["v1_scores"] = np.array([v1[label] for label in sorted(v1)], dtype=np.float32)
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    np.savez(cached, **row)
    return row


def main(source: Path, output: Path, baseline: int) -> None:
    files = sorted(str(p) for p in source.rglob("*") if p.suffix.lower() in AUDIO_SUFFIXES)
    if baseline:
        files = random.Random(42).sample(files, min(baseline, len(files)))  # noqa: S311 - a reproducible sample
    rows = []
    with ProcessPoolExecutor(max_workers=2, initializer=partial(_init, baseline=bool(baseline))) as pool:
        for i, row in enumerate(pool.map(_features, [(f, bool(baseline)) for f in files], chunksize=4), 1):
            if row:
                rows.append(row)
            if i % 25 == 0:
                print(f"{i}/{len(files)}", flush=True)
    output.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(output, **{key: np.stack([np.asarray(r[key]) for r in rows]) for key in rows[0]})
    print(f"saved {len(rows)} tracks to {output}")


if __name__ == "__main__":
    sample = int(sys.argv[sys.argv.index("--baseline") + 1]) if "--baseline" in sys.argv else 0
    main(Path(sys.argv[1]), Path(sys.argv[2]), sample)
