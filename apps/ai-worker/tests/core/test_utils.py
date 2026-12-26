import pytest

from app.core.utils import (
    UNKNOWN_ARTIST,
    extract_year_from_filename,
    is_cover_track,
    is_known_artist,
    original_script,
    plain_title,
    year_of_date,
)


def test_is_cover_track():
    assert is_cover_track("Song Name (cover).mp3")
    assert is_cover_track("Song Name ukr cover.mp3")
    assert is_cover_track("Song Name кавер.mp3")
    assert not is_cover_track("Original Song.mp3")


def test_is_known_artist():
    assert is_known_artist("Ado")
    assert not is_known_artist("")
    assert not is_known_artist(None)
    assert not is_known_artist(UNKNOWN_ARTIST)


def test_extract_year_from_filename():
    assert extract_year_from_filename("Song 1999.mp3") == 1999
    assert extract_year_from_filename("Song (2023).mp3") == 2023
    assert extract_year_from_filename("No year here.mp3") is None


@pytest.mark.parametrize(
    ("value", "year"), [("1985", 1985), ("2007-04-23", 2007), ("0000-00-00", None), ("", None), (None, None)]
)
def test_year_of_date(value, year):
    assert year_of_date(value) == year


@pytest.mark.parametrize(
    ("title", "plain"),
    [
        ("Seek & Destroy (Remastered)", "Seek & Destroy"),
        ("Goodbye feat. Soap&Skin", "Goodbye"),
        ("LOST IN PARADISE (Jujutsu Kaisen Ending) [feat. AKLO]", "LOST IN PARADISE"),
        ("(Untitled)", "(Untitled)"),  # nothing left: the title as it was
    ],
)
def test_plain_title(title, plain):
    assert plain_title(title) == plain


@pytest.mark.parametrize(
    ("catalogue", "own", "kept"),
    [
        ("Skryabin", "Скрябін", "Скрябін"),
        ("Taras Chubai", "Тарас Чубай", "Тарас Чубай"),
        ("Kozak System", "Козак Систем", "Козак Систем"),
        ("Okean Elzy", "Океан Ельзи", "Океан Ельзи"),
        ("The Elliens", "Бумбокс", "The Elliens"),  # another artist, not a spelling
        ("Скрябін", "Кузьма Скрябін", "Скрябін"),  # the catalogue is already Cyrillic
        ("Arctic Monkeys", "Arctic Monkeys", "Arctic Monkeys"),
        ("Skryabin", "", "Skryabin"),
    ],
)
def test_original_script_keeps_the_cyrillic_spelling_of_the_same_name(catalogue, own, kept):
    assert original_script(catalogue, own) == kept
