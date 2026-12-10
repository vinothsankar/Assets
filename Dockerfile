# syntax=docker/dockerfile:1
# One Dockerfile, two targets. Building never starts anything.
#   docker build --target dev  -t app:dev  .
#   docker build --target prod -t app:prod .
# Run both with `docker compose up -d` (see README.md and docker-compose.yml).

ARG NODE_IMAGE=node:22-alpine

# --- shared build stages (only the ones a target needs are built) -----------------------------
FROM ${NODE_IMAGE} AS web-build
WORKDIR /build/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM ${NODE_IMAGE} AS api-build
WORKDIR /build/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci
COPY backend/tsconfig.json backend/tsconfig.build.json ./
COPY backend/src ./src
RUN npm run build

FROM ${NODE_IMAGE} AS api-deps
WORKDIR /build/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# --- dev: full toolchain, API via tsx, web app via the Vite dev server ---------------------------
FROM ${NODE_IMAGE} AS dev
RUN apk add --no-cache tini
# Non-root from the start, and files owned by "node" at copy time (no recursive chown layer).
USER node
WORKDIR /app
COPY --chown=node:node backend/package.json backend/package-lock.json ./backend/
RUN npm ci --prefix backend && npm cache clean --force
COPY --chown=node:node frontend/package.json frontend/package-lock.json ./frontend/
RUN npm ci --prefix frontend && npm cache clean --force
COPY --chown=node:node . .
ENV NODE_ENV=development \
    PORT=3000 \
    VITE_HOST=0.0.0.0 \
    STORAGE_DIR=/app/backend/storage
EXPOSE 3000 5173
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
STOPSIGNAL SIGTERM
ENTRYPOINT ["/sbin/tini", "--"]
# 1. initialise the database (idempotent)  2. start the API and the Vite dev server.
CMD ["sh", "-c", "cd backend && npx tsx src/bootstrap.ts && cd .. && exec node start.mjs"]

# --- prod: small runtime image, API serves the built web app ---------------------------------------
FROM ${NODE_IMAGE} AS prod
# tini is PID 1: it forwards SIGTERM and reaps child processes.
RUN apk add --no-cache tini
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    STATIC_DIR=/app/public \
    STORAGE_DIR=/data/storage
COPY --chown=node:node --from=api-deps  /build/backend/node_modules ./node_modules
COPY --chown=node:node --from=api-build /build/backend/dist ./dist
COPY --chown=node:node --from=web-build /build/frontend/dist ./public
COPY --chown=node:node backend/package.json ./
COPY --chown=node:node backend/migrations ./migrations
COPY --chown=node:node backend/src/db/seeds ./src/db/seeds
RUN mkdir -p /data/storage && chown -R node:node /data
USER node
VOLUME ["/data"]
EXPOSE 3000
# Initialisation can take a while on the first start (migrations), hence the long start period.
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
STOPSIGNAL SIGTERM
ENTRYPOINT ["/sbin/tini", "--"]
# The server starts only if initialisation succeeds. Superuser, owner and admin passwords are
# removed from the environment before the server process starts; it keeps only what it needs.
CMD ["sh", "-c", "node dist/bootstrap.js && unset POSTGRES_PASSWORD DB_OWNER_PASSWORD ADMIN_PASSWORD && exec node dist/server.js"]