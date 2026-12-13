"""Audio feature extraction shared by inference and genre-model training.

The feature vector consists of:
  * 527 AudioSet class probabilities from the AST tagger, averaged over up to three 10-second windows;
  * 67 classic DSP descriptors (MFCC, chroma, spectral shape, RMS, tempo).

The same function is used to build the training dataset and to analyse user tracks, so the genre
classifier always sees features computed in exactly the same way.
"""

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
AST_WINDOW_SECONDS = 10.24
AST_MAX_FRAMES = 1024
AST_MEAN = -4.2677393
AST_STD = 4.5689974
NUM_AUDIOSET_CLASSES = 527
NUM_DSP_FEATURES = 67
FEATURE_SIZE = NUM_AUDIOSET_CLASSES + NUM_DSP_FEATURES

# Kaldi-style log-mel fbank, the input the AST tagger was trained on (same numbers as the feature
# extractor of the original model, within float rounding): 25 ms frames every 10 ms, 512-point FFT,
# 128 triangular filters spaced on the Kaldi mel scale between 20 Hz and Nyquist.
FBANK_FRAME = 400
FBANK_HOP = 160
FBANK_FFT = 512
FBANK_MELS = 128
FBANK_LOW_HZ = 20.0
PREEMPHASIS = 0.97
MEL_FLOOR = 1.192092955078125e-07  # float32 epsilon, as in Kaldi


def _kaldi_mel(hz: np.ndarray | float) -> np.ndarray:
    return 1127.0 * np.log(1.0 + np.asarray(hz, dtype=np.float64) / 700.0)


def kaldi_mel_filters() -> np.ndarray:
    """Triangular filters (FFT bins x mel bands), triangles built in mel space as Kaldi does."""
    bin_mels = _kaldi_mel(np.linspace(0, SAMPLE_RATE / 2, FBANK_FFT // 2 + 1))
    edges = np.linspace(_kaldi_mel(FBANK_LOW_HZ), _kaldi_mel(SAMPLE_RATE / 2), FBANK_MELS + 2)
    low, centre, high = edges[:-2, None], edges[1:-1, None], edges[2:, None]
    rising = (bin_mels - low) / (centre - low)
    falling = (high - bin_mels) / (high - centre)
    return np.maximum(0.0, np.minimum(rising, falling)).T


_MEL_FILTERS = kaldi_mel_filters()
_WINDOW = np.hanning(FBANK_FRAME)  # symmetric Hann window

# Krumhansl–Schmuckler key profiles.
_MAJOR_PROFILE = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
_MINOR_PROFILE = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])


class FeatureSizeError(RuntimeError):
    def __init__(self, actual: int, expected: int) -> None:
        super().__init__(f"DSP feature vector has {actual} values, expected {expected}")


@dataclass
class DspSummary:
    bpm: float | None
    key: str | None
    key_confidence: float
    rms_mean: float
    vector: np.ndarray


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


def log_mel_fbank(waveform: np.ndarray) -> np.ndarray:
    """Kaldi fbank (frames x 128): DC removal and pre-emphasis per frame, Hann window, power spectrum."""
    n_frames = 1 + (len(waveform) - FBANK_FRAME) // FBANK_HOP if len(waveform) >= FBANK_FRAME else 0
    if n_frames == 0:
        return np.zeros((0, FBANK_MELS), dtype=np.float32)
    index = np.arange(FBANK_FRAME)[None, :] + FBANK_HOP * np.arange(n_frames)[:, None]
    frames = waveform[index].astype(np.float64)
    frames -= frames.mean(axis=1, keepdims=True)
    first = frames[:, :1] * (1.0 - PREEMPHASIS)
    frames = np.concatenate([first, frames[:, 1:] - PREEMPHASIS * frames[:, :-1]], axis=1)
    power = np.abs(np.fft.rfft(frames * _WINDOW, n=FBANK_FFT)) ** 2
    return np.log(np.maximum(power @ _MEL_FILTERS, MEL_FLOOR)).astype(np.float32)


def ast_input_from_waveform(waveform: np.ndarray) -> np.ndarray:
    """Builds the normalised log-mel fbank (1024 x 128) the AST model expects."""
    fbank = log_mel_fbank(np.asarray(waveform, dtype=np.float32).reshape(-1))
    n_frames = fbank.shape[0]
    if n_frames < AST_MAX_FRAMES:
        fbank = np.pad(fbank, ((0, AST_MAX_FRAMES - n_frames), (0, 0)))
    else:
        fbank = fbank[:AST_MAX_FRAMES]
    fbank = (fbank - AST_MEAN) / (AST_STD * 2)
    return fbank.astype(np.float32)


def split_ast_windows(y: np.ndarray, max_windows: int = 3) -> list[np.ndarray]:
    """Splits audio into up to ``max_windows`` non-overlapping 10.24 s windows (at least one)."""
    window = int(AST_WINDOW_SECONDS * SAMPLE_RATE)
    windows = [y[start : start + window] for start in range(0, max(len(y), 1), window)]
    # Drop a short tail window unless it is the only one.
    windows = [w for i, w in enumerate(windows) if i == 0 or len(w) >= window // 2]
    return windows[:max_windows] or [y]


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
    """Computes tempo, key and a fixed-size vector of DSP descriptors."""
    if y.size < sr // 2 or float(np.max(np.abs(y))) < SILENCE_PEAK:
        return DspSummary(None, None, 0.0, 0.0, np.zeros(NUM_DSP_FEATURES, dtype=np.float32))

    mfcc = librosa.feature.mfcc(y=y, sr=sr, n_mfcc=20)
    chroma = librosa.feature.chroma_stft(y=y, sr=sr)
    centroid = librosa.feature.spectral_centroid(y=y, sr=sr)[0]
    bandwidth = librosa.feature.spectral_bandwidth(y=y, sr=sr)[0]
    rolloff = librosa.feature.spectral_rolloff(y=y, sr=sr)[0]
    zcr = librosa.feature.zero_crossing_rate(y)[0]
    rms = librosa.feature.rms(y=y)[0]
    contrast = librosa.feature.spectral_contrast(y=y, sr=sr)

    onset_env = librosa.onset.onset_strength(y=y, sr=sr)
    tempo = librosa.feature.tempo(onset_envelope=onset_env, sr=sr, aggregate=np.median)
    bpm = float(np.atleast_1d(tempo)[0]) if tempo is not None else 0.0

    chroma_cqt = librosa.feature.chroma_cqt(y=y, sr=sr)
    key, key_confidence = estimate_key(chroma_cqt.mean(axis=1))

    vector = np.concatenate(
        [
            mfcc.mean(axis=1),
            mfcc.std(axis=1),
            chroma.mean(axis=1),
            [centroid.mean() / 1000.0, centroid.std() / 1000.0],
            [bandwidth.mean() / 1000.0],
            [rolloff.mean() / 1000.0],
            [zcr.mean()],
            [rms.mean(), rms.std()],
            contrast.mean(axis=1),
            [bpm / 100.0],
        ]
    ).astype(np.float32)
    if vector.shape[0] != NUM_DSP_FEATURES:
        raise FeatureSizeError(vector.shape[0], NUM_DSP_FEATURES)

    return DspSummary(
        bpm=round(bpm, 1) if bpm > 0 else None,
        key=key,
        key_confidence=key_confidence,
        rms_mean=float(rms.mean()),
        vector=vector,
    )


def build_feature_vector(audioset_probs: np.ndarray, dsp: DspSummary) -> np.ndarray:
    return np.concatenate([audioset_probs.astype(np.float32), dsp.vector]).astype(np.float32)


def embedding_from_features(features: np.ndarray, mean: np.ndarray, scale: np.ndarray) -> np.ndarray:
    """L2-normalised, standardised feature vector used for "similar tracks" search."""
    z = (features - mean) / np.where(scale == 0, 1.0, scale)
    norm = float(np.linalg.norm(z))
    return (z / norm if norm > 0 else z).astype(np.float32)
