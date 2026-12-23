"""Labels a local music library through Deezer (genre) and LRCLIB (vocals, lyrics language).

Deezer's public API needs no key and allows 50 requests per 5 s, so a library of a thousand files is
labelled in minutes (Shazam throttles bursts). The file name, cleaned of uploader noise ("Official
Video", "[HD]", "lyrics"), is the search query; the album's genres are the label.

    uv run python -m scripts.label_library_deezer "D:/Users/Oleg/Music" data/library/deezer.jsonl
"""

from __future__ import annotations

import asyncio
import json
import re
import sys
from pathlib import Path

import aiohttp

from app.services.lyrics import detect_text_language, fetch_lyrics_lrclib

AUDIO_SUFFIXES = {".mp3", ".m4a", ".flac", ".ogg", ".wav", ".opus"}
PARALLEL = 4
QUOTA_EXCEEDED = 4  # Deezer's error code for too many requests
NOISE = re.compile(
    r"[\(\[][^\)\]]*(official|video|audio|lyric|visuali[sz]er|hd|4k|mv|clip|live|remaster)[^\)\]]*[\)\]]"
    r"|\b(official (music )?video|lyrics?|hd|hq)\b",
    re.IGNORECASE,
)


def query_of(filename: str) -> str:
    """'ACDC - Back In Black (Official Video).mp3' -> 'ACDC - Back In Black'."""
    stem = Path(filename).stem.replace("_", " ").replace("@", "")
    stem = re.sub(r"^\d{1,3}[.)]\s+", "", stem)  # "01. Title"
    return re.sub(r"\s+", " ", NOISE.sub(" ", stem)).strip(" -")


async def _get(session: aiohttp.ClientSession, url: str, params: dict | None = None) -> dict:
    for _ in range(3):
        async with session.get(url, params=params) as response:
            data = await response.json(content_type=None)
        if isinstance(data, dict) and (data.get("error") or {}).get("code") == QUOTA_EXCEEDED:
            await asyncio.sleep(5)
            continue
        return data if isinstance(data, dict) else {}
    return {}


async def label(session: aiohttp.ClientSession, path: Path) -> dict:
    query = query_of(path.name)
    row: dict = {"file": path.name, "query": query}
    found = (await _get(session, "https://api.deezer.com/search", {"q": query, "limit": "1"})).get("data") or []
    if not found:
        return row
    track = found[0]
    album = await _get(session, f"https://api.deezer.com/album/{track['album']['id']}")
    row.update(
        artist=track["artist"]["name"],
        title=track["title"],
        genres=[g["name"] for g in (album.get("genres") or {}).get("data", [])],
    )
    lyrics = await fetch_lyrics_lrclib(row["artist"], row["title"])
    if lyrics is not None:
        row["instrumental"] = lyrics.text == ""
        if lyrics.text:
            row["lyrics_language"] = detect_text_language(lyrics.text)[0]
    return row


def files_to_label(source: Path, output: Path) -> list[Path]:
    output.parent.mkdir(parents=True, exist_ok=True)
    done = set()
    if output.exists():
        done = {json.loads(line)["file"] for line in output.read_text(encoding="utf-8").splitlines() if line}
    return sorted(p for p in source.rglob("*") if p.suffix.lower() in AUDIO_SUFFIXES and p.name not in done)


async def main(files: list[Path], output: Path) -> None:
    queue: asyncio.Queue[Path] = asyncio.Queue()
    for path in files:
        queue.put_nowait(path)
    timeout = aiohttp.ClientTimeout(total=20)
    async with aiohttp.ClientSession(timeout=timeout) as session:
        with output.open("a", encoding="utf-8") as out:

            async def worker() -> None:
                while not queue.empty():
                    path = queue.get_nowait()
                    try:
                        row = await label(session, path)
                    except (aiohttp.ClientError, TimeoutError, KeyError) as e:
                        row = {"file": path.name, "error": str(e) or type(e).__name__}
                    out.write(json.dumps(row, ensure_ascii=False) + "\n")
                    out.flush()
                    print(f"{path.name} -> {row.get('artist')} - {row.get('title')} {row.get('genres')}", flush=True)
                    await asyncio.sleep(0.5)

            await asyncio.gather(*(worker() for _ in range(PARALLEL)))


if __name__ == "__main__":
    asyncio.run(main(files_to_label(Path(sys.argv[1]), Path(sys.argv[2])), Path(sys.argv[2])))
