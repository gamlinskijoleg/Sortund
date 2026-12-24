"""Discogs-EffNet (MTG, Essentia models): 400 Discogs music styles and a 1280-d embedding per track.

The model takes 128-frame patches of the mel spectrogram that Essentia's TensorflowInputMusiCNN
computes; ``mel_spectrogram`` reproduces it in NumPy (checked against Essentia: largest difference
3e-4 in log-mel, 1e-5 in the model outputs), so the worker needs onnxruntime only.
Models: https://essentia.upf.edu/models/ (CC BY-NC-SA 4.0).
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from functools import cache
from pathlib import Path

import librosa
import numpy as np
import onnxruntime as ort

SAMPLE_RATE = 16000
FRAME = 512
HOP = 256
MEL_BANDS = 96
PATCH_FRAMES = 128
# 62 frames between patches: about one prediction per second, as in Essentia.
PATCH_HOP = 62
EMBEDDING_SIZE = 1280

MODEL_FILE = "discogs-effnet-bsdynamic-1.onnx"
METADATA_FILE = "discogs-effnet-bsdynamic-1.json"


@cache
def _mel_filters() -> np.ndarray:
    return librosa.filters.mel(
        sr=SAMPLE_RATE, n_fft=FRAME, n_mels=MEL_BANDS, fmin=0, fmax=SAMPLE_RATE / 2, norm="slaney"
    )


def mel_spectrogram(y: np.ndarray) -> np.ndarray:
    """log10(1 + 10000 * mel power) of centred 512-sample Hann frames every 256 samples, (frames, 96)."""
    padded = np.pad(np.asarray(y, dtype=np.float64), (FRAME // 2, FRAME // 2))
    count = max(0, 1 + (len(padded) - FRAME) // HOP)
    frames = np.lib.stride_tricks.sliding_window_view(padded, FRAME)[::HOP][:count]
    power = np.abs(np.fft.rfft(frames * np.hanning(FRAME), axis=1)) ** 2
    return np.log10(1 + 10000 * (power @ _mel_filters().T)).astype(np.float32)


def patches(mel: np.ndarray) -> np.ndarray:
    """128-frame patches every 62 frames; audio shorter than one patch is padded with silence."""
    if len(mel) < PATCH_FRAMES:
        mel = np.pad(mel, ((0, PATCH_FRAMES - len(mel)), (0, 0)))
    return np.stack([mel[s : s + PATCH_FRAMES] for s in range(0, len(mel) - PATCH_FRAMES + 1, PATCH_HOP)])


@dataclass
class EffnetOutput:
    """Outputs per patch (about one per second) and their track-level means."""

    patch_styles: np.ndarray
    patch_embeddings: np.ndarray

    @property
    def styles(self) -> np.ndarray:
        """Activations of the 400 Discogs styles."""
        return self.patch_styles.mean(axis=0)

    @property
    def embedding(self) -> np.ndarray:
        return self.patch_embeddings.mean(axis=0)


def _session(path: Path) -> ort.InferenceSession:
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    return ort.InferenceSession(str(path), sess_options=options, providers=["CPUExecutionProvider"])


class Effnet:
    def __init__(self, model_dir: Path) -> None:
        self.session = _session(model_dir / MODEL_FILE)
        metadata = json.loads((model_dir / METADATA_FILE).read_text(encoding="utf-8"))
        self.styles: list[str] = metadata["classes"]

    def run(self, y: np.ndarray) -> EffnetOutput:
        """``y``: mono audio at 16 kHz."""
        activations, embeddings = self.session.run(
            ["activations", "embeddings"], {"melspectrogram": patches(mel_spectrogram(y))}
        )
        return EffnetOutput(patch_styles=activations, patch_embeddings=embeddings)


class Head:
    """A classifier trained by MTG on Discogs-EffNet patch embeddings (voice, mood, instruments...)."""

    def __init__(self, model_dir: Path, name: str) -> None:
        self.session = _session(model_dir / f"{name}.onnx")
        metadata = json.loads((model_dir / f"{name}.json").read_text(encoding="utf-8"))
        self.classes: list[str] = metadata["classes"]
        self.input = self.session.get_inputs()[0].name

    def patch_probs(self, output: EffnetOutput) -> np.ndarray:
        """Class probabilities per patch: ``(patches, classes)``."""
        return self.session.run(None, {self.input: output.patch_embeddings})[0]

    def predict(self, output: EffnetOutput) -> dict[str, float]:
        """Class probabilities averaged over the patches."""
        probs = self.patch_probs(output).mean(axis=0)
        return {label: float(p) for label, p in zip(self.classes, probs, strict=True)}
