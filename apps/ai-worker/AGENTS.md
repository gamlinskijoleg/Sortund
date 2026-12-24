# AI worker (FastAPI + ONNX, Python 3.11)

- New env variable: `app/core/settings.py`, `.env.example` and `~/sortund/worker.env` on the server.
- The image has no ffmpeg and no `transformers`: decode audio in-process (libsndfile, PyAV for `.m4a` in
  `app/ml/features.py`) and tokenize with `tokenizers`.
- The genre model's features are the Discogs-EffNet embedding (`app/ml/effnet.py`), in training and
  inference alike. A feature change means: rebuild `base_dataset.npz`, retrain (`scripts/`, commands in
  `README.md`), new model version; the backend refuses to swap versions of different `feature_size`.
- Genre-model versions `app/ml/genre_models/vN.*` are made by training and immutable: use the next free
  `vN`. A version is activated only if accuracy and macro-F1 are not worse than the active one (REQ 75).
- Thresholds in `app/core/settings.py` are calibrated on the labelled library (`data/library`): re-check
  there after changing a model.
- LRCLIB (HTTP 429) and Deezer (error code 4) rate-limit, and a batch analysis hits the limits: wait
  them out instead of treating the answer as "not found".
- Results are cached per (fingerprint, model version): a format change leaves old cache rows without the
  new fields.
- Not in git: `data/` (GTZAN, the labelled library) and `app/ml/model/` (ONNX models; on the server
  `~/sortund/models`).
