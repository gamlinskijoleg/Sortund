import re
from pathlib import Path

UNDERSCORE_DASH_PATTERN = re.compile(r"_+-_+")
UNDERSCORE_PATTERN = re.compile(r"_+")
COVER_PATTERN = re.compile(
    r"\b(cover|кавер)\b",
    flags=re.IGNORECASE,
)
COVER_MATCH_PATTERN = re.compile(
    r"^(.*?)\s+(?:ukr\s+)?cover\s+by\s+(.*)$",
    flags=re.IGNORECASE,
)
OST_PATTERN = re.compile(
    r"(?:opening|op|ending|ed|ost|soundtrack).*$",
    flags=re.IGNORECASE,
)
BRACKET_START_PATTERN = re.compile(r"^[【\[\(\s「『＂]")
BRACKET_EXTRACT_PATTERN = re.compile(r"^[【\[\(\s「『＂]+(.*?)[\】\]\)」』＂]+\s*(.*)$")
STRIP_START_PATTERN = re.compile(r"^[_\-\–\—\s]+")
STRIP_END_PATTERN = re.compile(r"[_\-\–\—\s]+$")
YEAR_PATTERN = re.compile(r"\b(19\d{2}|20\d{2})\b")

WHITESPACE_RE = re.compile(r"\s+")
TRIM_RE = re.compile(r"^[\s\-_–—\|]+|[\s\-_–—\|]+$")

METADATA_RE = re.compile(
    r"X2Download\.app\s*-\s*|Y2meta\.app\s*-\s*|"
    r"\(\d+\s*kbps\)|"
    r"[\(\[\{].*?(?:official|video|audio|clip|кліп|відео|version|remix|edit|prod|soundtrack|lyrics|amv|op|ed|opening|ending).*?[\)\]\}]|"
    r"\b(?:official|fanmade|fan\s+made|hq|hd|4k|audio|video|clip|кліп|відео|українською|кавер|ukr\s+cover|ua\s+cover|amv|op|ed|opening|ending|full|lyrics)\b",
    flags=re.IGNORECASE,
)

EMOJI_PATTERN = re.compile(
    r"[\U00010000-\U0010ffff]",
    flags=re.UNICODE,
)


def clean_trash_name_from_youtube(text: str) -> str:
    """
    Production-safe cleaner for media filenames.
    - Normalizes separators to standard spacing.
    - Strips metadata-heavy bracketed content.
    - Handles leading/trailing junk.
    """
    if not text:
        return ""

    # Strip emojis and unicode trash
    text = EMOJI_PATTERN.sub("", text)

    # Normalize internal separators early
    text = UNDERSCORE_DASH_PATTERN.sub(" - ", text)
    text = UNDERSCORE_PATTERN.sub(" ", text)

    # Strip metadata
    text = METADATA_RE.sub("", text)

    # Trim leading/trailing garbage
    text = TRIM_RE.sub("", text)

    # Normalize remaining whitespace and return
    return WHITESPACE_RE.sub(" ", text).strip()


def is_cover_track(filename: str) -> bool:
    """Checks if the filename implies the track is a cover."""
    name_without_ext = Path(filename).stem
    return bool(COVER_PATTERN.search(name_without_ext))


def parse_filename_fallback(filename: str) -> tuple[str, str]:
    """Local filename parser with enhanced processing for covers and hieroglyphs"""
    name_without_ext = Path(filename).stem
    name_cleaned = clean_trash_name_from_youtube(name_without_ext)

    # 1. Specific processing for covers
    cover_match = COVER_MATCH_PATTERN.search(name_cleaned)
    if cover_match:
        potential_title = cover_match.group(1).strip()
        potential_artist = cover_match.group(2).strip()
        potential_artist = OST_PATTERN.sub("", potential_artist).strip()
        return ((potential_artist or "Unknown Artist"), potential_title)

    # 2. Processing Japanese/round brackets ONLY AT THE VERY BEGINNING of the string (e.g. 【Ado】MIRROR)
    if BRACKET_START_PATTERN.match(name_cleaned):
        brackets_match = BRACKET_EXTRACT_PATTERN.match(name_cleaned)
        if brackets_match:
            potential_artist = brackets_match.group(1).strip()
            potential_title = brackets_match.group(2).strip()
            if potential_title:
                potential_title = STRIP_START_PATTERN.sub("", potential_title).strip()
                return (potential_artist, potential_title)

    # 3. Strict separator rule
    for separator in [
        " - ",
        " – ",
        " — ",
        " ｜ ",
    ]:
        if separator in name_cleaned:
            parts = name_cleaned.split(separator, 1)
            artist_part = parts[0].strip()
            title_part = parts[1].strip()
            if artist_part and title_part:
                return (artist_part, title_part)

    # 4. If nothing matches - return the name as Title
    name_cleaned = STRIP_END_PATTERN.sub("", name_cleaned).strip()
    return ("Unknown Artist", (name_cleaned or "Unknown Title"))


def extract_year_from_filename(filename: str) -> int | None:
    """Extracts the year from the filename (1900-2099) as Fallback."""
    match = YEAR_PATTERN.search(filename)
    if match:
        return int(match.group(1))
    return None


_BRACKETED_RE = re.compile(r"\(.*?\)|\[.*?\]")


def search_title(title: str) -> str:
    """Title for catalogue searches: drops "(Live)", "[Remastered]" and a " - suffix".

    Falls back to the original title when nothing is left.
    """
    return _BRACKETED_RE.sub("", title).strip().split(" - ")[0].strip() or title
