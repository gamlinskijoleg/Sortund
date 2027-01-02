import asyncio
import hmac
import logging
import tempfile
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated

import av
import librosa
import numpy as np
import soundfile as sf
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile, status
from pydantic import ValidationError

from app.core.logger import setup_logging
from app.core.settings import settings
from app.ml.genre_model import FEATURE_SIZE, LabeledFeatures, registry
from app.ml.models import ModelNotReadyError, load_onnx_models, models_ready
from app.schemas.analysis import (
    AnalyzeForm,
    AnalyzeResult,
    FingerprintResult,
    Health,
    ModelExport,
    ModelInfo,
    ModelStored,
    Recognition,
    ThemesRequest,
    ThemesResult,
    TrainRequest,
    TrainResponse,
    UploadModelRequest,
)
from app.schemas.names import NameLookupRequest, NameLookupResponse, NameLookupResult
from app.services.name_lookup import NameQuery, lookup_names
from app.services.pipeline import (
    AnalysisOptions,
    GenreModelMissingError,
    execute_analysis_pipeline,
    find_themes,
    fingerprint_track,
)
from app.services.shazam import close_shazam

setup_logging()
logger = logging.getLogger("sortund-ai-pipeline")

SUPPORTED_EXTENSIONS = (".mp3", ".wav", ".m4a", ".ogg", ".flac")
# The backend accepts fragments up to 12 MB (MAX_FRAGMENT_BYTES) and forwards them unchanged.
MAX_UPLOAD_BYTES = 12 * 1024 * 1024
_DECODE_ERRORS = (av.FFmpegError, sf.LibsndfileError, librosa.ParameterError)


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    load_onnx_models()
    yield
    await close_shazam()


app = FastAPI(
    title="Sortund AI Worker",
    version="2.0.0",
    description="Audio fingerprinting, metadata lookup and multi-model tag extraction for music tracks.",
    lifespan=lifespan,
)


def verify_token(x_worker_token: Annotated[str | None, Header()] = None) -> None:
    """Requests from the backend carry a shared secret when WORKER_TOKEN is configured."""
    if settings.WORKER_TOKEN and (
        x_worker_token is None or not hmac.compare_digest(x_worker_token, settings.WORKER_TOKEN)
    ):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid worker token.")


Authorized = [Depends(verify_token)]
AudioFile = Annotated[UploadFile, File()]


def cleanup_temp_file(path: str) -> None:
    try:
        Path(path).unlink(missing_ok=True)
    except OSError as e:
        logger.warning("Failed to delete temporary file %s: %s", path, e)


@asynccontextmanager
async def uploaded_temp_file(file: UploadFile) -> AsyncIterator[tuple[str, str]]:
    """Writes an uploaded audio fragment to a temp file and guarantees cleanup even on errors."""
    filename = file.filename or "unknown.mp3"
    if not filename.lower().endswith(SUPPORTED_EXTENSIONS):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Unsupported audio format.")
    contents = await file.read()
    await file.close()
    if len(contents) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=status.HTTP_413_CONTENT_TOO_LARGE, detail="File too large.")

    with tempfile.NamedTemporaryFile(suffix=Path(filename).suffix.lower(), delete=False) as buffer:
        temp_path = buffer.name
        buffer.write(contents)
    try:
        yield temp_path, filename
    finally:
        cleanup_temp_file(temp_path)


@app.post("/v1/fingerprint", dependencies=Authorized)
async def fingerprint(file: AudioFile) -> FingerprintResult:
    """Cheap step: recognises the track and computes its fingerprint (used as the cache key)."""
    async with uploaded_temp_file(file) as (temp_path, filename):
        try:
            return await fingerprint_track(temp_path, filename)
        except _DECODE_ERRORS as e:
            logger.warning("Unreadable audio for fingerprint (%s): %s", filename, e)
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Invalid or unreadable audio file."
            ) from e
        except Exception as e:
            logger.exception("Fingerprint failure")
            raise HTTPException(status_code=500, detail="Failed to fingerprint the track.") from e


@app.post("/v1/analyze-track", dependencies=Authorized)
async def analyze_track(form: Annotated[AnalyzeForm, Form()]) -> AnalyzeResult:
    """Full analysis: metadata, genre, mood, instruments, vocals, language, lyrics, themes, BPM and key."""
    try:
        parsed_recognition = Recognition.model_validate_json(form.recognition) if form.recognition else None
    except ValidationError as e:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Invalid recognition payload."
        ) from e

    async with uploaded_temp_file(form.file) as (temp_path, filename):
        logger.info("Received file for analysis: %s", filename)
        try:
            return await execute_analysis_pipeline(
                temp_path,
                filename,
                AnalysisOptions(
                    model_version=form.model_version,
                    recognition=parsed_recognition,
                    skip_recognition=form.skip_recognition or parsed_recognition is not None,
                    skip_themes=form.skip_themes,
                    fingerprint=form.fingerprint,
                    name_hint=(form.artist_hint or "", form.title_hint) if form.title_hint else None,
                ),
            )
        except GenreModelMissingError as e:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"genre_model_missing:{e.version}") from e
        except ModelNotReadyError as e:
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(e)) from e
        except _DECODE_ERRORS as e:
            logger.warning("Unreadable audio for analysis (%s): %s", filename, e)
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Invalid or unreadable audio file."
            ) from e
        except Exception as e:
            logger.exception("Analysis of %s failed", filename)
            raise HTTPException(status_code=500, detail="An internal error occurred during track analysis.") from e


@app.post("/v1/themes", dependencies=Authorized)
async def lyrics_themes(request: ThemesRequest) -> ThemesResult:
    """Themes of the lyrics, for an analysis made with ``skip_themes``."""
    return ThemesResult(themes=await find_themes(request.lyrics))


@app.post("/v1/lookup-names", dependencies=Authorized)
async def lookup_track_names(request: NameLookupRequest) -> NameLookupResponse:
    """Artist / title for file names the app could not split offline (music catalogue search)."""
    results = await lookup_names(
        [NameQuery(item.query, item.is_cover, item.artist, item.title) for item in request.items]
    )
    return NameLookupResponse(
        results=[NameLookupResult(artist=r.artist, title=r.title, source=r.source) for r in results]
    )


@app.get("/v1/genre-models", dependencies=Authorized)
async def list_genre_models() -> list[ModelInfo]:
    return [ModelInfo(version=v, metrics=registry.metrics(v)) for v in registry.list_versions()]


@app.get("/v1/genre-models/{version}", dependencies=Authorized)
async def export_genre_model(version: str) -> ModelExport:
    try:
        exists = registry.has(version)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    if not exists:
        raise HTTPException(status_code=404, detail="Model version not found.")
    return ModelExport(version=version, metrics=registry.metrics(version), weights_b64=registry.export_b64(version))


@app.put("/v1/genre-models/{version}", dependencies=Authorized)
async def upload_genre_model(version: str, body: UploadModelRequest) -> ModelStored:
    """Restores a model version (the backend keeps the weights of every version in its database)."""
    try:
        registry.import_b64(version, body.weights_b64, body.metrics)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    return ModelStored(version=version, status="stored")


@app.post("/v1/genre-models/train", dependencies=Authorized)
async def train_genre_model(body: TrainRequest) -> TrainResponse:
    """Trains a new version on the base dataset plus user corrections and evaluates it on the test split."""
    samples = [s for s in body.samples if len(s.features) == FEATURE_SIZE]
    corrections = (
        LabeledFeatures(np.asarray([s.features for s in samples], dtype=np.float32), [s.label for s in samples])
        if samples
        else None
    )
    try:
        _, metrics = await asyncio.to_thread(registry.train, body.version, corrections)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except FileNotFoundError:
        raise HTTPException(status_code=503, detail="Base dataset is missing on the worker.") from None
    return TrainResponse(version=body.version, metrics=metrics, weights_b64=registry.export_b64(body.version))


@app.get("/health", status_code=status.HTTP_200_OK)
async def health_check() -> Health:
    """Readiness check: 200 only once the required ONNX models are loaded."""
    if not models_ready():
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="ONNX models are not loaded.",
        )
    return Health(status="ok", message="Sortund AI Worker is healthy.")
