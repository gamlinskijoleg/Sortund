from types import SimpleNamespace

import numpy as np
import pytest

from app.core.genres import genre_of_catalogue, genre_of_style, is_soundtrack_category
from app.ml import audio_tags
from app.ml.effnet import HOP, PATCH_FRAMES, PATCH_HOP, SAMPLE_RATE, EffnetOutput, mel_spectrogram, patches

STYLES = ["Rock---Indie Rock", "Rock---Heavy Metal", "Hip Hop---Trap", "Non-Music---Field Recording"]


def fake_models(monkeypatch, *, styles, voice, gender, instruments=None):
    """Discogs-EffNet and heads that answer with the given values for every patch."""
    output = EffnetOutput(
        patch_styles=np.tile(np.asarray(styles, dtype=np.float32), (3, 1)),
        patch_embeddings=np.ones((3, 1280), dtype=np.float32),
    )
    monkeypatch.setattr(audio_tags._Models, "effnet", SimpleNamespace(run=lambda _y: output, styles=STYLES))

    def head(probs):
        classes = list(probs)
        per_patch = np.tile([probs[c] for c in classes], (3, 1))
        return SimpleNamespace(predict=lambda _o: probs, classes=classes, patch_probs=lambda _o: per_patch)

    heads = {
        "voice": head({"instrumental": 1 - voice, "voice": voice}),
        "gender": head({"female": 1 - gender, "male": gender}),
        "instrument": head(instruments or {}),
    }
    for mood, (_, positive) in audio_tags._MOOD_HEADS.items():
        heads[mood] = head({positive: 0.6 if mood == "calm" else 0.1})
    monkeypatch.setattr(audio_tags._Models, "heads", heads)
    monkeypatch.setattr(audio_tags._Models, "gender", None)


def test_mel_spectrogram_frames_are_centred_every_256_samples():
    y = np.random.default_rng(0).normal(scale=0.1, size=SAMPLE_RATE * 3)
    mel = mel_spectrogram(y)
    assert mel.shape == (1 + len(y) // HOP, 96)
    assert mel.dtype == np.float32
    assert np.all(mel_spectrogram(np.zeros(SAMPLE_RATE)) == 0)  # log10(1 + 0)


def test_patches_step_62_frames_and_pad_short_audio():
    mel = np.zeros((PATCH_FRAMES + 2 * PATCH_HOP, 96), dtype=np.float32)
    assert patches(mel).shape == (3, PATCH_FRAMES, 96)
    assert patches(mel[:10]).shape == (1, PATCH_FRAMES, 96)


def test_genre_scores_sum_discogs_styles_and_split_metal_from_rock(monkeypatch):
    fake_models(monkeypatch, styles=[0.6, 0.3, 0.1, 0.5], voice=0.9, gender=0.9)
    tags = audio_tags.analyse(np.zeros(SAMPLE_RATE))
    assert tags.genre_scores["rock"] == pytest.approx(0.6)
    assert tags.genre_scores["metal"] == pytest.approx(0.3)
    assert sum(tags.genre_scores.values()) == pytest.approx(1.0)  # non-music is left out
    assert tags.styles == [
        ("Indie Rock", pytest.approx(0.6)),
        ("Field Recording", pytest.approx(0.5)),
        ("Heavy Metal", pytest.approx(0.3)),
    ]


@pytest.mark.parametrize(
    ("voice", "gender", "hiphop", "expected"),
    [
        (0.2, 0.9, 0.0, "instrumental"),
        (0.9, 0.9, 0.9, "rap"),
        (0.9, 0.9, 0.0, "male"),
        (0.9, 0.1, 0.0, "female"),
        (0.9, 0.55, 0.0, "vocal"),  # the gender head is unsure
    ],
)
def test_vocal_label(monkeypatch, voice, gender, hiphop, expected):
    fake_models(monkeypatch, styles=[1 - hiphop, 0.0, hiphop, 0.0], voice=voice, gender=gender)
    tags = audio_tags.analyse(np.zeros(SAMPLE_RATE))
    assert tags.vocal == expected
    assert tags.has_vocals == (expected != "instrumental")


def test_instruments_drop_low_scores_and_a_generic_parent(monkeypatch):
    fake_models(
        monkeypatch,
        styles=[1.0, 0, 0, 0],
        voice=0.9,
        gender=0.9,
        instruments={"guitar": 0.8, "electricguitar": 0.7, "drums": 0.5, "flute": 0.1, "voice": 0.9},
    )
    tags = audio_tags.analyse(np.zeros(SAMPLE_RATE))
    assert [name for name, _ in tags.instruments] == ["electric guitar", "drum kit"]
    assert tags.moods["calm"] == pytest.approx(0.6)


@pytest.mark.parametrize(
    ("catalogue", "genre"),
    [
        ("Alternative", "rock"),
        ("Hard Rock", "rock"),
        ("Pop Punk", "rock"),
        ("K-Pop", "pop"),
        ("Rap/Hip Hop", "hiphop"),
        ("Heavy Metal", "metal"),
        ("R&B/Soul", "r&b"),
        ("Dance", "electronic"),
        ("British Invasion", "rock"),
        ("Bop", "jazz"),
        ("Easy Listening", "pop"),
        ("Films/Games", None),
        ("Soundtrack", None),
        ("Anime", None),
        ("Asian Music", None),
        (None, None),
    ],
)
def test_catalogue_genres_map_to_the_apps_genres(catalogue, genre):
    assert genre_of_catalogue(catalogue) == genre


@pytest.mark.parametrize(
    ("category", "expected"),
    [
        ("Soundtrack", True),
        ("Original Score", True),
        ("Video Game", True),
        ("Anime", False),
        ("Rock", False),
        (None, False),
    ],
)
def test_film_and_game_music_categories(category, expected):
    assert is_soundtrack_category(category) is expected


def test_discogs_styles_map_to_the_apps_genres():
    assert genre_of_style("Rock---Thrash") == "metal"
    assert genre_of_style("Folk, World, & Country---Bluegrass") == "country"
    assert genre_of_style("Folk, World, & Country---Celtic") == "folk"
    assert genre_of_style("Stage & Screen---Score") == "soundtrack"
    assert genre_of_style("Children's---Nursery Rhymes") is None


def test_bundled_models_are_used_when_complete(tmp_path, mocker):
    download = mocker.patch("app.ml.audio_tags.urllib.request.urlretrieve")
    for name in audio_tags.model_files():
        (tmp_path / name).write_bytes(b"x")
    assert audio_tags.model_directory(tmp_path, tmp_path / "cache") == tmp_path
    download.assert_not_called()


def test_missing_models_are_downloaded_into_the_cache_once(tmp_path, mocker):
    cache = tmp_path / "cache"
    cache.mkdir()
    (cache / "gender-discogs-effnet-1.onnx").write_bytes(b"x")
    download = mocker.patch("app.ml.audio_tags.urllib.request.urlretrieve")

    assert audio_tags.model_directory(tmp_path / "bundled", cache) == cache

    urls = [call.args[0] for call in download.call_args_list]
    assert len(urls) == len(audio_tags.model_files()) - 1
    assert "https://essentia.upf.edu/models/feature-extractors/discogs-effnet/discogs-effnet-bsdynamic-1.onnx" in urls
    assert all(url.startswith("https://essentia.upf.edu/models/") for url in urls)


def test_gender_counts_only_the_patches_with_a_voice(monkeypatch):
    fake_models(monkeypatch, styles=[1.0, 0.0, 0.0, 0.0], voice=0.9, gender=0.5)
    heads = audio_tags._Models.heads
    # Patch 1 is instrumental and "female"; the two voiced patches are male.
    heads["voice"].patch_probs = lambda _o: np.array([[0.0, 1.0], [1.0, 0.0], [0.0, 1.0]])
    heads["gender"].patch_probs = lambda _o: np.array([[0.1, 0.9], [0.9, 0.1], [0.1, 0.9]])
    tags = audio_tags.analyse(np.zeros(SAMPLE_RATE))
    assert tags.vocal == "male"
    assert tags.vocal_confidence == pytest.approx(0.9)


def test_own_gender_model_is_averaged_with_the_mtg_head(monkeypatch):
    fake_models(monkeypatch, styles=[1.0, 0.0, 0.0, 0.0], voice=0.9, gender=0.5)  # MTG: 50 / 50
    monkeypatch.setattr(audio_tags._Models, "gender", SimpleNamespace(female_probability=lambda _e: 0.9))
    tags = audio_tags.analyse(np.zeros(SAMPLE_RATE))
    assert tags.vocal == "female"
    assert tags.vocal_confidence == pytest.approx(0.7)


def test_an_instrumental_verdict_still_carries_the_voice_label_lyrics_may_need(monkeypatch):
    fake_models(monkeypatch, styles=[1.0, 0.0, 0.0, 0.0], voice=0.2, gender=0.9)
    tags = audio_tags.analyse(np.zeros(SAMPLE_RATE))
    assert tags.vocal == "instrumental"
    assert (tags.sung_vocal, tags.sung_vocal_confidence) == ("male", pytest.approx(0.9))
