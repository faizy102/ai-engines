# xy-translate

Internal machine-translation service: Python 3.12, FastAPI and CTranslate2 (INT8, CPU).
It installs Hugging Face translation models (download, then conversion to CTranslate2
INT8), loads them lazily with an LRU limit, and translates batches of plain-text segments.

The XY AI API sits in front of it. That API handles users, tag/placeholder protection,
glossaries, caching and scheduling. This service translates the strings it receives and
changes nothing else. Leading and trailing whitespace of each segment is kept. Empty
segments are returned unchanged.

Supported model families (`xy_translate/adapters/`):

| Family | Repos | Languages |
| --- | --- | --- |
| `m2m100` | `facebook/m2m100_418M`, `facebook/m2m100_1.2B` | 100, any-to-any (MIT) |
| `marian` | `Helsinki-NLP/opus-mt-*` | pairs from the repo name; multi-target models use `>>xx<<` tokens |
| `nllb` | `facebook/nllb-200-*` | 202, any-to-any (CC-BY-NC-4.0: refused unless `MT_ALLOW_NON_COMMERCIAL=true`) |

Language codes on the API are canonical: lowercase ISO 639-1 where one exists, otherwise
ISO 639-3 (`ast`, `ceb`). A script subtag is added only when it is not the language's
default (`zh` = Simplified, `zh-Hant`). OPUS-MT region tokens become `pt-BR`. Inputs are
normalized (`eng` and `EN` both become `en`, `zho_Hant` becomes `zh-Hant`). The mapping
tables are in `xy_translate/languages.py`.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `MT_MODELS_DIR` | `/models` | Installed models: `<dir>/<id>/` (CT2 model, `tokenizer/`, `meta.json`) |
| `MT_API_TOKEN` | unset | If set, every endpoint except `GET /health` needs `Authorization: Bearer <token>` |
| `MT_MAX_LOADED_MODELS` | `2` | LRU limit of models in memory |
| `MT_IDLE_UNLOAD_SECONDS` | `900` | Unload models idle this long (`0` disables) |
| `MT_INTRA_THREADS` / `MT_INTER_THREADS` | `2` / `1` | CTranslate2 threads per model |
| `MT_MAX_BATCH_SIZE` | `16` | Segments per CTranslate2 batch |
| `MT_BEAM_SIZE` | `2` | Default beam size |
| `MT_MAX_INPUT_TOKENS` | `256` | Longer segments are truncated (`truncated: true`) |
| `MT_MAX_SEGMENTS_PER_REQUEST` | `64` | 413 above this |
| `MT_MAX_CONCURRENT_REQUESTS` | `2` | Concurrent translate calls; extra requests wait |
| `MT_ALLOW_NON_COMMERCIAL` | `false` | Allow installing non-commercial models (NLLB) |
| `MT_INSTALL_ALLOWLIST` | `facebook/m2m100_418M,facebook/m2m100_1.2B,Helsinki-NLP/opus-mt-*,facebook/nllb-200-*` | Case-sensitive globs of installable repos |
| `HF_TOKEN` | unset | Passed to huggingface_hub |
| `HF_HOME` | `<MT_MODELS_DIR>/.hf-cache` | huggingface_hub home (settings, xet logs). Downloads go to `<MT_MODELS_DIR>/.tmp-*-download` and are deleted after each install |
| `PORT`, `LOG_LEVEL` | `8000`, `info` | |
| `MALLOC_ARENA_MAX` | `2` (set in the image) | glibc malloc arenas. Keeps the server about 150-200 MB smaller after translating, with no measured speed cost |

## Endpoints

Errors are always `{"error": {"code": "...", "message": "..."}}`.

| Method and path | Notes |
| --- | --- |
| `GET /health` | `{"status":"ok","version":"0.1.0"}`, no auth |
| `GET /v1/catalog` | Suggested models (license is a hint; the installer re-reads it) |
| `GET /v1/models`, `GET /v1/models/{id}` | Installed models plus installs in progress or failed |
| `POST /v1/models/install` | `{repo, revision?, force?}`. Returns 202 `{id, status:"installing"}`. Errors: 400 `NOT_ALLOWLISTED`, 403 `LICENSE_NOT_ALLOWED`, 409 `INSTALL_IN_PROGRESS` or `ALREADY_INSTALLED` |
| `DELETE /v1/models/{id}` | Unload and delete |
| `POST /v1/models/{id}/load`, `/unload` | `{"ok":true,"load_ms":n}`; unload also returns `was_loaded` |
| `POST /v1/translate` | `{model, source_lang, target_lang, segments[], beam_size?, num_hypotheses?, max_decoding_length?}` |
| `POST /v1/detect` | `{texts[], candidates?}` uses py3langid |
| `GET /v1/metrics` | Process, cgroup memory, loaded models, counters |

Example:

```sh
curl -s localhost:8000/v1/translate -H 'content-type: application/json' -d '{
  "model": "m2m100_418m", "source_lang": "en", "target_lang": "de",
  "segments": ["Hello world!", "", "How are you?"]}'
```

Segment handling (plain text only, no markup parsing):

- Empty and whitespace-only segments are returned unchanged and never reach the model.
- Leading and trailing whitespace is copied to the output unchanged.
- Line breaks inside a segment (`\n`, `\r\n`, `\u2028` and the other `str.splitlines()`
  breaks) are kept. Each non-blank line is translated on its own, so a sentence split across
  lines is translated as two pieces. A request may hold at most
  `4 x MT_MAX_SEGMENTS_PER_REQUEST` non-blank lines (413 otherwise).
- Segments longer than `MT_MAX_INPUT_TOKENS` are cut at that many tokens and flagged
  `truncated: true`. The rest of the segment is not translated.
- `score` is the CTranslate2 hypothesis score: the mean log-probability per output token
  (closer to 0 is more confident). For a multi-line segment it is the mean over its lines,
  weighted by output tokens.

## Installing a model

Over HTTP (runs in the background; poll `GET /v1/models/{id}` for `status`/`progress`):

```sh
curl -s -X POST localhost:8000/v1/models/install -H 'content-type: application/json' \
  -d '{"repo": "facebook/m2m100_418M"}'
```

Or with the CLI inside the container (same code path):

```sh
docker exec -it <container> python -m xy_translate.cli install Helsinki-NLP/opus-mt-en-de
docker exec -it <container> python -m xy_translate.cli list
docker exec -it <container> python -m xy_translate.cli remove opus-mt-en-de
```

Each install runs in a child process, one install at a time. The child downloads only the
weights and tokenizer files, converts them with
`TransformersConverter(load_as_float16=True, low_cpu_mem_usage=True)` to INT8, writes into
`<MT_MODELS_DIR>/.tmp-*`, and the result is renamed into place.

Memory: across six runs on arm64, the converter peaked at 2.4-3.1 GiB RSS for
`facebook/m2m100_418M`; OPUS-MT models peaked at 1.0-1.1 GiB. The spread is real: part
of the RSS is the memory-mapped checkpoint, which the kernel drops under memory pressure.
`facebook/m2m100_1.2B` will need much more (not measured). When conversion starts, the
service compares the free cgroup memory with an estimate (800 MB + 0.95 x weight bytes) and
unloads idle models if it does not fit. With a 3 GB container limit, an m2m100_418M install
still reached the limit and swapped (about 0.75 GB) even with no models loaded, and took about
2.5 minutes to convert. Give installs about 4 GB: raise the container limit, or install from a
one-off container that shares the volume, for example:

```sh
docker run --rm --memory 4g -v xy-translate-models:/models xy-translate \
  python -m xy_translate.cli install facebook/m2m100_418M
```

The running service sees the new model on the next request (`GET /v1/models` reads the disk).

## Running

```sh
docker build -t xy-translate services/translate
docker run -d --name xy-translate -p 127.0.0.1:8000:8000 --memory 3g \
  -v xy-translate-models:/models xy-translate
```

## Tests

The tests need no network, models or torch. They use a stub adapter.

```sh
cd services/translate
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt -r requirements-dev.txt
.venv/bin/pytest
```

COMET scoring of exported results is an offline helper. `unbabel-comet` is not in the
image:

```sh
python -m xy_translate.comet_score --input results.jsonl   # lines of {"src","mt","ref"}
```
