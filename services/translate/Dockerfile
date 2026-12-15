# syntax=docker/dockerfile:1
# xy-translate: internal MT service (FastAPI + CTranslate2, CPU only).
# Build context: services/translate. Builds on linux/amd64 and linux/arm64.
FROM python:3.12-slim-bookworm

ARG TORCH_VERSION=2.15.0

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_ROOT_USER_ACTION=ignore

WORKDIR /app

# CPU-only torch, needed only by the CTranslate2 converter when installing models.
# Its C++ headers and C++ test binaries (~170 MB) are not needed at runtime.
RUN pip install --no-deps --index-url https://download.pytorch.org/whl/cpu "torch==${TORCH_VERSION}+cpu" \
 && cd /usr/local/lib/python3.12/site-packages/torch \
 && rm -rf include test \
 && find bin -maxdepth 1 -type f \( -name '*Test' -o -name 'test_*' -o -name 'protoc*' \) -delete

COPY requirements.txt .
RUN pip install --no-deps -r requirements.txt \
 && pip check

RUN groupadd --system --gid 10001 app \
 && useradd --system --uid 10001 --gid app --home-dir /home/app --create-home --shell /usr/sbin/nologin app \
 && mkdir -p /models \
 && chown app:app /models

COPY xy_translate ./xy_translate

# MALLOC_ARENA_MAX=2: fewer glibc arenas for the CTranslate2 worker threads, smaller RSS.
ENV MT_MODELS_DIR=/models \
    PORT=8000 \
    HOME=/home/app \
    MALLOC_ARENA_MAX=2

USER app
VOLUME ["/models"]
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["python", "-c", "import os, urllib.request; urllib.request.urlopen('http://127.0.0.1:%s/health' % os.environ.get('PORT', '8000'), timeout=4)"]

# One uvicorn worker: models live in process memory and are shared by all requests.
CMD ["python", "-m", "xy_translate"]
