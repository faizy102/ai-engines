# Deployment

Target: a single VPS such as Hostinger KVM 4 (4 vCPU, 16 GB RAM, no GPU), managed with EasyPanel or
plain Docker Compose. The same files run on a GPU host with the `gpu` profile.

## Compose profiles

| Profile | Services | Use |
| --- | --- | --- |
| `dev` | postgres, redis, ollama | Infrastructure for running the apps on your machine (`pnpm dev`). |
| `cpu` | postgres, redis, ollama, migrate, api, worker, web, nginx | Production on a CPU-only server. |
| `gpu` | as `cpu`, with `ollama-gpu` (NVIDIA) instead of `ollama` | Production on a GPU server (needs `nvidia-container-toolkit`). |

For EasyPanel use `docker-compose.easypanel.yml` instead: the `cpu` stack with no profiles and no
published ports (see [EasyPanel](#easypanel)).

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
openssl rand -hex 24      # POSTGRES_PASSWORD, REDIS_PASSWORD (hex: they go inside connection URLs)
openssl rand -base64 32   # JWT_SECRET, API_KEY_PEPPER, and the key in ENCRYPTION_KEYS (one each)
```

| Variable | Production value |
| --- | --- |
| `POSTGRES_PASSWORD`, `REDIS_PASSWORD` | random hex (base64 can contain `/` or `+`, which break the database and Redis URLs) |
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

Use `docker-compose.easypanel.yml`. It is the `cpu` stack adapted to EasyPanel. EasyPanel runs
`docker compose up --build -d` and its Traefik proxy owns ports 80/443, so the file has no profiles
and no published ports. The domain is routed to the `nginx` service, and Postgres, Redis and
Ollama are reachable only on the internal Compose network.

1. **Server.** Install EasyPanel on the VPS: Hostinger offers an EasyPanel OS template, or on plain
   Ubuntu run `curl -sSL https://get.docker.com | sh`, then
   `docker run --rm -it -v /etc/easypanel:/etc/easypanel -v /var/run/docker.sock:/var/run/docker.sock:ro easypanel/easypanel setup`.
   Open `http://<server-ip>:3000` and create the panel admin. The firewall needs only 22, 80, 443
   and the panel port.
2. **DNS.** Point an `A` record (for example `ai.example.com`) at the server IP.
3. **Secrets.** Generate them as in the table above (hex for the Postgres and Redis passwords).
4. **Service.** Create a project, add a **Compose** service, and choose **Git** as the source:
   repository `https://github.com/faizy102/ai-engines.git`, branch `main`, build path `/`,
   Compose file `docker-compose.easypanel.yml`. For a private repository, add the deploy key
   EasyPanel shows to the GitHub repository as a read-only deploy key.
5. **Environment.** EasyPanel pre-fills the editor from `.env.example`. Those are development
   values, so replace all of them with the block below, then enable **Create .env file**.

   ```bash
   PUBLIC_APP_URL=https://ai.example.com
   POSTGRES_PASSWORD=<hex>
   REDIS_PASSWORD=<hex>
   JWT_SECRET=<base64>
   API_KEY_PEPPER=<base64>
   ENCRYPTION_KEYS=k1:<base64>
   ALLOW_SIGNUP=false
   BOOTSTRAP_ADMIN_EMAIL=you@example.com
   BOOTSTRAP_ADMIN_PASSWORD=<at least 10 characters>
   ```

   Everything else has production defaults (see the memory budget above); override a value here,
   for example `OLLAMA_MEMORY_LIMIT`, only if needed.
6. **Deploy.** The first deploy builds the images on the server and takes several minutes. When it
   finishes, `migrate` shows as exited: it applies migrations once and stops, and that is expected.
7. **Domain.** Add the domain to the Compose service: host `ai.example.com`, service `nginx`,
   port `80`, HTTPS on, internal protocol HTTP. Do not add domains for `postgres`, `redis`,
   `ollama` or `api`.
8. **Check.** `https://ai.example.com/health/ready` returns `ready`, `/login` loads, and `/docs`
   shows the API reference.
9. **First sign-in.** Sign in as the bootstrap admin and create an organization (the dashboard
   offers it when you have none).
10. **Models.** In **Providers → Local Ollama**, pull `qwen3.5:4b` (and `qwen3-embedding:0.6b`
    for embeddings). Alternatively, over SSH: `docker ps --format '{{.Names}}' | grep ollama` to
    find the container, then `docker exec <container> ollama pull qwen3.5:4b`. The worker syncs
    the model within a minute and makes `DEFAULT_CHAT_MODEL` the default.
11. **Lock down.** Remove `BOOTSTRAP_ADMIN_PASSWORD` from the environment and deploy again.
    Store the environment values in a password manager, because without `ENCRYPTION_KEYS` and
    `API_KEY_PEPPER` stored credentials and API keys stop working.
12. **Measure.** Run the benchmark (below) with `docker exec <api container> node dist/cli/benchmark.js …`
    before deciding how many users the server can take.

Updates: push to `main`, then press **Deploy** (migrations run before the API and worker
start). For backups and the benchmark, use `docker exec <container>` in place of
`docker compose exec <service>` in the commands below.

Menu names vary between EasyPanel versions. What matters is: the Compose file
`docker-compose.easypanel.yml`, the environment written to `.env`, and the domain pointing at
`nginx:80`.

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
