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


ARTIST_SEPARATORS = re.compile(r",|&|;|/|\s+(?:feat\.?|ft\.?|x|with)\s+", re.IGNORECASE)


def name_key(value: str | None) -> str:
    """Case- and punctuation-insensitive form of a name, to compare names."""
    return re.sub(r"[\W_]+", "", (value or "").casefold())


def same_artist(wanted: str, found: str) -> bool:
    """Same artist, or one of the credited artists ("Ado, Vaundy", "A feat. B")."""
    target = name_key(wanted)
    if not target:
        return False
    if name_key(found) == target:
        return True
    return any(name_key(part) == target for part in ARTIST_SEPARATORS.split(found or ""))


# Version notes and featured artists in a title: "(Remastered 2009)", "[LP Version]", "feat. X".
_TITLE_NOTES = re.compile(r"\s*[\(\[][^\)\]]*[\)\]]|\s+(?:feat\.?|ft\.?)\s.*$", re.IGNORECASE)


def plain_title(title: str) -> str:
    """'Seek & Destroy (Remastered)' -> 'Seek & Destroy': the song's own name, as catalogues index it."""
    return _TITLE_NOTES.sub("", title).strip() or title


# Ukrainian letters -> Latin, loosely: only to tell that "Skryabin" is "Скрябін", never to display.
_TO_LATIN = str.maketrans(
    {
        "а": "a",
        "б": "b",
        "в": "v",
        "г": "h",
        "ґ": "g",
        "д": "d",
        "е": "e",
        "є": "ie",
        "ж": "zh",
        "з": "z",
        "и": "y",
        "і": "i",
        "ї": "i",
        "й": "i",
        "к": "k",
        "л": "l",
        "м": "m",
        "н": "n",
        "о": "o",
        "п": "p",
        "р": "r",
        "с": "s",
        "т": "t",
        "у": "u",
        "ф": "f",
        "х": "kh",
        "ц": "ts",
        "ч": "ch",
        "ш": "sh",
        "щ": "shch",
        "ь": "",
        "ю": "iu",
        "я": "ia",
        "ы": "y",
        "э": "e",
        "ё": "e",
        "ъ": "",
    }
)
_CYRILLIC = re.compile(r"[\u0400-\u04ff]")


def _sound_skeleton(name: str) -> str:
    """Spelling-independent form of a name: transliterated, letters that systems swap merged."""
    latin = re.sub(r"[^a-z0-9]", "", name.casefold().translate(_TO_LATIN))
    for spelling, sound in (("kh", "h"), ("j", "i"), ("y", "i"), ("g", "h"), ("w", "v")):
        latin = latin.replace(spelling, sound)
    return re.sub(r"(.)\1+", r"\1", latin)


def original_script(catalogue: str, own: str) -> str:
    """``own`` when it is the Cyrillic original of the catalogue's transliteration ("Скрябін" for
    Shazam's "Skryabin"), else ``catalogue``."""
    if not own or not _CYRILLIC.search(own) or _CYRILLIC.search(catalogue):
        return catalogue
    skeleton = _sound_skeleton(catalogue)
    return own if skeleton and skeleton == _sound_skeleton(own) else catalogue


_DATE_YEAR_RE = re.compile(r"(?:19|20)\d{2}")


def year_of_date(value: str | None) -> int | None:
    """Year of a catalogue date ("1985", "1985-06-01"); None for a missing or placeholder one ("0000-00-00")."""
    match = _DATE_YEAR_RE.match(value or "")
    return int(match.group(0)) if match else None
