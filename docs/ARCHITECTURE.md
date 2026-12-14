# Architecture

XY AI is a multi-tenant AI assistant platform: organizations get chat over self-hosted (Ollama) and,
optionally, external LLM providers, plus an OpenAI-compatible API for their own applications.
It is a standalone product. Other systems (for example an ERP) integrate through the public API
and API keys, never through shared tables or code.

## System overview

```mermaid
flowchart LR
  subgraph Client
    B[Browser - Next.js dashboard]
    S[API clients / SDKs - OpenAI-compatible]
  end
  B -->|HTTPS| P[TLS proxy - EasyPanel/Traefik]
  S -->|HTTPS| P
  P --> N[Nginx]
  N -->|/| W[web - Next.js standalone]
  N -->|/v1, /docs, /health| A[api - Fastify]
  A --> PG[(PostgreSQL 17 + pgvector)]
  A --> R[(Redis 7)]
  A -->|internal network only| O[Ollama]
  A -->|optional, per-org opt-in| X[External LLM APIs]
  K[worker - BullMQ] --> R
  K --> PG
  K --> O
```

| Service | Role |
| --- | --- |
| `web` | Next.js 16 App Router dashboard (Tailwind 4, shadcn-style UI in `@xy/ui`, TanStack Query, Zustand). Talks only to the public API. |
| `api` | Fastify 5 REST API with Zod validation and generated OpenAPI docs (`/docs`). SSE streaming. Auth, tenancy, RBAC, inference gateway, usage ledger. |
| `worker` | BullMQ jobs: provider health checks and catalog sync, Ollama model downloads, housekeeping and retention. Phase 2 ingestion/embeddings and translation jobs run here. |
| `postgres` | System of record. pgvector is installed now so Phase 2 knowledge bases need no infra change. |
| `redis` | Inference scheduler, provider circuit breakers, rate limits, revoked sessions, generation locks, cancellation pub/sub, BullMQ queues. `noeviction` because these are not cache data. |
| `ollama` | Local LLM runtime. Bound to the internal Docker network (and `127.0.0.1` on the host); never public. |
| `nginx` | Single origin for web + API, SSE-safe proxying (buffering off, long read timeout). |

## Monorepo

```
apps/
  api/        Fastify API (+ CLIs: create-admin, benchmark)
  worker/     BullMQ worker
  web/        Next.js dashboard
packages/
  shared/          Zod schemas + enums: the API contract used by api, web and SDKs
  permissions/     RBAC matrix (roles → permissions, API key scopes → permissions)
  authentication/  Argon2id, JWT, API key hashing, AES-256-GCM keyring
  database/        Prisma 7 schema, migrations, seed, client factory
  ai-core/         Provider-agnostic types, inference gateway, scheduler, health tracker, SSRF guard
  ai-providers/    Adapters: Ollama (native), OpenAI, OpenAI-compatible (vLLM, LM Studio...), Anthropic, Gemini
  platform/        Server-side domain services shared by api + worker (env, model catalog/router, usage, queues)
  ui/              Shared React UI primitives
infrastructure/    Dockerfile, Nginx config, Ollama helper script
```

Workspace packages export TypeScript source. The API and worker are bundled by esbuild
(`scripts/build-app.mjs`: workspace code bundled, npm packages external); the web app compiles them
with `transpilePackages`. There is no separate package build step.

## Request lifecycle

1. **Authentication** (`apps/api/src/plugins/auth.ts`): `Authorization: Bearer` is either a 15-minute
   JWT access token (dashboard) or an API key (`xyai_sk_...`). Access tokens whose session family was
   revoked are rejected via Redis. API keys are looked up by HMAC hash.
2. **Tenant resolution**: dashboard requests name the organization in `X-Organization-Id`; this only
   *selects* the org. Membership and role are re-read from the database on every request, so removal
   or demotion takes effect immediately. An API key is bound to one organization.
3. **Authorization**: each handler calls `requireTenant(request, permission)`. Roles map to
   permissions in `@xy/permissions`; API key scopes map to a (small) permission subset. Platform
   super admins get platform routes (`/v1/admin/*`) but **no implicit access to organization data**.
4. **Query scoping**: every tenant query filters by `organizationId` (and conversations additionally by
   `userId`). Cross-tenant IDs return 404, not 403, so existence does not leak.

## Inference path

```mermaid
sequenceDiagram
  participant C as Client
  participant API as Chat service
  participant MR as ModelRouter
  participant G as InferenceGateway
  participant S as Scheduler (Redis)
  participant P as ProviderAdapter
  C->>API: POST /v1/conversations/:id/messages
  API->>MR: resolve model (alias / default / fallback chain, data policy)
  API->>API: lock conversation, persist user + placeholder assistant message
  API-->>C: SSE meta, status
  API->>G: generate(targets, messages, priority)
  G->>S: acquire slot in pool (host or provider:<id>)
  S-->>G: lease (heartbeat-renewed)
  G->>P: chatStream()
  P-->>G: deltas / reasoning / usage
  G-->>API: events
  API-->>C: SSE delta... done
  API->>API: persist reply + metrics, write usage record (idempotent)
```

- **ModelRouter** (`@xy/platform`) resolves what the caller asked for (model id, alias, org default,
  provider default, `DEFAULT_CHAT_MODEL`) and builds the fallback chain. Org aliases shadow platform
  aliases. Models on external providers are dropped unless the organization enabled
  `allowExternalProviders`, including as fallbacks, so a fallback can never silently send data outside.
- **InferenceGateway** (`@xy/ai-core`) tries targets in order. It falls back only *before the first
  token* and only for retryable errors (timeouts, 5xx, unavailable); after the first token a failure
  is final and partial content is kept. Cancellation (client disconnect or the cancel endpoint, which
  is delivered across API instances through Redis pub/sub) aborts the upstream request and keeps
  partial content.
- **ProviderHealthTracker**: a Redis circuit breaker per provider (3 failures in 60 s → open for 30 s),
  so a dead provider is skipped instead of timing out every request.
- **Usage ledger**: one `usage_records` row per request, unique on `(organization_id, idempotency_key)`
  (`msg:<assistantMessageId>` for chat, `chat:idem:<Idempotency-Key>` for API clients that send one).
  Tokens come from the provider when reported, otherwise an estimate; tokens/s uses Ollama's
  `eval_duration` when available; cost uses per-model prices (zero for self-hosted).

### Capacity: the inference scheduler

A 4-vCPU host can run roughly one CPU inference at a time efficiently; more parallel requests mostly
make every request slower. The scheduler (`packages/ai-core/src/scheduler.ts`) is a Redis/Lua
priority semaphore:

- **Pools**: `host` is shared by all self-hosted CPU providers (`usesHostPool`), size
  `HOST_INFERENCE_CONCURRENCY` (default 1). Each other provider gets `provider:<id>` sized by its
  `maxConcurrency`.
- **Priorities**: interactive dashboard chat (0) before API traffic (1) before background jobs (5).
- **Back-pressure**: a full queue (`INFERENCE_QUEUE_MAX_SIZE`) returns `503 QUEUE_FULL`; waiting longer
  than `INFERENCE_QUEUE_MAX_WAIT_MS` returns `503 QUEUE_TIMEOUT`. The SSE stream reports queue position.
- **Crash safety**: slots are leases renewed by heartbeat; a crashed process's slots expire. Waiters
  that stop polling are purged.

The `host` pool is deliberately global: the planned translation engine (CTranslate2) will acquire the
same pool so LLM and MT never oversubscribe the CPU together. See [TRANSLATION.md](TRANSLATION.md).

## Provider abstraction

`ProviderAdapter` (`packages/ai-core/src/types.ts`): `chatStream`, optional `embed`, `listModels`,
`testConnection`. Adapters: Ollama (native `/api/chat` for `keep_alive`, `num_ctx`, thinking control and
precise timings), OpenAI, OpenAI-compatible (vLLM, LM Studio, LocalAI, OpenRouter...), Anthropic
Messages, Gemini. All outbound HTTP goes through `providerFetch` with header/idle timeouts and an
SSRF guard (organization-scoped providers: HTTPS to public addresses only, re-checked at DNS lookup
time to defeat rebinding).

Providers are **platform** (`organization_id IS NULL`, managed by super admins, may use internal URLs
such as `http://ollama:11434`) or **organization** scoped (managed by org admins). Credentials are
encrypted at rest with AES-256-GCM.

Each model keeps one fixed context window: changing `num_ctx` per request makes Ollama reload the
model, which costs seconds on CPU.

## Background jobs (worker)

| Queue / job | Schedule | Purpose |
| --- | --- | --- |
| `maintenance` / `provider-health-check` | every `HEALTH_CHECK_INTERVAL_SEC` (60 s); org providers at most every 5 min | Persist provider health; re-sync platform Ollama catalogs so CLI-pulled models appear. |
| `maintenance` / `cleanup` | hourly | Delete expired refresh tokens and invitations, fail generations orphaned by a crash (>15 min), apply per-org conversation retention. |
| `ollama-admin` / pull | on demand (super admin) | Stream a model download with progress, then sync the catalog. Concurrency 1. |

Workers publish a heartbeat (`xy:workers:<id>`); monitoring raises `NO_WORKER` when none is online.

## Monitoring

`GET /v1/admin/monitoring` (super admin): container-aware CPU/memory (cgroup limits when present),
disk, API process stats, Ollama reachability and loaded models, inference metrics for the last
15 minutes, scheduler pools, job queues, workers, and alerts (memory, disk, Ollama unreachable,
provider down, queue backlog/delay, failure rate, no worker). `GET /health` (liveness) and
`GET /health/ready` (database + Redis) are for orchestrators.

## Compatibility verification (December 2026)

Versions were checked against the npm registry and upstream docs before implementation:

| Component | Version | Notes |
| --- | --- | --- |
| Node.js | 22 LTS | `undici` 8 needs Node ≥ 22.19, so `undici` is pinned to 7.x. |
| pnpm | 10.34 | Installed directly (`npm i -g pnpm@10.34.10`); corepack in some Node images fails signature checks. |
| TypeScript | 5.9 | TS 7 (native) is published but Next.js compatibility was not established; revisit later. |
| Fastify | 5.12 | with `fastify-type-provider-zod` 7 and Zod 4.6. |
| Prisma | 7.10 | Requires driver adapters (`@prisma/adapter-pg`), `prisma.config.ts` and the `prisma-client` generator. An 8.0 RC exists; not adopted. |
| BullMQ | 6.7 | ioredis 5 is a peer; worker connections need `maxRetriesPerRequest: null`. |
| Next.js / React | 16.5 / 19.3 | Tailwind CSS 4.3. |
| PostgreSQL | 17 + pgvector (`pgvector/pgvector:pg17`) | `pg_trgm` for conversation search. |
| Ollama model | `qwen3.5:4b` | Present in the Ollama library (about 3.4 GB). Native context is far larger than we use; the platform caps it (`DEFAULT_CONTEXT_WINDOW=8192`) to bound memory on a 16 GB host. |
| Embeddings | `qwen3-embedding:0.6b` | 1024-dimensional, multilingual; default for Phase 2. |

Known caveat: tool calling with Qwen3.5 under Ollama has open upstream reports
([ollama#14493](https://github.com/ollama/ollama/issues/14493)). Phase 3 (tools/agents) must validate
tool calling on the deployed Ollama version before relying on it, and keep a non-tool fallback.

Capacity on the target host (Hostinger KVM 4: 4 vCPU, 16 GB RAM, no GPU) has **not** been measured
yet. Use `pnpm benchmark` on the real server (see [DEPLOYMENT.md](DEPLOYMENT.md)) before quoting any
throughput or user numbers.

## Key decisions

- **Modular monolith, not microservices**: one API and one worker are easier to operate on a single
  VPS; module boundaries live in packages so a module can be extracted later if load requires it.
- **Opaque refresh tokens with rotation and reuse detection** instead of long-lived JWTs: sessions are
  revocable, and a stolen refresh token is detected when either party uses it after rotation.
- **Code-defined RBAC**: permissions are reviewed in code and shared by API and UI. Custom roles can be
  layered on later without changing call sites (`requireTenant(request, permission)`).
- **Platform-wide CPU scheduling**, not per-tenant: a CPU host has one shared bottleneck; per-tenant
  fairness and quotas come with billing (Phase 4).
- **No silent data egress**: external providers are opt-in per organization and excluded from
  fallback chains otherwise.
