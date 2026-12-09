# syntax=docker/dockerfile:1

FROM node:26-bookworm-slim AS build

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY index.html vite.config.js ./
COPY client ./client
COPY public ./public
COPY server ./server

RUN npm run build && test -f dist/index.html

FROM node:26-bookworm-slim AS runtime

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3005 \
    DATA_DIR=/data

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=build /app/dist ./dist
COPY server ./server

RUN test -f /app/dist/index.html && mkdir -p /data && chown -R node:node /app /data

USER node

EXPOSE 3005
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3005) + '/').then((response) => { const type = response.headers.get('content-type') || ''; process.exit(response.ok && type.includes('text/html') ? 0 : 1); }).catch(() => process.exit(1))"

CMD ["node", "server/index.js"]
