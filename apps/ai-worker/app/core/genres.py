"""The app's genres and how catalogue genres (Apple Music, Deezer) and Discogs styles map onto them."""

from __future__ import annotations

import re

# Discogs parent genres, with metal split from rock and country from folk (what people file them under).
GENRES: tuple[str, ...] = (
    "rock",
    "metal",
    "pop",
    "electronic",
    "hiphop",
    "r&b",
    "jazz",
    "blues",
    "classical",
    "country",
    "folk",
    "reggae",
    "latin",
    "soundtrack",
)

# First match wins, so the specific patterns come first ("Pop Punk" is rock, "K-Pop" is pop).
_CATALOGUE = (
    (r"metal", "metal"),
    (r"hip.?hop|\brap\b", "hiphop"),
    (r"r&b|soul|funk|disco", "r&b"),
    (r"electro|dance|house|techno|trance|dubstep|drum.?n|edm", "electronic"),
    (r"rock|alternative|punk|grunge|indie|british invasion", "rock"),
    (r"pop|easy listening", "pop"),
    (r"jazz|bop|swing", "jazz"),
    (r"blues", "blues"),
    (r"classical|opera", "classical"),
    (r"country|americana|bluegrass", "country"),
    (r"folk", "folk"),
    (r"reggae|ska|dancehall", "reggae"),
    (r"latin|reggaeton|salsa", "latin"),
)
# Catalogue categories that say where a song comes from, not how it sounds: "Soundtrack" holds pop
# songs from films, "Anime" and "Asian Music" hold J-pop and rock. The audio decides for these.
_NOT_A_SOUND = re.compile(r"soundtrack|score|films|games|anime|asian|musicals|vocal|singer", re.IGNORECASE)


def genre_of_catalogue(name: str | None) -> str | None:
    """'Hard Rock' -> 'rock', 'Rap/Hip Hop' -> 'hiphop'; None when the category says nothing about the sound."""
    if not name or _NOT_A_SOUND.search(name):
        return None
    low = name.lower()
    return next((genre for pattern, genre in _CATALOGUE if re.search(pattern, low)), None)


_SOUNDTRACK_RE = re.compile(r"soundtrack|score|video game", re.IGNORECASE)


def is_soundtrack_category(name: str | None) -> bool:
    """Apple Music's categories for the music of films and games ("Soundtrack", "Original Score")."""
    return bool(name and _SOUNDTRACK_RE.search(name))


_DISCOGS_PARENTS = {
    "Rock": "rock",
    "Pop": "pop",
    "Electronic": "electronic",
    "Hip Hop": "hiphop",
    "Funk / Soul": "r&b",
    "Jazz": "jazz",
    "Blues": "blues",
    "Classical": "classical",
    "Folk, World, & Country": "folk",
    "Reggae": "reggae",
    "Latin": "latin",
    "Stage & Screen": "soundtrack",
}
_COUNTRY_STYLES = {"Country", "Bluegrass", "Honky Tonk", "Cajun"}
_METAL_STYLES = {"Grindcore", "Thrash", "Deathcore", "Metalcore"}


def genre_of_style(style: str) -> str | None:
    """'Rock---Heavy Metal' -> 'metal'; None for Discogs parents outside the app's genres (Non-Music...)."""
    parent, _, sub = style.partition("---")
    if parent == "Rock" and ("Metal" in sub or sub in _METAL_STYLES):
        return "metal"
    if parent == "Folk, World, & Country" and sub in _COUNTRY_STYLES:
        return "country"
    return _DISCOGS_PARENTS.get(parent)
