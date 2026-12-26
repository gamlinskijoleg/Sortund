# AI worker (FastAPI + ONNX, Python 3.11)

- New env variable: `app/core/settings.py`, `.env.example` and the worker's env file on the server.
- The image has no ffmpeg and no `transformers`: decode audio in-process (libsndfile, PyAV for `.m4a` in
  `app/ml/features.py`) and tokenize with `tokenizers`.
- The genre model's features are the Discogs-EffNet embedding (`app/ml/effnet.py`), in training and
  inference alike. A feature change means: rebuild `base_dataset.npz`, retrain (`scripts/`, commands in
  `docs/ai-models.md`), new model version; the backend refuses to swap versions of different `feature_size`.
- Genre-model versions `app/ml/genre_models/vN.*` are made by training and immutable: use the next free
  `vN`. A version is activated only if accuracy and macro-F1 are not worse than the active one (REQ 75).
- Measure every model or threshold change with `scripts/benchmark.py` (`docs/ai-models.md`, Benchmark): tune on the
  dev half, report on the test half. Anything trained on benchmark labels (`scripts/train_gender_model.py`)
  uses the dev half only, or the test half stops being a fair check.
- LRCLIB (HTTP 429) and Deezer (error code 4) rate-limit, and a batch analysis hits the limits: wait
  them out instead of treating the answer as "not found". The iTunes search allows about 20 requests a
  minute (HTTP 403 past that); its year only corrects Apple's and Deezer's, so a refused search is skipped.
- Results are cached per (fingerprint, model version): a format change leaves old cache rows without the
  new fields.
- ONNX models come from the Hugging Face repository in `app/ml/models.py`, pinned by `MODELS_REVISION`. Tags are
  immutable: changed models get the next tag (`docs/ai-models.md`), never a file copied to the server.
- Not in git: `data/` (GTZAN, the labelled library, `data/models/` to publish).
