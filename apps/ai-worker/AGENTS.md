# AI worker (FastAPI + ONNX, Python 3.11)

- New env variable: `app/core/settings.py`, `.env.example` and `~/sortund/worker.env` on the server.
- The image has no ffmpeg and no `transformers`: decode audio in-process (libsndfile, PyAV for `.m4a` in
  `app/ml/features.py`) and tokenize with `tokenizers`.
- `app/ml/features.py` feeds both training and inference. A feature-vector change means: rebuild
  `base_dataset.npz`, retrain (`scripts/`, commands in `README.md`), new model version.
- Genre-model versions `app/ml/genre_models/vN.*` are made by training and immutable: use the next free
  `vN`. A version is activated only if accuracy and macro-F1 are not worse than the active one (REQ 75).
- Thresholds in `app/core/settings.py` are calibrated on GTZAN: re-check on real tracks after changing.
- Results are cached per (fingerprint, model version): a format change leaves old cache rows without the
  new fields.
- Not in git: `data/` (GTZAN) and `app/ml/model/` (ONNX models; on the server `~/sortund/models`).
