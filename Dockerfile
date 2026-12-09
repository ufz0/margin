# syntax=docker/dockerfile:1

# Multi-stage build. The client toolchain stays in the builder stage; the runtime
# stage gets production dependencies, the built client, and the API server.
#
# The app uses Node's built-in node:sqlite, so the runtime stage needs no build
# tools and no native modules.

FROM node:26-bookworm-slim AS build

WORKDIR /src

# Dependency manifests first, so dependency layers are cached independently from
# application source changes.
COPY package.json package-lock.json ./
RUN npm ci

COPY index.html vite.config.js ./
COPY client ./client
COPY public ./public

RUN npm run build && test -f dist/index.html

FROM node:26-bookworm-slim AS runtime

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3005 \
    DATA_DIR=/data

# curl is used by the healthcheck; nothing else is installed here.
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Production dependencies only: the client build tooling stays in the builder.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=build /src/dist ./dist
COPY server ./server

# The state directory is a bind mount from the repository, so it must be writable
# by the host UID that Compose passes through.
RUN test -f /app/dist/index.html \
    && mkdir -p /data \
    && chown -R node:node /app /data

USER node

EXPOSE 3005

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD curl -fsS "http://127.0.0.1:${PORT}/api/health" || exit 1

CMD ["node", "server/index.js"]
