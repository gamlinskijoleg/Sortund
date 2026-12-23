"""Labels a local music library for evaluation: what the catalogues say about every file.

For each audio file: Shazam recognition (artist, title, Apple Music genre, ISRC) and LRCLIB (lyrics,
instrumental flag, language of the lyrics). Results go to one JSON line per file; files already in
the output are skipped, so the script can be stopped and run again.

    uv run python -m scripts.label_library "D:/Users/Oleg/Music" data/library/labels.jsonl
"""

from __future__ import annotations

import asyncio
import io
import json
import sys
from pathlib import Path

import librosa
import soundfile as sf
from shazamio import Shazam

from app.services.lyrics import detect_text_language, fetch_lyrics_lrclib

AUDIO_SUFFIXES = {".mp3", ".m4a", ".flac", ".ogg", ".wav", ".opus"}
# The unofficial Shazam endpoint throttles bursts: one request at a time, a pause between them.
PAUSE_SECONDS = 4.0
THROTTLED_PAUSE_SECONDS = 120.0
SEGMENT_SECONDS = 30.0


def middle_segment_wav(path: Path) -> bytes:
    """30 s from the middle of the track as WAV: Shazam does not need (or want to decode) the whole file."""
    duration = librosa.get_duration(path=str(path))
    offset = max(0.0, duration / 2 - SEGMENT_SECONDS / 2)
    y, sr = librosa.load(str(path), sr=16000, mono=True, offset=offset, duration=SEGMENT_SECONDS)
    buffer = io.BytesIO()
    sf.write(buffer, y, sr, format="WAV")
    return buffer.getvalue()


async def label(shazam: Shazam, path: Path) -> dict:
    row: dict = {"file": path.name}
    try:
        wav = await asyncio.to_thread(middle_segment_wav, path)
        track = (await asyncio.wait_for(shazam.recognize(wav), 60)).get("track") or {}
    except Exception as e:  # noqa: BLE001 - one unreadable file must not stop the run
        row["error"] = f"shazam: {e}"
        return row
    if not track:
        return row
    row.update(
        artist=track.get("subtitle"),
        title=track.get("title"),
        genre=(track.get("genres") or {}).get("primary"),
        isrc=track.get("isrc"),
    )
    lyrics = await fetch_lyrics_lrclib(row["artist"] or "", row["title"] or "")
    if lyrics is not None:
        row["instrumental"] = lyrics.text == ""
        if lyrics.text:
            row["lyrics_language"] = detect_text_language(lyrics.text)[0]
    return row


def files_to_label(source: Path, output: Path) -> list[Path]:
    """Audio files under ``source`` that ``output`` has no line for yet."""
    output.parent.mkdir(parents=True, exist_ok=True)
    done = set()
    if output.exists():
        done = {json.loads(line)["file"] for line in output.read_text(encoding="utf-8").splitlines() if line}
    return sorted(p for p in source.rglob("*") if p.suffix.lower() in AUDIO_SUFFIXES and p.name not in done)


async def main(files: list[Path], output: Path) -> None:
    shazam = Shazam()
    with output.open("a", encoding="utf-8") as out:
        for i, path in enumerate(files, 1):
            row = await label(shazam, path)
            if "error" in row:
                # Throttled (or the network is down): wait, then try this file once more.
                await asyncio.sleep(THROTTLED_PAUSE_SECONDS)
                row = await label(shazam, path)
            out.write(json.dumps(row, ensure_ascii=False) + "\n")
            out.flush()
            print(
                f"{i}/{len(files)} {path.name} -> {row.get('artist')} - {row.get('title')} [{row.get('genre')}]",
                flush=True,
            )
            await asyncio.sleep(PAUSE_SECONDS)


if __name__ == "__main__":
    asyncio.run(main(files_to_label(Path(sys.argv[1]), Path(sys.argv[2])), Path(sys.argv[2])))
