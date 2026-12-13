from unittest.mock import AsyncMock

import numpy as np
import pytest

from app.ml.features import FEATURE_SIZE, NUM_AUDIOSET_CLASSES, NUM_DSP_FEATURES, DspSummary
from app.ml.genre_model import BASE_DATASET_FILE, GenreModelRegistry
from app.schemas.analysis import Recognition, YTMetadata
from app.services import pipeline
from app.services.lyrics import LyricsResult
from app.services.pipeline import (
    AnalysisOptions,
    GenreModelMissingError,
    execute_analysis_pipeline,
    get_base_metadata,
    resolve_year,
)


@pytest.fixture
def registry(tmp_path, mocker):
    rng = np.random.default_rng(1)
    labels = np.array(["hiphop"] * 20 + ["classical"] * 20)
    features = rng.normal(size=(40, FEATURE_SIZE)).astype(np.float32)
    features[:20, 36] += 5  # "rapping" probability high for hip hop
    np.savez_compressed(tmp_path / BASE_DATASET_FILE, features=features, labels=labels, names=np.arange(40))
    reg = GenreModelRegistry(str(tmp_path))
    reg.train("v1", regularization=1.0)
    mocker.patch("app.services.pipeline.registry", reg)
    return reg


@pytest.fixture
def audio(mocker):
    probs = np.zeros(NUM_AUDIOSET_CLASSES, dtype=np.float32)
    probs[36] = 0.6  # rapping
    probs[27] = 0.3  # singing
    probs[162] = 0.5  # drum kit
    probs[280] = 0.05  # exciting music
    dsp = DspSummary(bpm=95.0, key="A minor", key_confidence=0.4, rms_mean=0.2, vector=np.zeros(NUM_DSP_FEATURES))
    mocker.patch("app.services.pipeline.load_audio", return_value=np.zeros(16000, dtype=np.float32))
    mocker.patch("app.services.pipeline._analyse_audio", return_value=(probs, dsp))
    return probs


@pytest.mark.asyncio
async def test_resolve_year_prefers_isrc(mocker):
    mocker.patch(
        "app.services.pipeline.fetch_release_year_from_musicbrainz_by_isrc", new_callable=AsyncMock, return_value=1999
    )
    assert await resolve_year("A", "T", "ISRC1", "x.mp3") == (1999, "MusicBrainz (ISRC)")


@pytest.mark.asyncio
async def test_resolve_year_takes_earliest_then_filename(mocker):
    mocker.patch("app.services.pipeline.fetch_release_year_from_theaudiodb", new_callable=AsyncMock, return_value=2005)
    mocker.patch("app.services.pipeline.fetch_release_year_from_musicbrainz", new_callable=AsyncMock, return_value=2001)
    assert await resolve_year("A", "T", None, "x.mp3") == (2001, "MusicBrainz")

    mocker.patch("app.services.pipeline.fetch_release_year_from_theaudiodb", new_callable=AsyncMock, return_value=None)
    mocker.patch("app.services.pipeline.fetch_release_year_from_musicbrainz", new_callable=AsyncMock, return_value=None)
    assert await resolve_year("A", "T", None, "Song (1987).mp3") == (1987, "File name")


@pytest.mark.asyncio
async def test_pipeline_with_recognition(registry, audio, mocker):
    mocker.patch(
        "app.services.pipeline.fetch_and_validate_youtube_metadata",
        new_callable=AsyncMock,
        return_value=YTMetadata(title="Title", artist="Artist", album="LP"),
    )
    mocker.patch("app.services.pipeline.resolve_year", new_callable=AsyncMock, return_value=(2010, "MusicBrainz"))
    mocker.patch(
        "app.services.pipeline.get_lyrics",
        new_callable=AsyncMock,
        return_value=LyricsResult("we fight for our freedom", "lrclib", "en", 0.99),
    )
    mocker.patch("app.services.pipeline.zero_shot_single_label", return_value={})
    mocker.patch("app.services.pipeline.zero_shot", return_value={"freedom": 0.9, "love": 0.1})
    shazam = mocker.patch("app.services.pipeline.recognize_via_shazam_local", new_callable=AsyncMock)

    recognition = Recognition(artist="Artist", title="Title", artwork="http://art", isrc="X", shazam_key="42")
    result = await execute_analysis_pipeline(
        "t.mp3", "file.mp3", AnalysisOptions(recognition=recognition, skip_recognition=True)
    )

    shazam.assert_not_called()
    assert result.fingerprint == "shz:42"
    assert result.model_version == "v1"
    assert (result.artist, result.title, result.album, result.year) == ("Artist", "Title", "LP", 2010)
    assert result.metadata_source.startswith("Shazam")
    assert result.genre == "hiphop"
    assert result.vocal == "rap"
    assert result.language == "en"
    assert [t.label for t in result.themes] == ["freedom"]
    assert result.bpm == 95.0
    assert result.key == "A minor"
    assert {i.label for i in result.instruments} == {"Drum kit"}
    categories = {t.category for t in result.tags}
    assert {"genre", "vocal", "language", "theme", "instrument", "mood"} <= categories
    assert all(t.confidence >= 0 for t in result.tags)
    assert len(result.embedding) == FEATURE_SIZE
    assert len(result.features) == FEATURE_SIZE


@pytest.mark.asyncio
async def test_pipeline_filename_fallback_instrumental(registry, mocker):
    probs = np.zeros(NUM_AUDIOSET_CLASSES, dtype=np.float32)
    probs[153] = 0.7  # piano only
    dsp = DspSummary(bpm=70.0, key="C major", key_confidence=0.5, rms_mean=0.02, vector=np.zeros(NUM_DSP_FEATURES))
    mocker.patch("app.services.pipeline.load_audio", return_value=np.zeros(16000, dtype=np.float32))
    mocker.patch("app.services.pipeline._analyse_audio", return_value=(probs, dsp))
    mocker.patch("app.services.pipeline.recognize_via_shazam_local", new_callable=AsyncMock, return_value=None)
    mocker.patch(
        "app.services.pipeline.fetch_and_validate_youtube_metadata",
        new_callable=AsyncMock,
        return_value=YTMetadata(title="Nocturne", artist="Chopin"),
    )
    mocker.patch("app.services.pipeline.resolve_year", new_callable=AsyncMock, return_value=(None, None))
    mocker.patch("app.services.pipeline.zero_shot_single_label", return_value={})
    lyrics = mocker.patch("app.services.pipeline.get_lyrics", new_callable=AsyncMock)
    lyrics.return_value = LyricsResult(None, None, None, 0.0)

    result = await execute_analysis_pipeline("t.mp3", "Chopin - Nocturne.mp3")

    assert result.metadata_source == "File name"
    assert result.fingerprint.startswith(("loc:", "raw:"))
    assert result.vocal == "instrumental"
    assert result.language == "instrumental"
    assert result.mood == "calm"
    assert any(t.label == "instrumental" for t in result.tags)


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
async def test_pipeline_skips_english_nli_for_ukrainian_lyrics(registry, audio, mocker):
    mocker.patch(
        "app.services.pipeline.fetch_and_validate_youtube_metadata",
        new_callable=AsyncMock,
        return_value=YTMetadata(title="Обійми", artist="Океан Ельзи"),
    )
    mocker.patch("app.services.pipeline.resolve_year", new_callable=AsyncMock, return_value=(2013, "MusicBrainz"))
    mocker.patch(
        "app.services.pipeline.get_lyrics",
        new_callable=AsyncMock,
        return_value=LyricsResult("Коли настане день закінчиться війна", "lrclib", "uk", 0.99),
    )
    zs_single = mocker.patch("app.services.pipeline.zero_shot_single_label", return_value={})
    zs_multi = mocker.patch("app.services.pipeline.zero_shot", return_value={"war": 0.9})

    recognition = Recognition(artist="Океан Ельзи", title="Обійми", shazam_key="99")
    result = await execute_analysis_pipeline(
        "t.mp3", "file.mp3", AnalysisOptions(recognition=recognition, skip_recognition=True)
    )

    assert result.language == "uk"
    assert result.themes == []
    # zero_shot_single_label may be called once for genre (artist - title), NOT for lyrics mood
    assert zs_multi.call_count == 0
    assert all("This song is {}." not in str(c) for c in zs_single.call_args_list)
