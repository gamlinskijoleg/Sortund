"""Runs the analysis pipeline on the hand-labelled benchmark (data/benchmark, see its README.md).

Every track goes in as the app sends it: 30 s from the middle of the file, cut by bytes for MP3, the
whole file for M4A. Shazam is asked once per track and the answer is cached in recognition.jsonl, so a
rerun neither waits for Shazam's rate limit nor depends on it; the app's name hint comes from the title
parser's golden set. Two analyses run at a time, as on the server.

    uv run python -m scripts.benchmark --name v3-lyrics [--split dev] [--recognize]
    uv run python -m scripts.score_benchmark v2-baseline v3-lyrics --split dev
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import tempfile
import time
from pathlib import Path
from typing import TextIO

import av

from app.core.utils import is_cover_track
from app.ml.models import load_onnx_models
from app.schemas.analysis import Recognition
from app.services.pipeline import AnalysisOptions, execute_analysis_pipeline
from app.services.shazam import recognize_via_shazam_local

BENCHMARK = Path("data/benchmark")
LABELS = BENCHMARK / "labels.jsonl"
RECOGNITION = BENCHMARK / "recognition.jsonl"
RUNS = BENCHMARK / "runs"
MUSIC = Path(os.environ.get("SORTUND_MUSIC", Path.home() / "Music"))
GOLDEN_NAMES = Path("../frontend/test/fixtures/title-golden.json")

FRAGMENT_SECONDS = 30
MAX_WHOLE_FILE = 12 * 1024 * 1024  # the app sends an M4A whole up to this size
CONCURRENCY = 2
# Shazam throttles one address after a burst; this pace kept it answering for 500 tracks.
RECOGNITION_PAUSE_S = 12
ID3_V24 = 4
ID3_FOOTER_FLAG = 0x10


def split_of(file: str) -> str:
    """Fixed half of the benchmark: tune on dev, report on test."""
    return "dev" if hashlib.sha1(file.encode(), usedforsecurity=False).digest()[0] % 2 == 0 else "test"


def _id3_size(raw: bytes) -> int:
    if raw[:3] != b"ID3":
        return 0
    size = (raw[6] & 0x7F) << 21 | (raw[7] & 0x7F) << 14 | (raw[8] & 0x7F) << 7 | (raw[9] & 0x7F)
    return 10 + size + (10 if raw[3] == ID3_V24 and raw[5] & ID3_FOOTER_FLAG else 0)


def fragment(path: Path) -> bytes | None:
    """The bytes the app uploads (apps/frontend/src/analysis/fragment.ts, middleRange)."""
    raw = path.read_bytes()
    if path.suffix.lower() == ".m4a":
        return raw if len(raw) <= MAX_WHOLE_FILE else None
    start = _id3_size(raw)
    with av.open(str(path)) as container:
        duration_ms = int(container.duration / 1000) if container.duration else 0
    audio = max(0, len(raw) - start)
    if duration_ms <= FRAGMENT_SECONDS * 1000:
        return raw[start:]
    length = min(audio, -(-audio * FRAGMENT_SECONDS * 1000 // duration_ms))
    start += (audio - length) // 2
    return raw[start : start + length]


def read_jsonl(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line] if path.exists() else []


def _temp_copy(data: bytes, suffix: str) -> str:
    fd, path = tempfile.mkstemp(suffix=suffix)
    os.write(fd, data)
    os.close(fd)
    return path


async def recognize_missing(labels: list[dict]) -> None:
    """Fills recognition.jsonl for tracks it lacks. A Shazam error is not cached, only an answer."""
    done = {row["file"] for row in read_jsonl(RECOGNITION)}
    with RECOGNITION.open("a", encoding="utf-8") as out:
        for row in labels:
            if row["file"] in done:
                continue
            recognition = None
            if not is_cover_track(row["file"]):
                path = _temp_copy(fragment(MUSIC / row["file"]) or b"", Path(row["file"]).suffix)
                recognition = await recognize_via_shazam_local(path)
                await asyncio.to_thread(Path(path).unlink)
            payload = recognition.model_dump() if recognition else None
            print(json.dumps({"file": row["file"], "recognition": payload}, ensure_ascii=False), file=out, flush=True)
            await asyncio.sleep(RECOGNITION_PAUSE_S)


async def analyse(row: dict, recognition: dict | None, hint: tuple[str, str] | None) -> dict:
    data = fragment(MUSIC / row["file"])
    if data is None:
        return {"file": row["file"], "error": "no fragment"}
    path = _temp_copy(data, Path(row["file"]).suffix)
    started = time.perf_counter()
    try:
        options = AnalysisOptions(
            recognition=Recognition(**recognition) if recognition else None, skip_recognition=True, name_hint=hint
        )
        result = (await execute_analysis_pipeline(path, row["file"], options)).model_dump()
    except Exception as e:  # noqa: BLE001 - one failing track is a result, not the end of the run
        return {"file": row["file"], "error": f"{type(e).__name__}: {e}"[:300]}
    finally:
        await asyncio.to_thread(Path(path).unlink)
    keep = ("artist", "title", "year", "year_source", "genre", "genre_confidence", "vocal", "vocal_confidence")
    keep += ("language", "lyrics_source", "processing_ms")
    return {
        "file": row["file"],
        **{key: result.get(key) for key in keep},
        "lyrics": bool(result.get("lyrics")),
        "themes": [(t["label"], t["confidence"]) for t in result.get("themes") or []],
        "moods": [m["label"] for m in result.get("moods") or []],
        "instruments": [i["label"] for i in result.get("instruments") or []],
        "wall_s": round(time.perf_counter() - started, 2),
    }


async def run(labels: list[dict], recognition: dict, hints: dict, out_path: Path) -> None:
    done = {row["file"] for row in read_jsonl(out_path)}
    todo = [row for row in labels if row["file"] not in done]
    load_onnx_models()
    gate, lock = asyncio.Semaphore(CONCURRENCY), asyncio.Lock()

    async def one(row: dict, out: TextIO) -> None:
        async with gate:
            result = await analyse(row, recognition[row["file"]], hints.get(row["file"]))
        async with lock:
            print(json.dumps(result, ensure_ascii=False), file=out, flush=True)

    with out_path.open("a", encoding="utf-8") as out:
        await asyncio.gather(*(one(row, out) for row in todo))


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--name", required=True, help="run name: data/benchmark/runs/NAME.jsonl")
    parser.add_argument("--split", choices=("dev", "test", "all"), default="dev")
    parser.add_argument("--recognize", action="store_true", help="ask Shazam for tracks not in the cache first")
    args = parser.parse_args()
    labels = [row for row in read_jsonl(LABELS) if args.split == "all" or split_of(row["file"]) == args.split]
    if args.recognize:
        asyncio.run(recognize_missing(labels))
    recognition = {row["file"]: row["recognition"] for row in read_jsonl(RECOGNITION)}
    missing = [row["file"] for row in labels if row["file"] not in recognition]
    if missing:
        message = f"{len(missing)} tracks have no cached recognition: run with --recognize first"
        raise SystemExit(message)
    names = json.loads(GOLDEN_NAMES.read_text(encoding="utf-8"))
    hints = {g["file"]: (g.get("artist") or "", g.get("title") or "") for g in names}
    RUNS.mkdir(exist_ok=True)
    asyncio.run(run(labels, recognition, hints, RUNS / f"{args.name}.jsonl"))


if __name__ == "__main__":
    main()
