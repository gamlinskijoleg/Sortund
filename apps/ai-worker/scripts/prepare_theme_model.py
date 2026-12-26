"""Builds the lyrics-theme model in data/models/themes_nli, ready to publish (docs/ai-models.md).

MoritzLaurer/bge-m3-zeroshot-v2.0 (MIT): a multilingual zero-shot NLI model (XLM-RoBERTa large) that
reads Ukrainian lyrics as well as English. Its official ONNX export is quantised to int8: 4x smaller
(570 MB) and twice as fast on a CPU, at the same accuracy on a hand-labelled set of library lyrics.

    uv run python -m scripts.prepare_theme_model
"""

import shutil
from pathlib import Path

from huggingface_hub import snapshot_download
from onnxruntime.quantization import QuantType, quantize_dynamic

from app.ml.models import TEXT_MODEL_FILE

REPO = "MoritzLaurer/bge-m3-zeroshot-v2.0"
REVISION = "9abf1c8aaeb82a2447809c20753ed0b106b76652"
# A plain copy: onnx refuses weights reached through the Hugging Face cache's symbolic links.
DOWNLOAD_DIR = Path("data") / "bge-m3-zeroshot-v2.0"
MODELS_DIR = Path("data") / "models"


def main() -> None:
    snapshot_download(REPO, revision=REVISION, allow_patterns=["onnx/*"], local_dir=DOWNLOAD_DIR)
    source = DOWNLOAD_DIR / "onnx"
    target = MODELS_DIR / TEXT_MODEL_FILE
    target.parent.mkdir(parents=True, exist_ok=True)
    quantize_dynamic(source / "model.onnx", target, weight_type=QuantType.QInt8)
    shutil.copy(source / "tokenizer.json", target.parent / "tokenizer.json")
    print(f"Wrote {target} ({target.stat().st_size / 1e6:.0f} MB)")


if __name__ == "__main__":
    main()
