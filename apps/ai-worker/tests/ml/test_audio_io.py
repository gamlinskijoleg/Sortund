"""Audio decoding without a system ffmpeg."""

from pathlib import Path

import av
import numpy as np
import pytest
import soundfile as sf

from app.ml.features import SAMPLE_RATE, load_audio, needs_av, wav_bytes_via_av

NATIVE_RATE = 44100


def tone(seconds: float, freq: float = 440.0, rate: int = NATIVE_RATE) -> np.ndarray:
    t = np.arange(int(seconds * rate)) / rate
    return (0.5 * np.sin(2 * np.pi * freq * t)).astype(np.float32)


def write_m4a(path: Path, left: np.ndarray, right: np.ndarray, rate: int = NATIVE_RATE) -> None:
    """Stereo AAC in an MP4 container, encoded with the FFmpeg libraries bundled in PyAV."""
    with av.open(str(path), "w", format="mp4") as container:
        stream = container.add_stream("aac", rate=rate, layout="stereo")
        frame_size = 1024
        pcm = np.clip(np.stack([left, right]) * 32768, -32768, 32767).astype(np.int16)
        for start in range(0, pcm.shape[1], frame_size):
            frame = av.AudioFrame.from_ndarray(pcm[:, start : start + frame_size], format="s16p", layout="stereo")
            frame.sample_rate = rate
            for packet in stream.encode(frame):
                container.mux(packet)
        for packet in stream.encode(None):
            container.mux(packet)


def test_wav_goes_through_libsndfile(tmp_path):
    path = tmp_path / "tone.wav"
    sf.write(path, tone(2.0), NATIVE_RATE)
    y = load_audio(str(path), max_seconds=1.0)
    assert y.dtype == np.float32
    assert len(y) == SAMPLE_RATE


def test_m4a_is_decoded_with_pyav_mono_and_resampled(tmp_path):
    path = tmp_path / "tone.m4a"
    left, right = tone(3.0), np.zeros(int(3.0 * NATIVE_RATE), dtype=np.float32)
    write_m4a(path, left, right)
    with pytest.raises(sf.LibsndfileError):
        sf.info(path)

    y = load_audio(str(path), max_seconds=2.0)
    assert y.dtype == np.float32
    assert len(y) == 2 * SAMPLE_RATE
    # Channels are averaged: a 0.5 tone in one channel gives about 0.25.
    middle = y[SAMPLE_RATE // 2 : SAMPLE_RATE]
    assert 0.2 < np.abs(middle).max() < 0.3


def test_m4a_becomes_wav_that_libsndfile_reads(tmp_path):
    path = tmp_path / "tone.m4a"
    write_m4a(path, tone(1.0), tone(1.0))
    assert needs_av(str(path))
    wav = tmp_path / "tone.wav"
    wav.write_bytes(wav_bytes_via_av(str(path), max_seconds=10.0))
    info = sf.info(wav)
    assert (info.samplerate, info.channels, info.subtype) == (NATIVE_RATE, 1, "PCM_16")
    assert not needs_av(str(wav))


def test_missing_file_is_left_to_the_regular_reader(tmp_path):
    assert not needs_av(str(tmp_path / "missing.mp3"))


def test_non_finite_samples_become_silence(tmp_path):
    path = tmp_path / "nan.wav"
    samples = np.array([0.0, float("nan"), 0.5] * 2000, dtype=np.float32)
    sf.write(str(path), samples, SAMPLE_RATE, subtype="FLOAT")
    assert np.isfinite(load_audio(str(path))).all()
