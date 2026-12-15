# syntax=docker/dockerfile:1.7
#
# One Dockerfile for every Node service:
#   migrate : applies Prisma migrations, then exits
#   api     : Fastify API            (node dist/main.js)
#   worker  : BullMQ background jobs (node dist/main.js)
#   web     : Next.js standalone     (node apps/web/server.js)
#
# docker-compose picks the stage with `target`. Builders that cannot choose a stage (EasyPanel App
# services) set the APP build argument instead; EasyPanel passes service environment variables as
# build arguments, so APP=api in the service's environment is enough.
#
# Build context is the repository root. Only the stages the chosen service needs are built.

ARG NODE_IMAGE=node:22-bookworm-slim
ARG APP=missing-app

# ---------------------------------------------------------------- base
FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    CI=true \
    NEXT_TELEMETRY_DISABLED=1
# OpenSSL: Prisma's schema engine (used by `prisma generate`/`migrate`) links against it.
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
# Pinned pnpm (corepack's signature keys are unreliable in older Node images).
RUN npm install -g pnpm@10.34.10 && pnpm config set store-dir /pnpm/store
WORKDIR /repo

# ---------------------------------------------------------------- build
# `pnpm fetch` needs only the lockfile, so the dependency download layer is cached until it changes.
FROM base AS build
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store pnpm fetch
COPY . .
# Installs offline from the fetched store; runs `prisma generate` via the database package.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store pnpm install --offline --frozen-lockfile

# ---------------------------------------------------------------- server bundles
FROM build AS build-server
RUN pnpm --filter @xy/api build && pnpm --filter @xy/worker build
# Self-contained production node_modules for each app (no dev dependencies, no workspace symlinks).
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm --filter @xy/api deploy --prod --legacy --prefer-offline /out/api && \
    pnpm --filter @xy/worker deploy --prod --legacy --prefer-offline /out/worker && \
    pnpm --filter @xy/database deploy --legacy --prefer-offline /out/database

# ---------------------------------------------------------------- migrate
FROM ${NODE_IMAGE} AS migrate
ENV NODE_ENV=production
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build-server --chown=node:node /out/database/node_modules ./node_modules
COPY --chown=node:node packages/database/package.json packages/database/prisma.config.ts ./
COPY --chown=node:node packages/database/prisma ./prisma
USER node
CMD ["node_modules/.bin/prisma", "migrate", "deploy"]

# ---------------------------------------------------------------- api
FROM ${NODE_IMAGE} AS api
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build-server --chown=node:node /out/api/node_modules ./node_modules
COPY --from=build-server --chown=node:node /repo/apps/api/package.json ./
COPY --from=build-server --chown=node:node /repo/apps/api/dist ./dist
# The benchmark CLI writes its JSON reports here (mount a volume to keep them).
RUN mkdir -p /app/benchmark-results && chown node:node /app/benchmark-results
USER node
EXPOSE 4000
# CLIs: node dist/cli/create-admin.js, node dist/cli/benchmark.js
CMD ["node", "--enable-source-maps", "dist/main.js"]

# ---------------------------------------------------------------- worker
FROM ${NODE_IMAGE} AS worker
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build-server --chown=node:node /out/worker/node_modules ./node_modules
COPY --from=build-server --chown=node:node /repo/apps/worker/package.json ./
COPY --from=build-server --chown=node:node /repo/apps/worker/dist ./dist
USER node
CMD ["node", "--enable-source-maps", "dist/main.js"]

# ---------------------------------------------------------------- web
FROM build AS build-web
# Empty means same origin (Nginx routes /v1 to the API). It is inlined at build time.
ARG NEXT_PUBLIC_API_URL=
ENV NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL}
RUN pnpm --filter @xy/web build

FROM ${NODE_IMAGE} AS web
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000
WORKDIR /app
COPY --from=build-web --chown=node:node /repo/apps/web/.next/standalone ./
COPY --from=build-web --chown=node:node /repo/apps/web/.next/static ./apps/web/.next/static
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]

# ---------------------------------------------------------------- APP selector (keep last)
FROM ${NODE_IMAGE} AS missing-app
RUN echo "Set the APP build argument to api, worker, web or migrate." >&2 && exit 1

FROM ${APP}
