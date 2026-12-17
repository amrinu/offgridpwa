# Stage 1: Build PWA Client, Service Worker Manifest & Self-Contained Node Server
FROM node:20-slim AS builder
WORKDIR /app

# Set --build-arg FETCH_LOCAL_MODEL=true to bake self-hosted on-device Gemma 3 1B-IT shards (~920 MB)
# directly into the image. Default is false for fast CI/Docker builds; mount /app/public/models at runtime if desired.
ARG FETCH_LOCAL_MODEL=false

COPY .npmrc package.json package-lock.json ./
RUN npm ci

COPY . .
RUN if [ "$FETCH_LOCAL_MODEL" = "true" ]; then npm run fetch:model; else npm run stage:assets; fi \
  && npm run build

# Stage 2: Minimal Hardened Non-Root Production Runtime (Zero node_modules required)
FROM node:20-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=8080
ENV HOST=0.0.0.0
ENV DATA_DIR=/app/data

COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/dist ./dist
RUN mkdir -p /app/data /app/public/models && chown -R node:node /app/data /app/public

USER node
EXPOSE 8080
STOPSIGNAL SIGTERM

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/server/index.mjs"]
