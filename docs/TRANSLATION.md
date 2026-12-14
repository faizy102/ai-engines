# XY Translate: design (not implemented yet)

A dedicated translation engine for XY AI. This document is the design; nothing here is built in
Phase 1 beyond the hooks noted below. It is recommended as the next track after Phase 1.

## Goals

- Fast, cheap machine translation on CPU for bulk and interactive use.
- LLM-assisted steps on top: translate with context, post-edit, proofread and QA.
- Keep markup, tags and placeholders intact.
- Share the host's CPU and memory with the LLM safely.
- Make no quality claims without evaluation on representative data.

## Components

```mermaid
flowchart LR
  C[Client / LingoFlow] -->|/v1/translate...| A[XY AI API]
  A -->|auth, tenancy, usage, scheduling| A
  A -->|internal HTTP| T[xy-translate: FastAPI + CTranslate2]
  A -->|LLM steps| G[Inference gateway → Ollama]
  K[worker] -->|batch jobs, BACKGROUND priority| T
  T --- M[(MT models, INT8)]
```

- **xy-translate** (new service, Python 3.12, FastAPI, CTranslate2): loads converted INT8 models,
  exposes an internal-only API (no public port, like Ollama). It does no authentication or tenancy;
  the XY AI API does.
- **XY AI API**: public endpoints, authentication, API key scopes (new `translate` scope), usage
  records (`kind = TRANSLATION`), and scheduling: it acquires a slot in the shared `host` pool before
  calling the MT service, so MT and LLM requests queue together on the same CPU budget.
- **worker**: batch and document jobs (BullMQ), progress, cancellation.

## Models and licensing

Licenses must be confirmed on each model card before enabling a model for commercial use; the
platform will record the license per model and refuse commercial enablement for non-commercial ones.

| Model | License (as published) | Use |
| --- | --- | --- |
| M2M100 418M (`facebook/m2m100_418M`) | MIT | Default many-to-many engine (100 languages). |
| OPUS-MT (`Helsinki-NLP/opus-mt-*`) | Mostly CC-BY-4.0 (attribution required); check each pair | Higher-quality bilingual pairs where available. |
| NLLB-200 | CC-BY-NC-4.0 | **Non-commercial only**: not enabled for commercial tenants. |
| TranslateGemma | Gemma Terms of Use | Possible LLM-based option; terms review needed. |

CTranslate2 converts these to INT8 (`ct2-transformers-converter --quantization int8`). Memory and
speed per model must be measured on the target host with the benchmark below before sizing.

## Tag and placeholder protection

1. Tokenize the input into text and protected spans: XML/HTML tags, `{placeholders}`, `%s`/`%1$d`,
   ICU/`{{handlebars}}`, URLs, emails, numbers configured as locked, and glossary "do not translate"
   terms.
2. Replace protected spans with sentinel tokens the model passes through unchanged.
3. Translate; then restore spans and validate: every sentinel present exactly once, tag nesting
   valid. On failure, retry with a segment-by-segment strategy, otherwise return an error for that
   segment instead of corrupt markup.

## API (for LingoFlow and other clients)

| Endpoint | Purpose |
| --- | --- |
| `POST /v1/translate` | Translate one text or segment list (sync, size-limited). |
| `POST /v1/translate/batch` | Create an async job for many segments or a document; returns a job id. |
| `POST /v1/ai/translate` | LLM translation with context, glossary and style guide. |
| `POST /v1/ai/post-edit` | LLM post-editing of MT output. |
| `POST /v1/ai/proofread` | LLM proofreading of a translation. |
| `POST /v1/ai/qa` | Checks: tags/placeholders, numbers, glossary terms, length, untranslated text; optional LLM review. |
| `GET /v1/languages` | Supported pairs per engine and model. |
| `GET /v1/jobs/:id` | Job status, progress, results. |
| `POST /v1/jobs/:id/cancel` | Cancel a job. |

Requests carry `source_lang`, `target_lang`, optional `engine` (`mt`, `llm`, `auto`), `glossary_id`
and `domain`. Responses include the engine and model used and per-segment QA flags.

## Resource management

- One `host` pool for all CPU inference (`HOST_INFERENCE_CONCURRENCY`), already implemented.
  Interactive chat has priority over interactive translation; batch translation runs at `BACKGROUND`
  priority.
- MT batches are split into small chunks so a long job never holds the CPU for minutes.
- Memory: the MT service gets its own container limit, taken from Ollama's budget in
  `docker-compose.yml` (for example Ollama 8 GB + MT 2 GB on a 16 GB host), and loads models lazily
  with an LRU cap.

## Evaluation

A benchmark command will report, per language pair and engine:

- **Quality**: chrF (sacreBLEU) and COMET on a held-out test set. COMET models have their own
  licenses: `Unbabel/wmt22-comet-da` is Apache-2.0, while CometKiwi is non-commercial.
- **Speed**: segments/s and latency at each concurrency level.

Quality is reported only for pairs with evaluation data. Representative data from the users' own
domain beats public test sets.

## Phase 1 hooks already in place

- The shared `host` scheduler pool and priorities (`packages/ai-core/src/scheduler.ts`).
- The usage ledger with a `kind` dimension (add `TRANSLATION`).
- BullMQ worker infrastructure, job progress and cancellation patterns (Ollama pulls).
- API key scopes and the permission matrix (add `translate:use`).
