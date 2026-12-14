# Deployment

Target: a single VPS such as Hostinger KVM 4 (4 vCPU, 16 GB RAM, no GPU), managed with EasyPanel or
plain Docker Compose. The same files run on a GPU host with the `gpu` profile.

## Compose profiles

| Profile | Services | Use |
| --- | --- | --- |
| `dev` | postgres, redis, ollama | Infrastructure for running the apps on your machine (`pnpm dev`). |
| `cpu` | postgres, redis, ollama, migrate, api, worker, web, nginx | Production on a CPU-only server. |
| `gpu` | as `cpu`, with `ollama-gpu` (NVIDIA) instead of `ollama` | Production on a GPU server (needs `nvidia-container-toolkit`). |

Images are built from `infrastructure/docker/node.Dockerfile` (targets `migrate`, `api`, `worker`,
`web`). `migrate` runs `prisma migrate deploy` and exits; `api` and `worker` start only after it
succeeds.

## Memory budget (16 GB host, `cpu` profile)

| Service | Limit (env var) | Notes |
| --- | --- | --- |
| ollama | 10 GB (`OLLAMA_MEMORY_LIMIT`) | One model loaded at a time (`OLLAMA_MAX_LOADED_MODELS=1`), one request at a time (`OLLAMA_NUM_PARALLEL=1`), q8_0 KV cache, 8K context. |
| postgres | 2 GB (`POSTGRES_MEMORY_LIMIT`) | Tuned for a small host in `docker-compose.yml`. |
| redis | 320 MB | `maxmemory 256mb`, `noeviction` (holds queues and locks, not cache). |
| api | 768 MB (`API_MEMORY_LIMIT`) | |
| worker | 512 MB (`WORKER_MEMORY_LIMIT`) | |
| web | 512 MB (`WEB_MEMORY_LIMIT`) | |
| nginx | 64 MB | |
| **Total** | **≈ 14.2 GB** | ≈ 1.8 GB left for the OS and EasyPanel. |

`OLLAMA_CPUS` (default 3.5) leaves some CPU for the API and database. If you add the translation
service later, budget its memory from Ollama's share; the shared inference pool keeps LLM and MT from
running at the same time (see [TRANSLATION.md](TRANSLATION.md)).

These limits fit the default models (`qwen3.5:4b` chat, `qwen3-embedding:0.6b` embeddings). How many
users this host can serve is **not known until measured**: run the benchmark (below) on the server.

## First deployment (plain Docker Compose)

```bash
git clone https://github.com/faizy102/ai-engines.git xy-ai && cd xy-ai
cp .env.example .env
```

Edit `.env`:

```bash
# generate each secret separately
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

| Variable | Production value |
| --- | --- |
| `POSTGRES_PASSWORD`, `REDIS_PASSWORD` | random |
| `JWT_SECRET`, `API_KEY_PEPPER` | random, ≥ 32 chars |
| `ENCRYPTION_KEYS` | `k1:<random base64 32 bytes>` |
| `PUBLIC_APP_URL`, `CORS_ORIGINS` | `https://ai.example.com` |
| `COOKIE_SECURE` | `true` (default in compose) |
| `ALLOW_SIGNUP` | `false` to run invite-only (default in compose) |
| `BOOTSTRAP_ADMIN_EMAIL` / `BOOTSTRAP_ADMIN_PASSWORD` | first super admin; remove the password after first boot |

The `DATABASE_URL` and `REDIS_URL` values in `.env` are for local development; compose builds the
container URLs from `POSTGRES_*` and `REDIS_PASSWORD`.

```bash
docker compose --profile cpu up -d --build
infrastructure/ollama/pull-models.sh          # qwen3.5:4b + qwen3-embedding:0.6b
docker compose ps                              # all services healthy
```

Without the bootstrap variables, create a super admin with the CLI:

```bash
docker compose exec api node dist/cli/create-admin.js --email ops@example.com --name "Ops" --password '...'
```

Sign in, create an organization, and check **Admin → Monitoring**: Ollama reachable, worker online,
no alerts. Models can also be pulled from **Providers → Local Ollama** (limited to
`OLLAMA_PULL_ALLOWLIST`).

TLS: put Caddy, Traefik or a cloud load balancer in front of port 80 (or set `HTTP_PORT`), and
forward `X-Forwarded-Proto`. The API trusts proxy headers (`TRUST_PROXY=true` in compose).

## EasyPanel

EasyPanel runs its own Traefik proxy on ports 80/443 and issues certificates.

1. Create a project and add a **Compose** service from this Git repository (`docker-compose.yml`).
2. Environment: paste the production `.env` values and add `COMPOSE_PROFILES=cpu` (selects the
   profile) and `HTTP_PORT=8080` (or any free port; Traefik owns 80).
3. Deploy, then open **Domains** and route your domain to service `nginx`, port `80`, with HTTPS.
4. Pull the models from the dashboard or the service console:
   `docker compose exec ollama ollama pull qwen3.5:4b`.

Menu names vary between EasyPanel versions; the requirements are the profile, a non-conflicting
host port for Nginx, and the domain pointing at the `nginx` service.

## Measuring capacity

```bash
docker compose exec api node dist/cli/benchmark.js --model qwen3.5:4b --concurrency 1,2 --requests 4 --max-tokens 128
docker compose cp api:/app/benchmark-results ./benchmark-results
```

The benchmark sends requests straight to Ollama (bypassing the platform queue) and reports time to
first token, latency p50/p95, generation tokens/s, aggregate throughput and model memory, per
concurrency level. Use the numbers to set `HOST_INFERENCE_CONCURRENCY` (raise it only if aggregate
throughput improves without unacceptable latency), `INFERENCE_QUEUE_MAX_SIZE` and
`INFERENCE_QUEUE_MAX_WAIT_MS`. Publish capacity figures only from these measurements.

## Upgrades

```bash
git pull
docker compose --profile cpu up -d --build   # migrate runs before api/worker start
```

Migrations are forward-only; back up first (below). The API drains in-flight requests on `SIGTERM`
(up to 15 s); streaming chats interrupted by a restart are marked `FAILED` by the worker and can be
regenerated.

## Backups

```bash
# database (daily via cron; keep copies off the server)
docker compose exec -T postgres pg_dump -U xyai -Fc xyai > backup-$(date +%F).dump
# restore
docker compose exec -T postgres pg_restore -U xyai -d xyai --clean --if-exists < backup-YYYY-MM-DD.dump
```

Also keep a copy of `.env`: without `ENCRYPTION_KEYS` stored provider credentials cannot be decrypted,
and without `API_KEY_PEPPER` every API key stops working. Redis holds only transient state; the
`ollama` volume can be re-downloaded.

## Monitoring and logs

- `docker compose logs -f api worker` (JSON logs; authorization headers and cookies are redacted).
- `GET /health` (liveness), `GET /health/ready` (Postgres + Redis), `/nginx-health`.
- Dashboard **Admin → Monitoring** for host, inference, queue and worker status with alerts.

## Local development

```bash
pnpm install
cp .env.example .env            # fill in the REQUIRED secrets
pnpm infra:dev                  # Postgres, Redis, Ollama in Docker
pnpm db:deploy && pnpm db:seed  # schema + [DEV] demo data
pnpm dev                        # api :4000, worker, web :3000
pnpm test                       # unit tests
pnpm test:integration           # API integration tests (uses a separate *_test database and Redis DB 15)
```

On macOS, Docker cannot use the GPU, so Ollama in Docker is CPU-only and slow. For development,
install Ollama natively (Metal acceleration), start only `docker compose up -d postgres redis`, and
keep `OLLAMA_BASE_URL=http://localhost:11434`.
