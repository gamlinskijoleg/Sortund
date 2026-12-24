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


# Version notes and featured artists in a title: "(Remastered 2009)", "[LP Version]", "feat. X".
_TITLE_NOTES = re.compile(r"\s*[\(\[][^\)\]]*[\)\]]|\s+(?:feat\.?|ft\.?)\s.*$", re.IGNORECASE)


def plain_title(title: str) -> str:
    """'Seek & Destroy (Remastered)' -> 'Seek & Destroy': the song's own name, as catalogues index it."""
    return _TITLE_NOTES.sub("", title).strip() or title


_DATE_YEAR_RE = re.compile(r"(?:19|20)\d{2}")


def year_of_date(value: str | None) -> int | None:
    """Year of a catalogue date ("1985", "1985-06-01"); None for a missing or placeholder one ("0000-00-00")."""
    match = _DATE_YEAR_RE.match(value or "")
    return int(match.group(0)) if match else None
