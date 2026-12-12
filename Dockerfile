# syntax=docker/dockerfile:1.7
#
# Stratosfera API + worker — multi-stage production image (Node 22, non-root).
#
#   docker build --target api     -t stratosfera-api .
#   docker build --target worker  -t stratosfera-worker .
#   docker build --target migrate -t stratosfera-migrate .   # one-shot `prisma migrate deploy`
#
# The web app ships to Vercel and is not part of this image.

ARG NODE_IMAGE=node:22-bookworm-slim

# ---------------------------------------------------------------------------
# base: pnpm via corepack (pinned to package.json#packageManager)
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    HUSKY=0 \
    CI=true
# Prisma needs OpenSSL to pick (and later load) the right query engine.
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
RUN corepack enable && corepack prepare pnpm@9.15.0 --activate
WORKDIR /app

# ---------------------------------------------------------------------------
# build: install the API's workspace graph (api → db → shared), generate the
# Prisma client and bundle the API + worker with tsup.
# ---------------------------------------------------------------------------
FROM base AS build
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/db/package.json packages/db/prisma.config.ts packages/db/
COPY packages/db/prisma packages/db/prisma
COPY packages/shared/package.json packages/shared/
# `@stratosfera/db` postinstall runs `prisma generate` (schema copied above).
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter "@stratosfera/api..."
COPY packages/shared packages/shared
COPY packages/db packages/db
COPY apps/api apps/api
RUN pnpm --filter @stratosfera/db prisma:generate \
 && pnpm --filter @stratosfera/api build

# ---------------------------------------------------------------------------
# prod-deps: production-only node_modules + the generated Prisma client.
# tsup bundles @stratosfera/* into dist/, so only npm runtime deps are needed.
# ---------------------------------------------------------------------------
FROM build AS prod-deps
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    set -eu; \
    resolve_client() { node -p "require('path').join(require('fs').realpathSync(require('path').dirname(require.resolve('@prisma/client/package.json', { paths: ['$1'] }))), '..', '..', '.prisma')"; }; \
    generated="$(resolve_client /app/packages/db)"; \
    test -f "$generated/client/schema.prisma"; \
    cp -R "$generated" /tmp/prisma-generated; \
    rm -rf node_modules apps/*/node_modules packages/*/node_modules; \
    pnpm install --frozen-lockfile --prod --ignore-scripts --filter "@stratosfera/api..."; \
    target="$(resolve_client /app/apps/api)"; \
    rm -rf "$target"; \
    cp -R /tmp/prisma-generated "$target"; \
    test -f "$target/client/schema.prisma"

# ---------------------------------------------------------------------------
# runtime-base: slim, non-root, production env
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime-base
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
WORKDIR /app
# Root-owned, read-only for the runtime user (code is immutable at runtime).
COPY --from=prod-deps /app/package.json ./package.json
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/apps/api/package.json ./apps/api/package.json
COPY --from=prod-deps /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=prod-deps /app/apps/api/dist ./apps/api/dist
# Writable scratch dir (local storage fallback; production uses S3 / R2).
RUN mkdir -p /app/apps/api/.tmp && chown node:node /app/apps/api/.tmp
WORKDIR /app/apps/api
USER node

# ---------------------------------------------------------------------------
# api: HTTP server (Express) on :4000
# ---------------------------------------------------------------------------
FROM runtime-base AS api
ENV PORT=4000
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || '4000') + '/health/live').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
STOPSIGNAL SIGTERM
CMD ["node", "dist/index.js"]

# ---------------------------------------------------------------------------
# worker: BullMQ consumers (no HTTP). Healthy = Redis reachable from the worker.
# ---------------------------------------------------------------------------
FROM runtime-base AS worker
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "--input-type=module", "-e", "import { Redis } from 'ioredis'; const r = new Redis(process.env.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 3000 }); r.connect().then(() => r.ping()).then(() => { r.disconnect(); process.exit(0); }, () => process.exit(1));"]
STOPSIGNAL SIGTERM
CMD ["node", "dist/worker.js"]

# ---------------------------------------------------------------------------
# migrate: one-shot `prisma migrate deploy` (uses DIRECT_URL, the migrator role)
# ---------------------------------------------------------------------------
FROM build AS migrate
ENV NODE_ENV=production
WORKDIR /app/packages/db
USER node
CMD ["node_modules/.bin/prisma", "migrate", "deploy"]
