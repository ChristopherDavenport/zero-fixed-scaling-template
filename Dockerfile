# syntax=docker/dockerfile:1.7

# ---- builder ----
FROM node:22-slim AS builder
WORKDIR /repo

RUN corepack enable && corepack prepare pnpm@9.12.0 --activate

# Manifests first for better layer caching.
COPY package.json pnpm-workspace.yaml tsconfig.base.json ./
COPY pnpm-lock.yaml* ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/

RUN pnpm install --frozen-lockfile=false

# Source.
COPY apps apps
COPY packages packages

RUN pnpm --filter @scaling-setup/web build
RUN pnpm --filter @scaling-setup/api build

# Prune to production deps only for the api.
RUN pnpm --filter @scaling-setup/api deploy --prod --legacy /pruned-api

# ---- runtime ----
FROM node:22-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080

# Layout mirrors the monorepo so apps/api/src/static.ts's relative path
# (../../web/dist) resolves correctly at runtime.
COPY --from=builder /pruned-api/node_modules ./api/node_modules
COPY --from=builder /pruned-api/dist        ./api/dist
COPY --from=builder /repo/apps/api/migrations ./api/migrations
COPY --from=builder /repo/apps/api/package.json ./api/package.json
COPY --from=builder /repo/apps/web/dist     ./web/dist

WORKDIR /app/api
EXPOSE 8080
CMD ["node", "dist/index.js"]
