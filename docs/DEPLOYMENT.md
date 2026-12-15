# Deployment

Target: a single VPS such as Hostinger KVM 4 (4 vCPU, 16 GB RAM, no GPU), managed with EasyPanel or
plain Docker Compose. The same files run on a GPU host with the `gpu` profile.

## Compose profiles

| Profile | Services | Use |
| --- | --- | --- |
| `dev` | postgres, redis, ollama | Infrastructure for running the apps on your machine (`pnpm dev`). |
| `cpu` | postgres, redis, ollama, migrate, api, worker, web, nginx | Production on a CPU-only server. |
| `gpu` | as `cpu`, with `ollama-gpu` (NVIDIA) instead of `ollama` | Production on a GPU server (needs `nvidia-container-toolkit`). |

For EasyPanel, see [EasyPanel](#easypanel): either separate EasyPanel services or
`docker-compose.easypanel.yml` (the `cpu` stack with no profiles and no published ports).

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

There are two ways to deploy on EasyPanel:

- **Separate services** (recommended): EasyPanel's own Postgres and Redis services, plus one App
  service for each of Ollama, `migrate`, `api`, `worker` and `web`. Each piece has its own logs,
  resources and deploy button. The web app and the API get their own subdomains.
- **One Compose service**: the whole stack from `docker-compose.easypanel.yml` behind a single
  domain.

Before either: install EasyPanel and generate the secrets.

- **Server.** Hostinger offers an EasyPanel OS template. On plain Ubuntu, run
  `curl -sSL https://get.docker.com | sh`, then
  `docker run --rm -it -v /etc/easypanel:/etc/easypanel -v /var/run/docker.sock:/var/run/docker.sock:ro easypanel/easypanel setup`,
  and open `http://<server-ip>:3000`. The firewall only needs ports 22, 80, 443 and the panel port.
- **Secrets.** Generate them as in the table above: hex for passwords, base64 for
  `JWT_SECRET`, `API_KEY_PEPPER` and the key in `ENCRYPTION_KEYS`.

### Option 1: separate services (recommended)

| Service | EasyPanel type | Source | Domain |
| --- | --- | --- | --- |
| Postgres (any name, e.g. `aiservicedb`) | Postgres | image `pgvector/pgvector:pg17` | none |
| Redis (e.g. `redis`) | Redis | default image | none |
| `ollama` | App | Docker image `ollama/ollama:latest` | **none, ever** |
| `migrate` | App | this repo, Dockerfile, `APP=migrate` | none |
| `api` | App | this repo, Dockerfile, `APP=api` | `api.ai.example.com` → port `4000` |
| `worker` | App | this repo, Dockerfile, `APP=worker` | none |
| `web` | App | this repo, Dockerfile, `APP=web` | `ai.example.com` → port `3000` |

All Node services build from one Dockerfile. EasyPanel cannot pick a Dockerfile stage, but it passes
a service's environment variables to the build as build arguments, and the `APP` variable selects
the stage.

Services in a project reach each other at `<project>_<service>`. For example, Postgres service
`aiservicedb` in project `products_staging` is reached at `products_staging_aiservicedb`. The
Credentials tab of a database shows its internal host and its full internal connection URL.

1. **DNS.** Create two `A` records pointing to the server: `ai.example.com` (dashboard) and
   `api.ai.example.com` (API). Both must be under the same registered domain. The session cookie
   is `SameSite=Strict` and only crosses between subdomains of one site. Don't mix your own
   domain with EasyPanel's generated domains.
2. **Postgres.** In the project, add a **Postgres** service. Before the first deploy, set its
   image to `pgvector/pgvector:pg17` in **Advanced**. The migrations need the `vector`
   extension, which the default `postgres` image lacks. If the service already exists and holds
   no data you need, change its image to `pgvector/pgvector:pg<same major version>` and deploy
   it again. Set its memory limit to 2048 MB. From **Credentials**, copy the **Internal
   Connection URL**; it becomes `DATABASE_URL`, for example
   `postgres://postgres:<password>@products_staging_aiservicedb:5432/products_staging?sslmode=disable`.
3. **Redis.** Add a **Redis** service and copy its **Internal Connection URL**; it becomes
   `REDIS_URL`. Keep the default eviction policy (`noeviction`), which the job queue requires.
4. **Ollama.** Add an **App** service named `ollama` with source **Docker Image**
   `ollama/ollama:latest`. Configure:
   - Environment:

     ```bash
     OLLAMA_HOST=0.0.0.0:11434
     OLLAMA_NUM_PARALLEL=1
     OLLAMA_MAX_LOADED_MODELS=1
     OLLAMA_MAX_QUEUE=64
     OLLAMA_CONTEXT_LENGTH=8192
     OLLAMA_FLASH_ATTENTION=1
     OLLAMA_KV_CACHE_TYPE=q8_0
     OLLAMA_KEEP_ALIVE=10m
     ```

   - Storage: a **Volume** mounted at `/root/.ollama`, so models survive redeploys.
   - Resources: memory limit 10240 MB, CPU limit 3.5.

   Deploy. Never give it a domain or a published port, because Ollama has no authentication.
   The other services reach it at `http://<project>_ollama:11434`.
5. **Shared environment.** The `migrate`, `api` and `worker` services all use this block. If
   EasyPanel pre-fills an editor from `.env.example`, delete those development values first.

   ```bash
   DATABASE_URL=<Postgres → Credentials → Internal Connection URL>
   REDIS_URL=<Redis → Credentials → Internal Connection URL>
   OLLAMA_BASE_URL=http://<project>_ollama:11434
   PUBLIC_APP_URL=https://ai.example.com
   CORS_ORIGINS=https://ai.example.com
   TRUST_PROXY=true
   COOKIE_SECURE=true
   JWT_SECRET=<base64>
   API_KEY_PEPPER=<base64>
   ENCRYPTION_KEYS=k1:<base64>
   ALLOW_SIGNUP=false
   DEFAULT_CHAT_MODEL=qwen3.5:4b
   DEFAULT_EMBEDDING_MODEL=qwen3-embedding:0.6b
   OLLAMA_PULL_ALLOWLIST=qwen3.5:*,qwen3-embedding:*
   ```

   `api` and `worker` must have identical secrets.
6. **Git apps.** Add each of `migrate`, `api`, `worker` and `web` as an **App** service with the
   same source and build settings:
   - Source: GitHub `faizy102/ai-engines` (or Git `https://github.com/faizy102/ai-engines.git`),
     branch `main`, build path `/`.
   - Build: **Dockerfile**, file `infrastructure/docker/node.Dockerfile`.

   Then create and deploy them in this order:

   | Service | Environment | Settings |
   | --- | --- | --- |
   | `migrate` | `APP=migrate` and `DATABASE_URL` | Restart policy **On failure**. The logs end with "All migrations have been successfully applied", then the container stops; that is expected. |
   | `api` | `APP=api`, the shared block, `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PASSWORD` (≥ 10 characters) | Domain `api.ai.example.com`, HTTPS, port `4000`. Memory limit 768 MB. |
   | `worker` | `APP=worker` and the shared block | No domain. Memory limit 512 MB. |
   | `web` | `APP=web` and `NEXT_PUBLIC_API_URL=https://api.ai.example.com` | Domain `ai.example.com`, HTTPS, port `3000`. Memory limit 512 MB. |

   `NEXT_PUBLIC_API_URL` is built into the web app, so after changing it, deploy `web` again.
   A build without `APP` fails with "Set the APP build argument…".
7. **Check.** `https://api.ai.example.com/health/ready` returns `ready`,
   `https://api.ai.example.com/docs` shows the API reference, and `https://ai.example.com`
   shows the sign-in page.
8. **First sign-in.** Sign in as the bootstrap admin and create an organization.
9. **Models.** In **Providers → Local Ollama**, pull `qwen3.5:4b` (and `qwen3-embedding:0.6b`). The
   worker makes `DEFAULT_CHAT_MODEL` the default once it is downloaded.
10. **Lock down.** Remove `BOOTSTRAP_ADMIN_PASSWORD` from `api` and deploy it again. Keep the
    secrets in a password manager.
11. **Measure.** Open the `api` service console, or over SSH use `docker exec`, and run
    `node dist/cli/benchmark.js --model qwen3.5:4b --concurrency 1,2` (see below).

Updates: deploy `migrate` first, then `api`, `worker` and `web`. With GitHub auto-deploy, all of
them start at once. That is fine for most changes, but deploy by hand, in order, when an update
contains a migration.

OpenAI-compatible clients use `https://api.ai.example.com/v1` as the base URL.

### Option 2: one Compose service

Use `docker-compose.easypanel.yml`. It is the `cpu` stack adapted to EasyPanel. EasyPanel runs
`docker compose up --build -d` and its Traefik proxy owns ports 80/443, so the file has no profiles
and no published ports. The domain is routed to the `nginx` service, and Postgres, Redis and
Ollama are reachable only on the internal Compose network.

1. **DNS.** Point an `A` record (for example `ai.example.com`) at the server IP.
2. **Service.** Create a project, add a **Compose** service, and choose **Git** as the source:
   repository `https://github.com/faizy102/ai-engines.git`, branch `main`, build path `/`,
   Compose file `docker-compose.easypanel.yml`. For a private repository, add the deploy key
   EasyPanel shows to the GitHub repository as a read-only deploy key.
3. **Environment.** EasyPanel pre-fills the editor from `.env.example`. Those are development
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
4. **Deploy.** The first deploy builds the images on the server and takes several minutes. When it
   finishes, `migrate` shows as exited: it applies migrations once and stops, and that is expected.
5. **Domain.** Add the domain to the Compose service: host `ai.example.com`, service `nginx`,
   port `80`, HTTPS on, internal protocol HTTP. Do not add domains for `postgres`, `redis`,
   `ollama` or `api`.
6. **Check.** `https://ai.example.com/health/ready` returns `ready`, `/login` loads, and `/docs`
   shows the API reference.
7. **First sign-in.** Sign in as the bootstrap admin and create an organization (the dashboard
   offers it when you have none).
8. **Models.** In **Providers → Local Ollama**, pull `qwen3.5:4b` (and `qwen3-embedding:0.6b`
    for embeddings). Alternatively, over SSH: `docker ps --format '{{.Names}}' | grep ollama` to
    find the container, then `docker exec <container> ollama pull qwen3.5:4b`. The worker syncs
    the model within a minute and makes `DEFAULT_CHAT_MODEL` the default.
9. **Lock down.** Remove `BOOTSTRAP_ADMIN_PASSWORD` from the environment and deploy again.
    Store the environment values in a password manager, because without `ENCRYPTION_KEYS` and
    `API_KEY_PEPPER` stored credentials and API keys stop working.
10. **Measure.** Run the benchmark (below) with `docker exec <api container> node dist/cli/benchmark.js …`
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
