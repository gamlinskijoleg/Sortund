"""ONNX model sessions: an NLI model for zero-shot text tagging; Discogs-EffNet for the audio (``audio_tags``)."""

import logging
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
import onnxruntime as ort
from huggingface_hub import snapshot_download
from tokenizers import Tokenizer

from app.core.settings import settings
from app.ml import audio_tags

logger = logging.getLogger("sortund-ai-pipeline")

LOCAL_MODEL_DIR = Path(__file__).resolve().parent / "model"
HF_MODEL_REPO = "gamlinskijoleg/sortund-models"
TEXT_MODEL_FILE = Path("text_zero_shot") / "model.onnx"
TOKENIZER_FILE = "tokenizer.json"
TOKENIZER_PAD = "<pad>"
# Longest premise + hypothesis pair in tokens; the premise (lyrics) is cut, the hypothesis is kept.
MAX_TOKENS = 256


@dataclass
class _LoadedModels:
    text_session: ort.InferenceSession | None = None
    text_tokenizer: Tokenizer | None = None


_models = _LoadedModels()

# MNLI (Natural Language Inference) models output 3 raw scores ("logits") for every text pair:
#   0 = contradiction (the hypothesis disagrees with the premise),
#   1 = neutral       (not enough information — ignored by zero-shot classification),
#   2 = entailment    (the hypothesis logically follows from the premise).
_CONTRADICTION = 0
_ENTAILMENT = 2


class ModelNotReadyError(RuntimeError):
    """Raised when a required ONNX model failed to load."""


def models_ready() -> bool:
    """True when the audio models and the NLI model with its tokenizer are loaded and ready to serve."""
    return audio_tags.loaded() and _models.text_session is not None and _models.text_tokenizer is not None


def _model_dir() -> Path | None:
    """Directory holding both ONNX models: the bundled one, or a Hugging Face snapshot downloaded on demand."""
    if (LOCAL_MODEL_DIR / TEXT_MODEL_FILE).exists():
        return LOCAL_MODEL_DIR
    logger.info("Local models not found. Starting download from Hugging Face Model Hub...")
    try:
        downloaded = Path(snapshot_download(repo_id=HF_MODEL_REPO, token=settings.HF_TOKEN or None))
    except Exception:
        logger.exception("Failed to download models from Hugging Face Hub")
        return None
    logger.info("Models successfully loaded into cache: %s", downloaded)
    return downloaded


class TokenizerPadError(RuntimeError):
    def __init__(self, path: Path) -> None:
        super().__init__(f"{TOKENIZER_PAD} is not in the vocabulary of {path}")


def load_tokenizer(path: Path) -> Tokenizer:
    """Loads the text model's tokenizer (words -> integer token IDs for ONNX).

    Settings match Hugging Face's ``tokenizer(..., truncation="only_first", padding=True)``:
    - ``only_first`` trims the long lyrics (first text) to fit ``MAX_TOKENS``, never the short
      hypothesis ("This song is about love.") so the question itself is never cut off.
    - ``padding`` pads shorter rows in a batch with ``<pad>`` so all rows share one matrix width.
    """
    tokenizer = Tokenizer.from_file(str(path))
    pad_id = tokenizer.token_to_id(TOKENIZER_PAD)
    if pad_id is None:
        raise TokenizerPadError(path)
    tokenizer.enable_truncation(max_length=MAX_TOKENS, strategy="only_first")
    tokenizer.enable_padding(pad_id=pad_id, pad_token=TOKENIZER_PAD)
    return tokenizer


def load_onnx_models() -> None:
    """Loads ONNX models into memory. If files are missing, downloads them from the HF Model Hub."""
    model_dir = _model_dir()
    if model_dir is None:
        return

    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 2
    opts.inter_op_num_threads = 2
    opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL

    text_path = model_dir / TEXT_MODEL_FILE
    if text_path.exists():
        try:
            tokenizer = load_tokenizer(text_path.parent / TOKENIZER_FILE)
            session = ort.InferenceSession(str(text_path), sess_options=opts, providers=["CPUExecutionProvider"])
            _models.text_tokenizer = tokenizer
            _models.text_session = session
            logger.info("Text zero-shot ONNX successfully loaded.")
        except Exception:
            logger.exception("Error initializing text model")

    try:
        audio_tags.load(settings.ESSENTIA_MODEL_DIR, settings.ESSENTIA_CACHE_DIR)
        logger.info("Discogs-EffNet and its heads successfully loaded.")
    except Exception:
        logger.exception("Error initializing the audio models")


def _nli_logits(
    premise: str,
    hypotheses: dict[str, str],
    template: str,
) -> tuple[list[str], np.ndarray] | None:
    """Runs one ONNX batch for ``(premise, hypothesis)`` pairs and returns raw ``(N, 3)`` logits.

    Each row in the batch tests one candidate label against the same text, e.g.:
      premise    = "I miss you every night..."
      hypothesis = "This music is sad and melancholic."
    ``input_ids`` holds token IDs; ``attention_mask`` is 1 for real tokens and 0 for ``<pad>``.
    """
    session, tokenizer = _models.text_session, _models.text_tokenizer
    if session is None or tokenizer is None or not premise.strip() or not hypotheses:
        return None

    labels = list(hypotheses.keys())
    try:
        pairs = [(premise, template.format(hypotheses[label])) for label in labels]
        encodings = tokenizer.encode_batch(pairs)
        feed = {
            "input_ids": np.array([e.ids for e in encodings], dtype=np.int64),
            "attention_mask": np.array([e.attention_mask for e in encodings], dtype=np.int64),
        }
        outputs: Any = session.run(None, feed)
        logits = np.asarray(outputs[0], dtype=np.float64)
    except Exception:
        logger.exception("Zero-shot text classification failure")
        return None
    return labels, logits


def zero_shot(
    premise: str,
    hypotheses: dict[str, str],
    template: str = "This music is {}.",
) -> dict[str, float]:
    """Multi-label zero-shot classification (e.g. themes: a song can be about love AND war).

    Scores each label independently via a 2-class softmax over ``[contradiction, entailment]``
    (dropping the neutral logit, matching Hugging Face's zero-shot-classification pipeline).
    """
    result = _nli_logits(premise, hypotheses, template)
    if result is None:
        return {}
    labels, logits = result
    pair = logits[:, [_CONTRADICTION, _ENTAILMENT]]
    # Subtract the row max before exp() for numerical stability (prevents overflow).
    pair -= pair.max(axis=1, keepdims=True)
    probs = np.exp(pair)
    probs /= probs.sum(axis=1, keepdims=True)
    return {label: float(probs[i, 1]) for i, label in enumerate(labels)}
