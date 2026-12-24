"""Audio loading (mono, 16 kHz) and the DSP descriptors the analysis reports: tempo and key."""

from __future__ import annotations

import io
import logging
from dataclasses import dataclass
from pathlib import Path

import av
import librosa
import numpy as np
import soundfile as sf

from app.core.taxonomy import PITCH_CLASSES

logger = logging.getLogger("sortund-ai-pipeline")

SAMPLE_RATE = 16000
# Peak amplitude below which audio is treated as silence (no meaningful features).
SILENCE_PEAK = 1e-4
MAX_ANALYSIS_SECONDS = 30.0
_MAJOR_PROFILE = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
_MINOR_PROFILE = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])


@dataclass
class DspSummary:
    bpm: float | None
    key: str | None
    key_confidence: float


# Signed 16-bit PCM spans -32768..32767.
_PCM16_SCALE = 32768.0


def _decode_with_av(path: str, max_seconds: float) -> tuple[np.ndarray, int]:
    """Decodes formats libsndfile cannot read (AAC in .m4a) with the FFmpeg libraries bundled in PyAV.

    Returns mono float audio at the file's own sample rate. Like the ffmpeg command line that librosa
    used before (through audioread), it decodes to 16-bit PCM, so AAC overshoot above full scale is
    clipped per channel, and then averages the channels, as librosa does: features stay the same.
    """
    chunks: list[np.ndarray] = []
    with av.open(path) as container:
        if not container.streams.audio:
            msg = "Container has no audio stream"
            raise ValueError(msg)
        stream = container.streams.audio[0]
        rate = stream.rate
        if not rate or rate <= 0:
            msg = "Audio stream has an invalid sample rate"
            raise ValueError(msg)
        limit = int(max_seconds * rate)
        layout_name = stream.layout.name if stream.layout else "mono"
        # Planar keeps the channels apart, so they can be averaged like librosa.to_mono.
        resampler = av.AudioResampler(format="s16p", layout=layout_name, rate=rate)
        decoded = 0
        for frame in container.decode(stream):
            for out in resampler.resample(frame):
                samples = out.to_ndarray().astype(np.float32).mean(axis=0) / _PCM16_SCALE
                chunks.append(samples)
                decoded += samples.size
            if decoded >= limit:
                break
    y = np.concatenate(chunks) if chunks else np.zeros(0, dtype=np.float32)
    return y[:limit].astype(np.float32), rate


def load_audio(path: str, max_seconds: float = MAX_ANALYSIS_SECONDS) -> np.ndarray:
    """Loads mono audio at 16 kHz, limited to the first ``max_seconds`` seconds.

    MP3, FLAC, OGG and WAV are read by libsndfile (through librosa); anything else goes through PyAV,
    so the image needs no system ffmpeg.
    """
    if needs_av(path):
        y, rate = _decode_with_av(path, max_seconds)
        y = librosa.resample(y, orig_sr=rate, target_sr=SAMPLE_RATE) if rate != SAMPLE_RATE else y
    else:
        try:
            y, _ = librosa.load(path, sr=SAMPLE_RATE, mono=True, duration=max_seconds)
        except librosa.ParameterError:
            # Float WAVs may contain non-finite samples that librosa rejects before returning.
            info = sf.info(path)
            frames = int(max_seconds * info.samplerate) if info.samplerate else -1
            raw, rate = sf.read(path, frames=frames, dtype="float32", always_2d=False)
            raw = np.nan_to_num(raw, nan=0.0, posinf=0.0, neginf=0.0)
            y = raw.mean(axis=1) if raw.ndim > 1 else raw
            if rate and rate != SAMPLE_RATE:
                y = librosa.resample(y, orig_sr=rate, target_sr=SAMPLE_RATE)
    if not np.isfinite(y).all():
        y = np.nan_to_num(y, nan=0.0, posinf=0.0, neginf=0.0)
    return y.astype(np.float32)


def needs_av(path: str) -> bool:
    """True for files libsndfile cannot open (AAC in .m4a and other FFmpeg-only formats)."""
    if not Path(path).is_file():
        return False  # the regular reader reports the missing file
    try:
        sf.info(path)
    except sf.LibsndfileError:
        return True
    return False


def wav_bytes_via_av(path: str, max_seconds: float) -> bytes:
    """The file as a mono 16-bit WAV (native sample rate), for consumers that read WAV but not AAC."""
    y, rate = _decode_with_av(path, max_seconds)
    buffer = io.BytesIO()
    sf.write(buffer, y, rate, format="WAV", subtype="PCM_16")
    return buffer.getvalue()


def estimate_key(chroma_mean: np.ndarray) -> tuple[str | None, float]:
    """Estimates the musical key with the Krumhansl–Schmuckler algorithm."""
    if not np.any(chroma_mean > 0):
        return None, 0.0
    scores = []
    for shift in range(12):
        rotated = np.roll(chroma_mean, -shift)
        scores.append((np.corrcoef(rotated, _MAJOR_PROFILE)[0, 1], f"{PITCH_CLASSES[shift]} major"))
        scores.append((np.corrcoef(rotated, _MINOR_PROFILE)[0, 1], f"{PITCH_CLASSES[shift]} minor"))
    scores.sort(key=lambda s: s[0], reverse=True)
    best, second = scores[0], scores[1]
    if not np.isfinite(best[0]):
        return None, 0.0
    # Confidence: how clearly the best key beats the runner-up, squashed to 0..1.
    confidence = float(np.clip(best[0], 0, 1) * np.clip((best[0] - second[0]) * 10, 0.2, 1))
    return best[1], round(confidence, 3)


def compute_dsp(y: np.ndarray, sr: int = SAMPLE_RATE) -> DspSummary:
    """Tempo (BPM) and musical key."""
    if y.size < sr // 2 or float(np.max(np.abs(y))) < SILENCE_PEAK:
        return DspSummary(None, None, 0.0)
    onset_env = librosa.onset.onset_strength(y=y, sr=sr)
    tempo = librosa.feature.tempo(onset_envelope=onset_env, sr=sr, aggregate=np.median)
    bpm = float(np.atleast_1d(tempo)[0]) if tempo is not None else 0.0
    key, key_confidence = estimate_key(librosa.feature.chroma_cqt(y=y, sr=sr).mean(axis=1))
    return DspSummary(bpm=round(bpm, 1) if bpm > 0 else None, key=key, key_confidence=key_confidence)


def embedding_from_features(features: np.ndarray, mean: np.ndarray, scale: np.ndarray) -> np.ndarray:
    """L2-normalised, standardised embedding used for "similar tracks" search."""
    z = (features - mean) / np.where(scale == 0, 1.0, scale)
    norm = float(np.linalg.norm(z))
    return (z / norm if norm > 0 else z).astype(np.float32)
