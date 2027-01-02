from unittest.mock import AsyncMock

import numpy as np
import pytest

from app.core.utils import UNKNOWN_ARTIST
from app.ml.audio_tags import AudioTags
from app.ml.features import DspSummary
from app.ml.genre_model import BASE_DATASET_FILE, FEATURE_SIZE, GenreModelRegistry
from app.schemas.analysis import Recognition, YTMetadata
from app.services import pipeline
from app.services.deezer import DeezerRelease
from app.services.lyrics import LyricsResult
from app.services.pipeline import (
    AnalysisOptions,
    BaseMetadata,
    CatalogueDetails,
    GenreModelMissingError,
    catalogue_details,
    execute_analysis_pipeline,
    get_base_metadata,
)


@pytest.fixture
def registry(tmp_path, mocker):
    rng = np.random.default_rng(1)
    labels = np.array(["hiphop"] * 20 + ["classical"] * 20)
    features = rng.normal(size=(40, FEATURE_SIZE)).astype(np.float32)
    features[:20, 0] += 5  # dimension 0 marks hip hop
    np.savez_compressed(tmp_path / BASE_DATASET_FILE, features=features, labels=labels, names=np.arange(40))
    reg = GenreModelRegistry(str(tmp_path))
    reg.train("v2", regularization=1.0)
    mocker.patch("app.services.pipeline.registry", reg)
    mocker.patch("app.services.pipeline.settings.DEFAULT_GENRE_MODEL_VERSION", "v2")
    return reg


def tags(
    *, hiphop: bool, vocal: str = "rap", moods: dict[str, float] | None = None, sung_vocal: str = "male"
) -> AudioTags:
    embedding = np.zeros(FEATURE_SIZE, dtype=np.float32)
    embedding[0] = 5.0 if hiphop else -5.0
    return AudioTags(
        embedding=embedding,
        genre_scores={},
        styles=[("Trap", 0.6)] if hiphop else [],
        vocal=vocal,
        vocal_confidence=0.9,
        has_vocals=vocal != "instrumental",
        sung_vocal=vocal if vocal != "instrumental" else sung_vocal,
        sung_vocal_confidence=0.8,
        moods=moods or {"energetic": 0.8, "calm": 0.1},
        instruments=[("drum machine", 0.7)] if hiphop else [("piano", 0.8)],
    )


@pytest.fixture
def audio(mocker):
    mocker.patch("app.services.pipeline.load_audio", return_value=np.zeros(16000, dtype=np.float32))
    mocker.patch("app.services.pipeline.audio_tags.analyse", return_value=tags(hiphop=True))
    mocker.patch(
        "app.services.pipeline.compute_dsp", return_value=DspSummary(bpm=95.0, key="A minor", key_confidence=0.4)
    )
    mocker.patch("app.services.pipeline.fetch_year_by_isrc", new_callable=AsyncMock, return_value=None)
    mocker.patch("app.services.pipeline.fetch_earliest_year", new_callable=AsyncMock, return_value=None)
    return mocker.patch("app.services.pipeline.fetch_release", new_callable=AsyncMock, return_value=None)


def meta(artist="A", title="T", *, isrc=None, genre=None, year=None):
    return BaseMetadata(artist, title, None, None, isrc, "Shazam", genre, year)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("deezer_year", "expected"), [(1984, (1984, "Deezer (ISRC)")), (1990, (1985, "Shazam (Apple Music)"))]
)
async def test_recognised_track_gets_the_earlier_catalogue_year(audio, mocker, deezer_year, expected):
    mocker.patch("app.services.pipeline.fetch_year_by_isrc", new_callable=AsyncMock, return_value=deezer_year)
    details = await catalogue_details(meta(isrc="NOA", genre="pop", year=1985), "x.mp3")
    assert (details.year, details.year_source) == expected
    assert details.genre == "pop"
    audio.assert_not_called()  # genre and year are known: no search by name


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("itunes_year", "expected"), [(1966, (1966, "iTunes")), (2010, (2008, "Shazam (Apple Music)"))]
)
async def test_itunes_finds_the_original_release_of_a_reissue(audio, mocker, itunes_year, expected):
    itunes = mocker.patch("app.services.pipeline.fetch_earliest_year", new_callable=AsyncMock, return_value=itunes_year)
    details = await catalogue_details(meta("Frank Sinatra", "Strangers in the Night", genre="jazz", year=2008), "x.mp3")
    assert (details.year, details.year_source) == expected
    assert itunes.await_args.args == ("Frank Sinatra", "Strangers in the Night")


@pytest.mark.asyncio
async def test_deezer_search_fills_what_the_recognition_lacks(audio):
    audio.return_value = DeezerRelease(genre="Rock", year=2001)
    details = await catalogue_details(meta(isrc="X", genre="pop"), "x.mp3")
    assert (details.genre, details.year, details.year_source) == ("pop", 2001, "Deezer")
    assert audio.await_args.args == ("A", "T")


@pytest.mark.asyncio
async def test_unrecognised_track_takes_genre_and_year_from_deezer(audio):
    audio.return_value = DeezerRelease(genre="Rap/Hip Hop", year=2013)
    details = await catalogue_details(meta(), "x.mp3")
    assert (details.genre, details.year, details.year_source) == ("hiphop", 2013, "Deezer")


@pytest.mark.asyncio
async def test_file_name_year_is_the_last_resort(audio):
    details = await catalogue_details(meta(), "Song (1987).mp3")
    assert (details.genre, details.year, details.year_source) == (None, 1987, "File name")
    assert await catalogue_details(meta(), "Song.mp3") == CatalogueDetails(None, None, None)


@pytest.mark.asyncio
async def test_unknown_artist_is_not_searched(audio):
    await catalogue_details(meta(artist=UNKNOWN_ARTIST), "x.mp3")
    audio.assert_not_called()


@pytest.mark.asyncio
async def test_pipeline_with_recognition(registry, audio, mocker):
    mocker.patch(
        "app.services.pipeline.fetch_and_validate_youtube_metadata",
        new_callable=AsyncMock,
        return_value=YTMetadata(title="Title", artist="Artist", album="LP"),
    )
    mocker.patch(
        "app.services.pipeline.get_lyrics",
        new_callable=AsyncMock,
        return_value=LyricsResult("we fight for our freedom", "lrclib", "en", 0.99),
    )
    mocker.patch("app.services.pipeline.zero_shot", return_value={"freedom": 0.9, "love": 0.1})
    shazam = mocker.patch("app.services.pipeline.recognize_via_shazam_local", new_callable=AsyncMock)

    recognition = Recognition(
        artist="Artist", title="Title", artwork="http://art", isrc="X", shazam_key="42", genre="Hip-Hop/Rap", year=2010
    )
    result = await execute_analysis_pipeline(
        "t.mp3", "file.mp3", AnalysisOptions(recognition=recognition, skip_recognition=True)
    )

    shazam.assert_not_called()
    assert result.fingerprint == "shz:42"
    assert result.model_version == "v2"
    assert (result.artist, result.title, result.album, result.year) == ("Artist", "Title", "LP", 2010)
    assert result.metadata_source.startswith("Shazam")
    assert result.genre == "hiphop"
    assert result.genre_confidence > 0.8  # the catalogue (0.7) plus the model agreeing
    audio.assert_not_called()  # Apple's genre and year came with the recognition: no Deezer search
    assert result.vocal == "rap"
    assert result.language == "en"
    assert [t.label for t in result.themes] == ["freedom"]
    assert result.bpm == 95.0
    assert result.key == "A minor"
    assert {i.label for i in result.instruments} == {"drum machine"}
    assert [m.label for m in result.moods] == ["energetic"]
    categories = {t.category for t in result.tags}
    assert {"genre", "style", "vocal", "language", "theme", "instrument", "mood"} <= categories
    assert all(t.confidence >= 0 for t in result.tags)
    assert len(result.embedding) == FEATURE_SIZE
    assert len(result.features) == FEATURE_SIZE


@pytest.mark.asyncio
async def test_pipeline_filename_fallback_instrumental(registry, audio, mocker):
    mocker.patch(
        "app.services.pipeline.audio_tags.analyse",
        return_value=tags(hiphop=False, vocal="instrumental", moods={"calm": 0.9, "happy": 0.2}),
    )
    mocker.patch("app.services.pipeline.recognize_via_shazam_local", new_callable=AsyncMock, return_value=None)
    mocker.patch(
        "app.services.pipeline.fetch_and_validate_youtube_metadata",
        new_callable=AsyncMock,
        return_value=YTMetadata(title="Nocturne", artist="Chopin"),
    )
    lyrics = mocker.patch("app.services.pipeline.get_lyrics", new_callable=AsyncMock)
    lyrics.return_value = LyricsResult(None, None, None, 0.0)

    result = await execute_analysis_pipeline("t.mp3", "Chopin - Nocturne.mp3")

    assert result.metadata_source == "File name"
    assert result.fingerprint.startswith(("loc:", "raw:"))
    assert result.genre == "classical"  # Deezer knew nothing: the own model decides
    assert result.vocal == "instrumental"
    assert result.language == "instrumental"
    assert result.mood == "calm"
    assert any(t.label == "instrumental" for t in result.tags)


@pytest.mark.asyncio
async def test_catalogue_genre_outweighs_the_audio_model(registry, audio, mocker):
    audio.return_value = DeezerRelease(genre="Classical", year=None)  # Deezer's match for an unrecognised track
    mocker.patch("app.services.pipeline.recognize_via_shazam_local", new_callable=AsyncMock, return_value=None)
    mocker.patch(
        "app.services.pipeline.fetch_and_validate_youtube_metadata",
        new_callable=AsyncMock,
        return_value=YTMetadata(title="Song", artist="Some Band"),
    )
    mocker.patch(
        "app.services.pipeline.get_lyrics", new_callable=AsyncMock, return_value=LyricsResult(None, None, None, 0.0)
    )

    result = await execute_analysis_pipeline(
        "t.mp3", "Some Band - Song.mp3", AnalysisOptions(name_hint=("Some Band", "Song"))
    )

    assert audio.await_args.args == ("Some Band", "Song")
    assert result.genre == "classical"  # the model alone would say hip hop
    assert result.genre_scores["hiphop"] < result.genre_scores["classical"]


@pytest.mark.asyncio
async def test_pipeline_missing_model(registry):
    with pytest.raises(GenreModelMissingError):
        await execute_analysis_pipeline("t.mp3", "a.mp3", AnalysisOptions(model_version="v404"))


@pytest.mark.asyncio
async def test_covers_are_not_sent_to_shazam(mocker):
    shazam = mocker.patch("app.services.pipeline.recognize_via_shazam_local", new_callable=AsyncMock)
    assert await pipeline.recognize("x.mp3", "Song (cover by Someone).mp3") is None
    shazam.assert_not_called()


@pytest.mark.asyncio
async def test_unrecognised_track_uses_the_apps_cleaned_name(mocker):
    yt = mocker.patch(
        "app.services.pipeline.fetch_and_validate_youtube_metadata",
        new_callable=AsyncMock,
        side_effect=lambda artist, title, _filename, **_: YTMetadata(title=title, artist=artist),
    )
    meta = await get_base_metadata(
        None, "Nick_Cave_&_The_Bad_Seeds_Up_Jumped_the_Devil.mp3", ("Nick Cave & The Bad Seeds", "Up Jumped the Devil")
    )
    assert (meta.artist, meta.title) == ("Nick Cave & The Bad Seeds", "Up Jumped the Devil")
    assert yt.await_args.args[:2] == ("Nick Cave & The Bad Seeds", "Up Jumped the Devil")


@pytest.mark.asyncio
async def test_without_a_hint_the_file_name_is_the_title(mocker):
    yt = mocker.patch(
        "app.services.pipeline.fetch_and_validate_youtube_metadata",
        new_callable=AsyncMock,
        return_value=YTMetadata(title="Up Jumped the Devil", artist="Nick Cave", replaced=True),
    )
    meta = await get_base_metadata(None, "Up Jumped the Devil.mp3")
    assert yt.await_args.args[:2] == ("Unknown Artist", "Up Jumped the Devil")
    assert yt.await_args.kwargs == {"may_replace": True}
    assert (meta.artist, meta.source) == ("Nick Cave", "File name + YouTube Music")


@pytest.mark.asyncio
async def test_ukrainian_lyrics_get_themes_too(registry, audio, mocker):
    mocker.patch(
        "app.services.pipeline.fetch_and_validate_youtube_metadata",
        new_callable=AsyncMock,
        return_value=YTMetadata(title="Обійми", artist="Океан Ельзи"),
    )
    mocker.patch(
        "app.services.pipeline.get_lyrics",
        new_callable=AsyncMock,
        return_value=LyricsResult("Коли настане день\nзакінчиться війна\nКоли настане день", "lrclib", "uk", 0.99),
    )
    zero_shot = mocker.patch(
        "app.services.pipeline.zero_shot", return_value={"war": 0.9, "love": 0.6, "homeland": 0.55, "party": 0.1}
    )

    recognition = Recognition(artist="Океан Ельзи", title="Обійми", shazam_key="99")
    result = await execute_analysis_pipeline(
        "t.mp3", "file.mp3", AnalysisOptions(recognition=recognition, skip_recognition=True)
    )

    assert result.language == "uk"
    assert [t.label for t in result.themes] == ["war", "love"]  # at most two, each above the threshold
    assert zero_shot.call_args.args[0] == "Коли настане день\nзакінчиться війна"  # the chorus once


@pytest.mark.asyncio
@pytest.mark.parametrize(("lyrics", "themes"), [("All you need is love", None), (None, [])])
async def test_skipped_themes_are_none_only_when_there_are_lyrics_to_read(registry, audio, mocker, lyrics, themes):
    mocker.patch(
        "app.services.pipeline.get_base_metadata", new_callable=AsyncMock, return_value=meta("The Beatles", "Love")
    )
    mocker.patch(
        "app.services.pipeline.get_lyrics",
        new_callable=AsyncMock,
        return_value=LyricsResult(lyrics, "lrclib" if lyrics else None, "en" if lyrics else None, 0.9),
    )
    zero_shot = mocker.patch("app.services.pipeline.zero_shot")

    result = await execute_analysis_pipeline(
        "t.mp3", "file.mp3", AnalysisOptions(skip_recognition=True, skip_themes=True)
    )

    assert result.themes == themes
    assert "theme" not in {tag.category for tag in result.tags}
    zero_shot.assert_not_called()


@pytest.mark.asyncio
async def test_published_lyrics_prove_a_voice_the_voice_head_missed(registry, audio, mocker):
    mocker.patch(
        "app.services.pipeline.audio_tags.analyse",
        return_value=tags(hiphop=False, vocal="instrumental", sung_vocal="male"),  # growls read as no voice
    )
    mocker.patch(
        "app.services.pipeline.fetch_and_validate_youtube_metadata",
        new_callable=AsyncMock,
        return_value=YTMetadata(title="Raining Blood", artist="Slayer"),
    )
    mocker.patch(
        "app.services.pipeline.get_lyrics",
        new_callable=AsyncMock,
        return_value=LyricsResult("Trapped in purgatory, a lifeless object", "lrclib", "en", 0.99),
    )
    mocker.patch("app.services.pipeline.zero_shot", return_value={})
    recognition = Recognition(artist="Slayer", title="Raining Blood", shazam_key="7")

    result = await execute_analysis_pipeline(
        "t.mp3", "file.mp3", AnalysisOptions(recognition=recognition, skip_recognition=True)
    )

    assert (result.vocal, result.vocal_confidence) == ("male", 0.8)
    assert result.language == "en"
    assert result.lyrics_source == "lrclib"


@pytest.mark.asyncio
@pytest.mark.parametrize(("vocal", "genre"), [("instrumental", "soundtrack"), ("male", "classical")])
async def test_an_instrumental_filed_as_film_music_is_a_soundtrack(registry, audio, mocker, vocal, genre):
    mocker.patch("app.services.pipeline.audio_tags.analyse", return_value=tags(hiphop=False, vocal=vocal))
    mocker.patch(
        "app.services.pipeline.fetch_and_validate_youtube_metadata",
        new_callable=AsyncMock,
        return_value=YTMetadata(title="", artist=""),
    )
    mocker.patch(
        "app.services.pipeline.get_lyrics", new_callable=AsyncMock, return_value=LyricsResult(None, None, None, 0.0)
    )
    recognition = Recognition(artist="Christopher Larkin", title="Hornet", shazam_key="9", genre="Soundtrack")

    result = await execute_analysis_pipeline(
        "t.mp3", "file.mp3", AnalysisOptions(recognition=recognition, skip_recognition=True)
    )

    assert result.genre == genre  # a song from a film: the own model decides


@pytest.mark.asyncio
async def test_a_song_without_lyrics_gets_the_language_of_its_name(registry, audio, mocker):
    mocker.patch(
        "app.services.pipeline.fetch_and_validate_youtube_metadata",
        new_callable=AsyncMock,
        return_value=YTMetadata(title="", artist=""),
    )
    mocker.patch(
        "app.services.pipeline.get_lyrics", new_callable=AsyncMock, return_value=LyricsResult(None, None, None, 0.0)
    )
    recognition = Recognition(artist="туди-сюди і смерть", title="Шкода", shazam_key="8")

    result = await execute_analysis_pipeline(
        "t.mp3", "file.mp3", AnalysisOptions(recognition=recognition, skip_recognition=True)
    )

    assert (result.language, result.language_confidence) == ("uk", pipeline.NAME_LANGUAGE_CONFIDENCE)
    assert any(t.category == "language" and t.label == "uk" for t in result.tags)


@pytest.mark.asyncio
async def test_recognised_name_keeps_the_apps_cyrillic_spelling(mocker):
    yt = mocker.patch(
        "app.services.pipeline.fetch_and_validate_youtube_metadata",
        new_callable=AsyncMock,
        return_value=YTMetadata(title="", artist="", album="Птахи"),
    )
    recognition = Recognition(artist="Skryabin", title="Mistsia Shchaslyvykh Liudei")
    meta = await get_base_metadata(recognition, "x.mp3", ("Скрябін", "Місця щасливих людей"))
    assert (meta.artist, meta.title) == ("Скрябін", "Місця щасливих людей")
    assert yt.await_args.args[:2] == ("Скрябін", "Місця щасливих людей")
