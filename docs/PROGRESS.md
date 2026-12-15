# Progress

Last updated: 2026-12-15. Scope: Phase 1 (see [ROADMAP.md](ROADMAP.md)).

## Completed

| Module | Backend | Frontend | Tests |
| --- | --- | --- | --- |
| Monorepo, toolchain, builds | pnpm workspaces; esbuild bundles for api/worker; Next.js standalone | n/a | `pnpm typecheck` clean across all 11 packages |
| Docker & infrastructure | Compose profiles dev/cpu/gpu, multi-stage Dockerfile, Nginx (SSE-safe), health checks, memory limits | n/a | All images build; production stack started locally and exercised through Nginx |
| Authentication | Register, login, refresh rotation with reuse detection, logout, change password, CSRF header, rate limits | Login, register, invite acceptance, silent refresh | Integration: rotation, reuse revocation, logout, error codes |
| Organizations & members | Orgs, switch, settings (default model, retention, external-provider policy), members, roles, invitations, audit log | Org switcher, Team, Settings (org, privacy, audit, account) | Integration: tenancy and role guard rails |
| RBAC | Code-defined matrix, API key scopes, super-admin separation | Permission-aware navigation and actions | Unit (matrix) + integration |
| Providers & models | Ollama, OpenAI, OpenAI-compatible, Anthropic, Gemini adapters; encrypted credentials; SSRF guard; test/sync; health; aliases, fallbacks, capabilities | Providers and Models pages, Ollama panel (pull with progress, load, unload, delete) | Unit (adapters against a local HTTP server, SSRF, circuit breaker) |
| Inference gateway & scheduler | Priority semaphore with a shared CPU pool, queue limits, leases, fallback before first token, cancellation | Queue position and status in chat | Unit against real Redis |
| Streaming chat & history | SSE protocol, send/regenerate/edit/cancel/feedback, auto-title, search, pin, archive | Chat with streaming, stop, regenerate, edit, feedback, search, pin/archive/rename/delete | Integration with a fake Ollama: streaming, persistence, usage, lock (409), cancellation with partial content, data policy |
| OpenAI-compatible API | `/v1/models`, `/v1/chat/completions` (stream and non-stream), `/v1/embeddings` | n/a | Integration: completions, streaming, idempotent usage |
| API keys | Create (shown once), scopes, expiry, rotate, revoke; HMAC-hashed | API Keys page | Integration: scopes, revocation, no plaintext storage |
| Usage tracking | Idempotent ledger, summary, series, per model, request log | Usage & Analytics page, overview KPIs | Integration (idempotency) + web unit tests |
| Monitoring | Container-aware host metrics, Ollama, inference, pools, queues, workers, alerts | Admin → Monitoring (10 s refresh) | Manual |
| Worker | Health checks and catalog sync, Ollama pulls, cleanup, retention, heartbeat | n/a | Manual (ran against local stack) |
| Benchmark | `pnpm benchmark` / `dist/cli/benchmark.js` | n/a | Ran locally and inside the API container |
| Seed data | `[DEV]` organization and users, `is_seed_data` flag, refuses in production | n/a | n/a |
| XY Translate: MT service | `services/translate` (FastAPI, CTranslate2 INT8 on CPU): OPUS-MT, M2M100, NLLB adapters; install from Hugging Face with license checks; detection; metrics | n/a | pytest (adapters, API, installer rules, languages) |
| XY Translate: API | `/v1/translate`, `/v1/translate/batch`, `/v1/jobs/*` (results, SSE events, cancel, retry), `/v1/languages`, `/v1/detect`, `/v1/ai/translate`, `/v1/ai/post-edit`, `/v1/ai/proofread`, `/v1/ai/qa`, `/v1/ai/terminology`; tag protection; routing and fallback; cache; TM; glossaries; webhooks; usage | Translation Engines module | Unit (protect, QA, chrF against sacreBLEU, webhooks, imports) + integration with a fake MT service and fake Ollama |
| XY Translate: management | MT model registry (install, license gate, enable, load/unload, sync), language-pair routes, LLM languages, org settings, glossaries, TM, stats | Models, routes, settings, glossaries, TM, jobs, playground | Integration |
| XY Translate: worker | Translation jobs (chunked, cancellable, retries, partial recovery), webhook delivery, model installs, cache and job retention cleanup, stalled-job recovery | n/a | Integration (jobs, callbacks, retry, cancel) |
| Translate benchmark | `pnpm benchmark:translate`: segments/s, words/min, chars/s, latency, tag and terminology accuracy, chrF, CPU and memory; COMET input and a blind human-evaluation sheet | n/a | Manual |
| Docs | API, architecture (incl. compatibility check), database (ERD), security, deployment, roadmap, translation | n/a | n/a |

### Verification run (2026-12-14, local macOS + Docker)

- Unit tests: 105 passing (shared 7, permissions 8, authentication 10, ai-core 30, ai-providers 13,
  platform 5, api 5, web 27).
- API integration tests: 21 passing, stable over repeated runs (real Postgres and Redis).
- End-to-end with a real model (`qwen3.5:0.8b` in Docker Ollama): worker sync, dashboard SSE chat,
  OpenAI-compatible streaming and non-streaming, usage recorded.
- Production images (`migrate`, `api`, `worker`, `web`, `nginx`): migrations, health, web, docs,
  admin CLI, register, API key, streamed completion through Nginx.

### Verification run (2026-12-15, XY Translate)

- Unit tests: translation package 30 (protection, sentence splitting, QA, chrF against sacreBLEU
  2.6.0, webhooks, imports); MT service 147 (pytest); web 48.
- API integration tests: 40 passing, 19 of them for translation, using a fake MT service and a
  fake Ollama.
- End to end against the real MT service (`opus-mt-en-de` and `m2m100_418M` installed over HTTP):
  model sync, the license gate, language-pair candidates, detection, synchronous translation
  with tags, placeholders, URLs, line breaks and a 14-sentence paragraph, and a 3-target batch job
  with per-target inline glossaries. Every segment came back valid. The translate benchmark ran
  through the API with an API key.
- Fixed during the run: long inputs were cut at the service's token limit (now split into
  sentences, and a cut-off sentence fails with `SEGMENT_TOO_LONG`); M2M100 sometimes emptied tag
  pairs (now caught as `TAG_EMPTIED`); split-fallback fragments gained full stops; inline glossary
  entries applied to every target of a batch (now `target_lang`).
- Not verified: TranslateGemma, NLLB, x86 performance, the dashboard in a browser against a real
  API, and anything on the target server.

Performance numbers from this machine are **not** representative: Docker on macOS has no GPU access
and the Docker VM had 4 GB RAM.

## Pending

- **XY Translate on the target server**: deploy the `translate` service, install models (raise its
  memory limit to 4 GB while installing M2M100), run `pnpm benchmark:translate` with a domain
  test set, score COMET, and run a human evaluation before choosing default engines.

- **Capacity measurement on the target server** (Hostinger KVM 4) with `qwen3.5:4b`, then tune
  `HOST_INFERENCE_CONCURRENCY` and the queue limits. No capacity claims until then.
- **Browser end-to-end tests** (for example Playwright) for the dashboard. The web app has unit tests
  and passes typecheck and production build, and the API it calls is integration-tested. One
  scripted Chrome run (sign-in, reload, organization, streamed chat) passed during the EasyPanel
  check, but there is no automated browser suite in the repository yet.
- **Embeddings with a real model**: `/v1/embeddings` is implemented and adapter-tested; pull
  `qwen3-embedding:0.6b` and exercise it before Phase 2 relies on it.
- **Email delivery and password reset**: invitations produce a copyable link (no SMTP yet). There is
  no password reset flow for regular users yet. The `create-admin` CLI can reset a password, but it
  also promotes the account to super admin, so it is only suitable for operator accounts.
- **Secret rotation tooling**: re-encrypting provider credentials with a new keyring key.
- **Image size**: api/worker/migrate images are about 0.85–0.92 GB; can be slimmed (prune Prisma
  runtimes for other databases, distroless base).

## Known issues

- On a fresh deployment the worker's first health check can run before the API has updated the
  platform Ollama URL from the environment, so the provider shows `DOWN` until the next check
  (≤ 60 s). Chat is not blocked by this.
- Tool calling with Qwen3.5 under Ollama has open upstream reports; relevant from Phase 3.

## Blocked

- **EasyPanel deployment test**: needs access to the EasyPanel server. Steps:
  [DEPLOYMENT.md](DEPLOYMENT.md#easypanel). Both layouts were verified locally on 2026-12-15.
  - **Separate services:** images were built EasyPanel's way (`APP` build argument, no stage
    target, unrelated build arguments passed in). Postgres, Redis and Ollama were reached through
    `<project>_<service>` hostnames, with connection URLs in the format EasyPanel shows
    (`?sslmode=disable`). Migrations succeeded. In Chrome, with web and API on separate origins
    of the same site: sign-in, refresh after reload (`SameSite=Strict` Secure cookie on the API
    origin), organization creation, and a streamed chat with `qwen3.5:0.8b`.
  - **One Compose service:** `docker-compose.easypanel.yml` with `docker compose up --build -d`
    and no published ports, exercised through Nginx with Traefik's headers simulated.
  - **Not yet tested on a real panel:** EasyPanel's Git checkout, its build-argument passing,
    and its domain routing.
- **GPU profile test**: needs a host with an NVIDIA GPU and `nvidia-container-toolkit`.
