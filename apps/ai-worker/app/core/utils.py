"""Helpers for artist names, titles and file names shared by the metadata services."""

import re
from pathlib import Path

# Placeholder artist of tracks that neither Shazam nor the app could name.
UNKNOWN_ARTIST = "Unknown Artist"

COVER_PATTERN = re.compile(r"\b(cover|кавер)\b", flags=re.IGNORECASE)
YEAR_PATTERN = re.compile(r"\b(19\d{2}|20\d{2})\b")


def is_known_artist(artist: str | None) -> bool:
    """Whether the artist is worth a catalogue search (not empty, not the placeholder)."""
    return bool(artist) and artist != UNKNOWN_ARTIST


def is_cover_track(filename: str) -> bool:
    """Checks if the filename implies the track is a cover."""
    return bool(COVER_PATTERN.search(Path(filename).stem))


def extract_year_from_filename(filename: str) -> int | None:
    """Extracts the year from the filename (1900-2099) as fallback."""
    match = YEAR_PATTERN.search(filename)
    return int(match.group(1)) if match else None


_BRACKETED_RE = re.compile(r"\(.*?\)|\[.*?\]")


def search_title(title: str) -> str:
    """Title for catalogue searches: drops "(Live)", "[Remastered]" and a " - suffix".

    Falls back to the original title when nothing is left.
    """
    return _BRACKETED_RE.sub("", title).strip().split(" - ")[0].strip() or title
