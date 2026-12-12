"""ONNX model sessions: AST audio tagger (AudioSet, 527 classes) and an NLI model for zero-shot text tagging."""

import logging
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
import onnxruntime as ort
from huggingface_hub import snapshot_download
from tokenizers import Tokenizer

from app.core.settings import settings
from app.ml.features import NUM_AUDIOSET_CLASSES, ast_input_from_waveform, split_ast_windows

logger = logging.getLogger("sortund-ai-pipeline")

LOCAL_MODEL_DIR = Path(__file__).resolve().parent / "model"
HF_MODEL_REPO = "gamlinskijoleg/sortund-models"
TEXT_MODEL_FILE = Path("text_zero_shot") / "model.onnx"
TOKENIZER_FILE = "tokenizer.json"
TOKENIZER_PAD = "<pad>"
# Longest premise + hypothesis pair in tokens; the premise (lyrics) is cut, the hypothesis is kept.
MAX_TOKENS = 256
AUDIO_MODEL_FILE = Path("audio_tagger") / "model.onnx"


@dataclass
class _LoadedModels:
    text_session: ort.InferenceSession | None = None
    text_tokenizer: Tokenizer | None = None
    audio_session: ort.InferenceSession | None = None


_models = _LoadedModels()

# Index of the "contradiction" and "entailment" logits of the MNLI head.
_CONTRADICTION = 0
_ENTAILMENT = 2
# Lower bound for probabilities before taking the log (avoids log(0)).
_MIN_PROBABILITY = 1e-6
_VERSION_SUFFIX_RE = re.compile(
    r"[\(\[][^\)\]]*(?:version|remix|edit|mix|master|feat|ft)[^\)\]]*[\)\]]",
    flags=re.IGNORECASE,
)


def _model_dir() -> Path | None:
    """Directory holding both ONNX models: the bundled one, or a Hugging Face snapshot downloaded on demand."""
    if (LOCAL_MODEL_DIR / TEXT_MODEL_FILE).exists() and (LOCAL_MODEL_DIR / AUDIO_MODEL_FILE).exists():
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
    """The NLI model's fast tokenizer, set up like ``tokenizer(..., truncation="only_first", padding=True)``."""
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
            _models.text_session = ort.InferenceSession(
                str(text_path), sess_options=opts, providers=["CPUExecutionProvider"]
            )
            _models.text_tokenizer = load_tokenizer(text_path.parent / TOKENIZER_FILE)
            logger.info("Text zero-shot ONNX successfully loaded.")
        except Exception:
            logger.exception("Error initializing text model")

    audio_path = model_dir / AUDIO_MODEL_FILE
    if audio_path.exists():
        try:
            _models.audio_session = ort.InferenceSession(
                str(audio_path), sess_options=opts, providers=["CPUExecutionProvider"]
            )
            logger.info("Audio AST ONNX successfully loaded.")
        except Exception:
            logger.exception("Error initializing audio model")


def audioset_probabilities(y: np.ndarray) -> np.ndarray:
    """AudioSet class probabilities averaged over up to three 10-second windows of ``y``."""
    if _models.audio_session is None or y.size == 0:
        return np.zeros(NUM_AUDIOSET_CLASSES, dtype=np.float32)
    batch = np.stack([ast_input_from_waveform(w) for w in split_ast_windows(y)])
    outputs: Any = _models.audio_session.run(None, {"input_values": batch})
    logits = np.asarray(outputs[0], dtype=np.float32)
    return (1.0 / (1.0 + np.exp(-logits))).mean(axis=0).astype(np.float32)


def clean_text_for_zero_shot(text: str) -> str:
    return " ".join(_VERSION_SUFFIX_RE.sub("", text).split()).strip()


def zero_shot(
    premise: str,
    hypotheses: dict[str, str],
    template: str = "This music is {}.",
) -> dict[str, float]:
    """Multi-label zero-shot classification: entailment probability (0..1) for every hypothesis."""
    session, tokenizer = _models.text_session, _models.text_tokenizer
    if session is None or tokenizer is None or not premise.strip() or not hypotheses:
        return {}

    labels = list(hypotheses.keys())
    try:
        encodings = tokenizer.encode_batch([(premise, template.format(hypotheses[label])) for label in labels])
        feed = {
            "input_ids": np.array([e.ids for e in encodings], dtype=np.int64),
            "attention_mask": np.array([e.attention_mask for e in encodings], dtype=np.int64),
        }
        outputs: Any = session.run(None, feed)
        logits = np.asarray(outputs[0], dtype=np.float64)
        pair = logits[:, [_CONTRADICTION, _ENTAILMENT]]
        pair -= pair.max(axis=1, keepdims=True)
        probs = np.exp(pair)
        probs /= probs.sum(axis=1, keepdims=True)
    except Exception:
        logger.exception("Zero-shot text classification failure")
        return {}
    return {label: float(probs[i, 1]) for i, label in enumerate(labels)}


def zero_shot_single_label(
    premise: str, hypotheses: dict[str, str], template: str = "This music is {}."
) -> dict[str, float]:
    """Single-label variant: entailment logits normalised with softmax across all hypotheses."""
    multi = zero_shot(premise, hypotheses, template)
    if not multi:
        return {}
    values = np.asarray(list(multi.values()))
    logits = np.log(np.clip(values, _MIN_PROBABILITY, 1.0))
    exp = np.exp(logits - logits.max())
    exp /= exp.sum()
    return {label: float(p) for label, p in zip(multi.keys(), exp, strict=True)}


def top_labels(probs: dict[str, float], limit: int) -> list[str]:
    return [k for k, _ in sorted(probs.items(), key=lambda kv: kv[1], reverse=True)[:limit]]
