# Backend image: API server plus the operational scripts (db-setup, backup, restore, create-admin).
# Alpine 3.21+ ships PostgreSQL 17 client tools, matching the server version.
FROM node:20-alpine
RUN apk add --no-cache postgresql17-client
WORKDIR /app

COPY package.json package-lock.json ./
# Full install: scripts/*.ts run through tsx (a dev dependency).
RUN npm ci

COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
COPY migrations ./migrations
COPY scripts ./scripts
RUN npm run build

ENV NODE_ENV=production \
    PORT=3000 \
    STORAGE_DIR=/data/storage \
    BACKUP_DIR=/data/backups
RUN mkdir -p /data/storage /data/backups && chown -R node:node /data /app
USER node
EXPOSE 3000
CMD ["node", "dist/server.js"]
