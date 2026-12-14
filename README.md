# XY AI

Multi-tenant AI assistant and agent platform. Organizations chat with self-hosted models (Ollama,
Qwen3.5 by default) and optionally external providers, and build on an OpenAI-compatible API.
Designed to run on a single 16 GB CPU server and to scale out later.

**Status:** Phase 1 (foundation) is implemented; see [docs/PROGRESS.md](docs/PROGRESS.md).

## Features (Phase 1)

- Organizations, members, invitations, role-based access control, audit log
- Secure auth: Argon2id, short-lived access tokens, rotating refresh tokens with reuse detection
- Streaming chat (SSE) with history, search, stop, regenerate, edit and feedback
- Providers: Ollama, OpenAI, OpenAI-compatible (vLLM, LM Studio...), Anthropic, Gemini, with
  encrypted credentials, health checks, model sync, aliases and fallbacks
- Ollama management from the dashboard: pull with progress, load, unload, delete
- A CPU-aware inference scheduler: one shared queue for self-hosted models, with priorities
- OpenAI-compatible `/v1/chat/completions`, `/v1/embeddings` and `/v1/models`, with scoped API keys
- Usage analytics, plus server monitoring with alerts
- A data policy that keeps prompts on self-hosted models unless an organization opts in

## Stack

Fastify 5 · TypeScript · Prisma 7 · PostgreSQL 17 + pgvector · Redis · BullMQ · Zod · SSE · OpenAPI ·
Next.js 16 · Tailwind 4 · TanStack Query · Zustand · React Hook Form · Recharts · Ollama ·
Docker Compose · Nginx

## Quick start (development)

Requirements: Node 22, pnpm 10 (`npm i -g pnpm@10.34.10`), Docker.

```bash
pnpm install
cp .env.example .env          # fill in JWT_SECRET, ENCRYPTION_KEYS, API_KEY_PEPPER
pnpm infra:dev                # Postgres + pgvector, Redis, Ollama
pnpm db:deploy
pnpm db:seed                  # optional [DEV] demo org; users *@example.com / DevPassword123!
docker compose exec ollama ollama pull qwen3.5:4b
pnpm dev                      # web http://localhost:3000 · API http://localhost:4000 · docs /docs
```

On macOS, run Ollama natively instead for Metal acceleration (see
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#local-development)).

## Production

```bash
cp .env.example .env          # production secrets, see docs/DEPLOYMENT.md
docker compose --profile cpu up -d --build
infrastructure/ollama/pull-models.sh
```

Use `--profile gpu` on an NVIDIA host. EasyPanel instructions, the memory budget, backups and
capacity measurement are in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Scripts

| Command | |
| --- | --- |
| `pnpm dev` | API, worker and web in watch mode |
| `pnpm typecheck` / `pnpm test` | All packages |
| `pnpm test:integration` | API integration tests (separate `*_test` database and Redis DB 15) |
| `pnpm build` | Build every app |
| `pnpm db:migrate` / `db:deploy` / `db:seed` | Database |
| `pnpm admin:create --email ... --password ...` | Create or promote a super admin |
| `pnpm benchmark --model qwen3.5:4b --concurrency 1,2` | Measure inference capacity on this host |

## Repository

```
apps/api        Fastify API + CLIs        packages/shared          API contract (Zod)
apps/worker     BullMQ jobs               packages/permissions     RBAC
apps/web        Next.js dashboard         packages/authentication  passwords, tokens, encryption
infrastructure  Docker, Nginx, Ollama     packages/database        Prisma schema + migrations
docs            documentation             packages/ai-core         gateway, scheduler, SSRF guard
                                          packages/ai-providers    provider adapters
                                          packages/platform        shared server services
                                          packages/ui              UI components
```

## Documentation

- [API](docs/API.md): routes, auth, SSE protocol, OpenAI compatibility (interactive docs at `/docs`)
- [Architecture](docs/ARCHITECTURE.md): components, inference path, scheduler, version checks
- [Database](docs/DATABASE.md): ERD and design decisions
- [Security](docs/SECURITY.md): controls and production checklist
- [Deployment](docs/DEPLOYMENT.md): Compose, EasyPanel, capacity, backups
- [Roadmap](docs/ROADMAP.md): Phases 2–4 and the translation track
- [Translation engine design](docs/TRANSLATION.md)
- [Progress](docs/PROGRESS.md)
