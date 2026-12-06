from app.services.name_lookup import remainder, resolve


def test_glued_name_is_split_by_a_matching_song():
    result = resolve(
        "Cannibal Corpse Encased in Concrete",
        False,
        [("Cannibal Corpse", "Encased in Concrete")],
        [],
        [],
    )
    assert (result.artist, result.title, result.source) == ("Cannibal Corpse", "Encased in Concrete", "ytmusic")


def test_reversed_order_is_fixed_and_the_title_comes_from_the_file():
    result = resolve("I Got You - Bebe Rexha", False, [("Bebe Rexha", "I Got You (Remix)")], [], [])
    assert (result.artist, result.title) == ("Bebe Rexha", "I Got You")


def test_transliterated_catalogue_titles_are_not_used():
    result = resolve(
        "Жадан і Собаки - Рогань", False, [("Жадан і Собаки", "Rohan")], [("Жадан і Собаки", "Рогань")], []
    )
    assert (result.artist, result.title, result.source) == ("Жадан і Собаки", "Рогань", "deezer")


def test_unrelated_results_are_ignored():
    result = resolve(
        "One Way Or Another - BlondieMusicOfficial", False, [("Queen", "Another One Bites The Dust")], [], []
    )
    assert result.artist is None


def test_video_titles_find_the_split_point():
    result = resolve(
        "Андрій Миколайчук Піду втоплюся",
        False,
        [("ЗАЛІСКО", "Піду втоплюся (feat. ХАС)")],
        [],
        ["Андрій Миколайчук - Піду втоплюся", "other"],
    )
    assert (result.artist, result.title, result.source) == ("Андрій Миколайчук", "Піду втоплюся", "video")


def test_bare_title_needs_both_services_to_agree():
    agree = resolve(
        "Доки Сили Маш", False, [("Rohata Zhaba", "Доки Сили Маш")], [("Rohata Zhaba", "Доки Сили Маш")], []
    )
    assert (agree.artist, agree.title) == ("Rohata Zhaba", None)
    disagree = resolve(
        "Тіні Забутих Предків", False, [("Alina Pash", "Тіні Забутих Предків")], [("Мур", "Тіні Забутих Предків")], []
    )
    assert disagree.artist is None
    wrong_title = resolve("Just a Crush", False, [("Jennifer Paige", "Crush")], [("Jennifer Paige", "Crush")], [])
    assert wrong_title.artist is None


def test_covers_never_take_the_catalogue_artist():
    assert resolve("Gangnam Style", True, [("PSY", "Gangnam Style")], [("PSY", "Gangnam Style")], []).artist is None


def test_remainder():
    assert (
        remainder("Nick Cave & The Bad Seeds Up Jumped the Devil", "Nick Cave & The Bad Seeds") == "Up Jumped the Devil"
    )
    assert remainder("Kissing Someone Else - Caroline Kingsbury", "Caroline Kingsbury") == "Kissing Someone Else"
    assert remainder("Something else", "Nobody") is None


def test_the_apps_split_is_only_confirmed_or_swapped():
    confirmed = resolve(
        "Eurythmics, Annie Lennox, Dave Stewart - Sweet Dreams",
        False,
        [("Eurythmics", "Sweet Dreams (Are Made of This)")],
        [],
        [],
        hint_artist="Eurythmics, Annie Lennox, Dave Stewart",
        hint_title="Sweet Dreams",
    )
    assert (confirmed.artist, confirmed.source) == (None, "confirmed")
    swapped = resolve(
        "I Got You - Bebe Rexha",
        False,
        [("Bebe Rexha", "I Got You")],
        [],
        [],
        hint_artist="I Got You",
        hint_title="Bebe Rexha",
    )
    assert (swapped.artist, swapped.title) == ("Bebe Rexha", "I Got You")


def test_artist_and_title_must_not_overlap():
    assert resolve("Happy! Sorry!!", False, [("Happy", "Happy! Sorry!!")], [], []).artist is None


def test_short_names_are_not_split_by_video_titles():
    assert resolve("Happy! Sorry!!", False, [], [], ["Happy - Sorry!!"]).artist is None
