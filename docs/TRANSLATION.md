# XY Translate

XY Translate is the translation engine of XY AI. It does machine translation (MT) on CPU with
CTranslate2 models, and AI translation tasks with the platform's LLMs. It keeps markup intact and
never returns a segment whose tags or placeholders were damaged. It knows nothing about any
client's business logic: segments go in, validated segments come out. LingoFlow is one client
among others.

- API reference: [API.md](API.md#xy-translate) and the live OpenAPI docs at `/docs`.
- Deployment: [DEPLOYMENT.md](DEPLOYMENT.md#xy-translate).
- MT service internals: [services/translate/README.md](../services/translate/README.md).

## Components

```mermaid
flowchart LR
  C[Client / LingoFlow] -->|/v1/translate, /v1/ai/*, /v1/jobs| A[XY AI API]
  D[Dashboard] -->|/v1/translation/*| A
  A -->|slot in Redis host pool| S[(Scheduler)]
  K[worker] -->|batch jobs, PRIORITY.TRANSLATION| S
  A & K -->|internal HTTP| T[xy-translate: FastAPI + CTranslate2]
  A & K -->|LLM tasks, TranslateGemma| G[Inference gateway → Ollama / providers]
  T --- M[(INT8 models volume)]
```

| Part | Where | Role |
| --- | --- | --- |
| `xy-translate` service | `services/translate` | Python FastAPI service: installs and converts models to CTranslate2 INT8, keeps an LRU of loaded models, translates batches, detects languages. Internal only: no public port, optional shared token. No tenancy. |
| `@xy/translation` | `packages/translation` | Everything else: language codes, engine routing, tag protection and validation, cache, glossary, TM, QA, LLM prompts, batch jobs, webhooks, model sync. Used by the API and the worker. |
| API | `apps/api/src/modules/translate*.ts` | Public integration endpoints and dashboard management endpoints. Authentication, permissions, usage. |
| worker | `apps/worker/src/jobs/translation*.ts` | Runs batch jobs, delivers callbacks, installs models, cleanup. |
| Dashboard | `apps/web/src/app/(app)/translation` | Translation Engines module. |

## Engines and language pairs

An **engine** is an MT model or an LLM. Clients pass `engine` (`mt`, `llm` or `auto`) and an optional
`model` (MT model id such as `opus-mt-en-de`, or an LLM alias such as `qwen3.5:4b`).

| Family | Engine type | Languages | License (as published, check the model card) |
| --- | --- | --- | --- |
| OPUS-MT (`Helsinki-NLP/opus-mt-*`) | MT, bilingual | One pair per model | Per model: CC-BY-4.0 (attribution) or Apache-2.0 |
| M2M100 418M (`facebook/m2m100_418M`) | MT, many-to-many | 100 | MIT |
| NLLB-200 (`facebook/nllb-200-*`) | MT, many-to-many | 200 | CC-BY-NC-4.0: **non-commercial only** |
| TranslateGemma (`translategemma:4b/12b/27b` in Ollama) | MT (served by Ollama) | 55 core, 161 listed | Gemma Terms of Use: review required |
| Any chat model the organization may use | LLM | Platform list (super admin) | Provider terms |

**Routing.** For a pair, engines are tried in this order:

1. the explicit `model`, if given (no fallback);
2. organization routes, then platform routes (more specific language patterns first, then
   priority). A route maps `source → target` (either side may be `*`) to `MT` (a given model, or
   automatic MT choice) or `LLM` (a given alias, or the default LLM);
3. automatic choice: the bilingual OPUS-MT model for the exact pair, then many-to-many MT models
   (M2M100, TranslateGemma, NLLB; smaller first), then the default LLM. With the organization
   setting *default engine = LLM*, the LLM comes first.

Later candidates are fallbacks: if an engine is down, the segments move to the next one. `GET
/v1/languages?source=en&target=de` shows the candidate list for a pair, and the dashboard's
*Language pairs* page explains it.

The **default LLM** is the organization's translation setting, else its default model, else
`DEFAULT_CHAT_MODEL`, else the first self-hosted chat model.

**Language codes** are BCP-47 and normalized (`pt_br` → `pt-BR`, `iw` → `he`, `zh-hant` → `zh-Hant`,
`nb`/`nn` → `no` for models that only know `no`, `fil` ↔ `tl`). A source may drop its region
(`pt-BR` → `pt`); a target never loses a script (`zh-Hant` never becomes plain `zh`).

## Licensing gate

MT models start **disabled**. A platform super admin must open the model in the dashboard, review
the license, tick the acknowledgement and enable it (API: `PATCH /v1/translation/models/:id`
with `acknowledgeLicense: true`). The acknowledgement and enable/disable are audited.

Models whose license forbids commercial use (NLLB, CC-BY-NC) cannot be installed or enabled
unless `ALLOW_NON_COMMERCIAL_MT_MODELS=true` (and `MT_ALLOW_NON_COMMERCIAL=true` in the service).
Set those only on deployments that are not commercial. If a model's license changes on resync,
its acknowledgement is cleared and it is disabled again.

## Tag and placeholder protection

Everything that must survive translation unchanged becomes a protected span:

- XML, HTML and XLIFF inline tags (`<b>`, `<g id>`, `<ph>`, `<x/>`, `<bpt>`…), comments, entities;
- variables and ICU: `{name}`, `{{handlebars}}`, `${x}`, `%(name)s`, ICU plural/select syntax (the
  case texts are translated, the syntax is not);
- printf and .NET/Qt formats: `%s`, `%1$d`, `{0}`, `%1`;
- URLs, e-mail addresses, literal escapes (`\n`, `\t`, `é`);
- numbers (only when `protect.numbers` is true), the request's `protect.terms`, and glossary terms
  (below).

**MT** engines get each sentence separately, with spans replaced by sentinels: `<x1>…</x1>` for a
pair (both halves share the number) and `<x2/>` for a standalone span.
- Segments are split at line breaks, then (for CTranslate2 models) into sentences with the
  source language's sentence rules. The models are trained on single sentences: given several,
  they drop some, and the service cuts inputs at `MT_MAX_INPUT_TOKENS`. Sentences of fewer than
  three words stay with the next one ("Dr. Smith…"). Cuts are never made inside a span or an ICU
  message; a tag pair that spans two sentences becomes two standalone sentinels. Line breaks and
  the whitespace between sentences are kept exactly, except that no space is put after Chinese and
  Japanese sentence-final punctuation. TranslateGemma gets whole lines.
- After translation the sentinels are matched back and validated. A sentence is rejected for a
  missing, duplicated, unknown, retyped, misnested or damaged sentinel, and for a tag pair that
  wrapped words in the source but comes back empty (`TAG_EMPTIED`: the engine moved the words out
  of it, as M2M100 sometimes does).
- If a sentence fails, the engine translates only the text between spans, run by run, and the
  spans go back exactly where they were. A full stop the engine adds to a fragment is dropped, and
  a fragment keeps the capital its source started with. This always gives valid markup but can
  lose word order across tags, so the result carries an info issue `PLACEHOLDER_FALLBACK` and
  `validation.strategy = "split"`.
- If the engine stops before the end of a sentence (over `MT_MAX_INPUT_TOKENS`, or TranslateGemma
  hitting its output limit), the segment is `failed` with `SEGMENT_TOO_LONG`. A cut-off
  translation is never returned.

**LLMs** get the whole segment with sentinels and strict instructions. Their output must keep the
sentinels and the line breaks. A rejected segment is retried once, alone, with the validator's
messages. If it fails again it is returned as `failed` with `TAG_VALIDATION_FAILED`, and
`translation` is null.

**Passthrough validation.** Post-editing, proofreading and QA work on real markup: the output's
tags, placeholders and line breaks are compared with the source.

Every segment result carries `validation`: `valid`, `strategy` (`none`, `placeholders`, `split`,
`passthrough`), `protected_spans`, and `issues` with severities `error`, `warning` and `info`.
Error issues make the segment `failed`. Warnings come from automatic QA on every translation:
numbers, glossary terms, untranslated text and length.

## Glossaries, translation memory and style

- **Glossaries** belong to an organization and one language pair. Terms may be *do not translate*
  and case-sensitive. Import CSV/TSV/JSON/TMX, export CSV. Requests use `glossary_id` and/or
  inline `glossary` entries.
  - With MT and `glossary_mode: "enforce"`, the default, terms become spans restored as the target
    term. The term is inserted as written, so surrounding words do not agree with it ("Der
    Besprechung" for a feminine German noun). Enforce product names, UI labels and other
    invariable terms; for terms that inflect, use `glossary_mode: "check"` (QA reports missing
    terms) or an LLM.
  - Inline entries may name a `target_lang`. They then apply only to that target, so one batch
    with several targets can carry each language's terms; entries for other targets are ignored.
    `de` applies to every German target, `pt-BR` only to `pt-BR`.
  - With LLMs, the relevant terms go into the prompt and are checked afterwards.
- **Translation memory**: exact (hash) and fuzzy (`pg_trgm` trigram similarity) matches. LLM
  translations show the best matches to the model. `options.save_to_tm` stores results, and
  entries can be imported (TMX/CSV/TSV/JSON) and edited. Scores are trigram similarity (0–1),
  not CAT-tool edit-distance percentages.
- **Style**: organization settings for formality, style guide and instructions apply to LLM
  tasks. Requests can add `domain`, `formality`, `style_guide`, `instructions`, `context`
  (document context) and neighbouring segments (`use_neighbors`, as plain text).

## Cache and duplicates

MT output is cached per organization for `cacheTtlDays` (default 30). The cache key is the
sha256 of model, model version, language codes, beam size and the protected text. The model
version includes the upstream revision, so reinstalling another revision invalidates the cache.
Identical lines within a request are translated once. LLM results and requests with alternatives
are not cached.

## Batch jobs

`POST /v1/translate/batch` stores the job as segments × target languages = **units**. It returns
`202` immediately. The BullMQ job only carries the id.

- The worker processes pending units in chunks. MT and LLM calls take scheduler slots at
  `PRIORITY.TRANSLATION`, so interactive and API requests go first.
- **Partial recovery.** Finished units are never redone. A crashed worker, a lost queue entry
  (re-queued by the cleanup after 15 minutes without progress) or a retry resumes from the
  pending units.
- **Retries.**
  - Units that failed because an engine was down stay pending. The job is retried with
    exponential backoff, up to 3 attempts per unit.
  - Units that failed validation fail immediately.
  - `POST /v1/jobs/:id/retry` re-queues the failed and cancelled units of a finished job.
- **Statuses.** `COMPLETED` when all units are done, `PARTIAL` when some failed, `FAILED` when none
  succeeded, `CANCELLED` after `POST /v1/jobs/:id/cancel`. Finished units are kept when a job is
  cancelled.
- **Progress.** `GET /v1/jobs/:id`, or Server-Sent Events from `GET /v1/jobs/:id/events`.
- **Results.** `GET /v1/jobs/:id/results`, paged by segment position. Every unit has the
  segment id, target language, status, translation, engine, model and version, validation and
  error.
- **Idempotency.** Send an `Idempotency-Key` header and a repeated request returns the same job.
- **Retention.** After the organization's `jobRetentionDays` (default 30), segment text and
  results are deleted. The job row and its counters stay for statistics.

### Callbacks

When a job finishes, XY AI POSTs the job object to the job's `callback_url`, or to the
organization's webhook URL. The signing secret is the job's `callback_secret` or the
organization's webhook secret, and one of them is required.

```http
POST /your/endpoint
Content-Type: application/json
XY-Event: translation.job.finished
XY-Delivery: 6f1c…            (stable across retries: de-duplicate on it)
XY-Signature: t=1765791234,v1=5d0e…   (hex HMAC-SHA256(secret, "<t>.<raw body>"))

{"id":"6f1c…","type":"translation.job.finished","created_at":"…","data":{…job…}}
```

Verify the signature over the raw body and reject timestamps older than five minutes. Any `2xx`
confirms delivery. Other responses are retried up to 8 times with exponential backoff; redirects
are not followed. Callback URLs must be public HTTPS addresses. Private addresses are refused
unless `ALLOW_PRIVATE_WEBHOOK_URLS=true`, which is for development only.

## Resource management (16 GB, no GPU)

- **One CPU budget.** MT service calls and Ollama generations both take a slot of the Redis `host`
  pool (`HOST_INFERENCE_CONCURRENCY`, default 1). Waiting requests are served by priority:
  interactive (dashboard) 0, API 1, batch translation 2, background 5.
  - `MT_USES_HOST_POOL=false` gives MT its own pool of `MT_CONCURRENCY` slots instead. Do this
    only if the measurements show the host has room.
- **Small chunks.** Each MT call holds a slot for one chunk only: `TRANSLATE_CHUNK_SIZE` lines, 16
  by default. LLM batches are limited to `TRANSLATE_LLM_BATCH_SIZE` segments, 8 by default, and
  about 3,000 characters. A long job therefore never blocks chat for long.
- **Memory.**
  - Ollama is limited to 8 GB and the MT container to 2.5 GB.
  - The service keeps at most `MT_MAX_LOADED_MODELS` models loaded (LRU).
  - Models idle for `MT_IDLE_UNLOAD_SECONDS` are unloaded.
  - Models can be loaded or unloaded from the dashboard.
  - **Installing needs more memory than serving.** Converting M2M100 418M to CTranslate2 peaked
    at 2.4–3.2 GB (measured), above the 2.5 GB limit. The service unloads idle models before
    converting, but give the container about 4 GB while installing a model of that size, then
    set the limit back. OPUS-MT models peak at about 1.2 GB.
- **Limits.**
  - Synchronous requests: `TRANSLATE_SYNC_MAX_SEGMENTS` (100) and `TRANSLATE_SYNC_MAX_CHARS`
    (20,000).
  - Jobs: `TRANSLATE_JOB_MAX_SEGMENTS` (10,000) and `TRANSLATE_JOB_MAX_UNITS` (50,000).
  - The MT service refuses more than `MT_MAX_SEGMENTS_PER_REQUEST` segments per call and
    truncates inputs over `MT_MAX_INPUT_TOKENS` (flagged).
- **Timeouts.** MT calls time out after 5 minutes, and queue waits after
  `INFERENCE_QUEUE_MAX_WAIT_MS`.

## Usage and statistics

Every run writes usage records:

- `kind = TRANSLATION` for MT, `AI_TRANSLATION` for LLM tasks.
- Separate rows for succeeded and failed segments.
- Each row records segments, characters (Unicode code points), words (ICU word segmentation, so
  Chinese and Japanese are counted), cached segments, tokens, duration and queue wait.

The dashboard overview and `GET /v1/translation/stats` report volume, throughput (characters/s,
words/min, ms per segment), failures, cache hits and a per-model comparison.

## Measured so far

Measured on 2026-12-15 on a development Mac (Docker Desktop, arm64, a 3–4 GB VM shared with
Postgres, Redis and Ollama). Timings are **not** representative of the 4 vCPU / 16 GB target.

| Model | Download | Installed (INT8) | Convert peak RSS | Service RSS loaded |
| --- | --- | --- | --- | --- |
| `Helsinki-NLP/opus-mt-en-de` | 301 MB | 76 MB | 1.2 GB | 144 MB |
| `facebook/m2m100_418M` | 1.94 GB | 474 MB | 2.4–3.2 GB | about 650 MB |

- Both loaded, after a benchmark: about 0.9–1.1 GB RSS.
- The built-in benchmark (20 UI strings with markup, en→de, through the API) ran with every
  segment valid and tags intact for both models.
- Observed model behaviour (not errors, but quality to evaluate):
  - M2M100 tends to keep short capitalized words inside tags untranslated (`<b>Save</b>`), where
    OPUS-MT translates them (`<b>Speichern</b>`).
  - M2M100 sometimes moves the words out of a tag pair; that is caught (`TAG_EMPTIED`) and falls
    back to translating text runs.
  - Both models sometimes put a space before punctuation. It is left as is, because removing it
    would break French typography.
- Not verified yet: NLLB and M2M100 1.2B translations, TranslateGemma, x86 performance, behaviour
  under Ollama load, and long-running memory stability.

## Evaluation and benchmarks

**No quality claims without evaluation.** The tools:

```bash
# Speed, tag preservation, terminology, chrF; writes COMET inputs and a human-evaluation sheet
pnpm benchmark:translate --api-key xyai_sk_... --source en --target de \
  --engines mt:opus-mt-en-de,mt:m2m100_418m,llm:qwen3.5:4b \
  --test-set my-en-de.jsonl --glossary terms.csv --mt-url http://localhost:8100
# In production: docker compose exec api node dist/cli/translate-benchmark.js ...

# COMET (separate virtualenv; Unbabel/wmt22-comet-da is Apache-2.0, CometKiwi is non-commercial)
python -m xy_translate.comet_score --input benchmark-results/translate-…-mt_opus-mt-en-de.comet.jsonl
```

- **Speed.**
  - Segments/s, words/min, characters/s and request latency p50/p95, measured through the API,
    so the scheduler and validation are included.
  - The MT service's CPU and RSS during the run.
- **Tag preservation accuracy.** The share of segments with markup that came back valid with
  intact markup, plus the counts of tag-validation failures and placeholder fallbacks.
- **Terminology accuracy.** The share of glossary-term occurrences whose target term appears in
  the output.
- **chrF.** sacreBLEU-compatible chrF2, corpus level, when the test set has references.
- **COMET** (from the exported JSONL files) and **human evaluation.** The CSV sheet is blind:
  engine order is shuffled per row, with columns for adequacy and fluency ratings. The key that
  maps letters to engines is a separate `-human-eval-key.csv`; keep it from the raters.

Use test sets from your own domain where possible. Public sets such as FLORES-200 (CC-BY-SA-4.0)
are a fallback. Record the host, model versions and settings with every result; the summary JSON
does.
