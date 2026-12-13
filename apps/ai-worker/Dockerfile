FROM python:3.11-slim

# Install uv (pinned: version and digest)
COPY --from=ghcr.io/astral-sh/uv:0.11.23@sha256:d0a0a753ab981624b49c97abc98821c1c09f4ca69d1ef5cee69c501be3d88479 /uv /uvx /bin/

# Install system dependencies. No ffmpeg: formats libsndfile cannot read (AAC in .m4a) are decoded
# with the FFmpeg libraries bundled in PyAV (app/ml/features.py), Shazam decodes in its Rust core.
RUN apt-get update && apt-get install -y --no-install-recommends \
    libsndfile1 \
    && rm -rf /var/lib/apt/lists/*

# Create user
RUN useradd -m -u 1000 user
USER user
# UV_PYTHON_DOWNLOADS=never: use the image's Python instead of downloading a second copy.
# UV_NO_CACHE: wheels are not kept in the image (the cache was ~0.8 GB).
ENV HOME=/home/user \
    PATH=/home/user/.local/bin:$PATH \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    UV_NO_CACHE=1 \
    OMP_NUM_THREADS=2 \
    OPENBLAS_NUM_THREADS=2 \
    TOKENIZERS_PARALLELISM=false

WORKDIR $HOME/app

# Model caches (Hugging Face, Whisper) live here; created by `user` so a mounted volume inherits the ownership.
RUN mkdir -p $HOME/.cache

# Install dependencies using uv
COPY --chown=user pyproject.toml uv.lock ./
RUN uv sync --frozen --no-install-project --no-dev

# Copy code
COPY --chown=user . .
RUN uv sync --frozen --no-dev

# Change port to 8000 (standard for local development)
EXPOSE 8000

# Run via uv run uvicorn
CMD ["uv", "run", "--no-sync", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
