# Deployment and operations

All npm scripts below are defined in `backend/package.json` and `frontend/package.json`. There is no root `package.json`; run each command in the directory shown.

Prerequisites: Node.js 20 or later (the frontend requires `>=20 <23`). Docker is only needed for container deployment.

## 1. Local setup (embedded Postgres)

Development and the backend tests use the `embedded-postgres` npm package (a real PostgreSQL server, no install or admin rights needed).

```powershell
# Backend (terminal 1)
cd backend
npm install
copy .env.example .env      # then edit as needed
npm run dev:db              # starts embedded Postgres on port 54320, data in backend/.pgdata (keep running)
```

```powershell
# Backend (terminal 2)
cd backend
# db:setup needs ADMIN_DATABASE_URL, ITAM_OWNER_PASSWORD and ITAM_APP_PASSWORD (see section 2)
npm run db:setup            # creates roles and the itam database, runs migrations, grants, seeds
npm run dev                 # API on http://localhost:3000
```

```powershell
# Frontend (terminal 3)
cd frontend
npm install
npm run dev                 # Vite on http://localhost:5173
```

## 2. Environment variables

The backend validates variables at startup (`src/config/env.ts`). On failure it exits and prints only the names of the invalid variables. `backend/.env.example` is the full reference; the main ones:

| Variable | Purpose |
|---|---|
| `DATABASE_URL` (required) | Application connection, e.g. `postgres://postgres:postgres@localhost:54320/itam` locally |
| `ADMIN_DATABASE_URL`, `ITAM_OWNER_PASSWORD`, `ITAM_APP_PASSWORD` | Used only by `npm run db:setup` (superuser connection and role passwords) |
| `NODE_ENV`, `PORT`, `LOG_LEVEL` | Runtime |
| `CORS_ORIGINS`, `APP_BASE_URL` | Allowed browser origins; base URL for password reset links |
| `COOKIE_SECURE` | Set `true` behind HTTPS |
| `SESSION_IDLE_MINUTES`, `SESSION_ABSOLUTE_HOURS`, `RATE_LIMIT_AUTH_PER_MIN`, `RATE_LIMIT_GLOBAL_PER_MIN` | Session and rate limits |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Optional. Without `SMTP_HOST`, reset links are written to the server log |
| `STORAGE_DRIVER` (`local` or `s3`), `STORAGE_DIR`, `S3_*`, `MAX_UPLOAD_BYTES` | File storage |
| `NOTIFICATION_INTERVAL_MINUTES` | Notification job interval |
| `BACKUP_DIR`, `BACKUP_RETENTION_DAYS`, `BACKUP_INTERVAL_HOURS`, `PG_BIN_DIR` | Backups (section 5) |

Default currency, timezone and the report export row cap are not environment variables. They live in the `application_settings` table and are managed in the Settings screen.

## 3. Migrations

```powershell
cd backend
npm run migrate up          # apply pending migrations (DATABASE_URL must be set, owner role needed for DDL)
npm run migrate down        # roll back one migration
```

`npm run db:setup` already runs migrations and is safe to re-run.

## 4. First admin

```powershell
cd backend
npm run create-admin -- --email admin@example.com --password '<12+ characters>' [--name 'Full Name']
```

Requires `DATABASE_URL`. It creates a Super Admin only if none exists; otherwise it reports that and creates nothing.

## 5. Backup and restore

Backups are `pg_dump --format=custom` files with the `.dump` suffix. Backup and restore need `pg_dump` and `pg_restore`. The scripts look for them in this order:

1. The directory in `PG_BIN_DIR`.
2. Binaries bundled with `embedded-postgres` (when installed).
3. The system `PATH`.

If none is found, the script fails with a message asking you to install the PostgreSQL client tools or set `PG_BIN_DIR`. On a machine without PostgreSQL, install the client tools (for example the PostgreSQL package, or `postgresql-client` on Linux) and point `PG_BIN_DIR` at the folder containing both binaries.

```powershell
cd backend
npm run backup                  # one backup now, into BACKUP_DIR (default backups/)
npm run backup:schedule         # recurring backups; retention default 30 days (minimum 30), interval default 24 h (maximum 24)
```

Restore into a new, empty database, verify it, then switch `DATABASE_URL`:

```powershell
npm run restore -- <backup-file> <target-database-url> --create
# example
npm run restore -- backups\itam-2025-01-01.dump postgres://postgres:postgres@localhost:54320/itam_restored --create
```

`--create` creates the target database first (the name must match `[A-Za-z0-9_]+`). Without it the target must already exist and be empty. Also back up the file storage directory (`STORAGE_DIR`, or the S3 bucket); the database dump does not contain uploaded files.

## 6. Container deployment

Files: `docker-compose.yml` and `deploy.env.example` at the repository root. Services: `postgres` (17), `db-setup` (one-shot roles, migrations, seed), `backend`, `frontend` (served on `WEB_PORT`, default 8080), and `backup` (scheduled `pg_dump`).

```powershell
copy deploy.env.example .env     # set POSTGRES_PASSWORD, ITAM_OWNER_PASSWORD, ITAM_APP_PASSWORD
docker compose up -d --build
docker compose run --rm backend npx tsx scripts/create-admin.ts --email you@example.com --password '<12+ chars>'
```

Open `http://localhost:8080` (or your `WEB_PORT`). Optional variables in `.env`: `WEB_PORT`, `CORS_ORIGINS`, `COOKIE_SECURE`, `BACKUP_RETENTION_DAYS`, `BACKUP_INTERVAL_HOURS`. The stack speaks plain HTTP; put a TLS terminator in front and set `COOKIE_SECURE=true`.

Volumes: `pgdata` (database), `storage` (uploaded files), `backups` (dumps). The `backup` container uses the `pg_dump` available in the backend image. To restore, run `restore.ts` in a backend container with the `backups` volume mounted, as in section 5.

## 7. Running tests

```powershell
cd backend;  npm test          # vitest run (starts a temporary embedded Postgres)
cd frontend; npm test          # vitest --run
```

Other checks: `npm run typecheck` and `npm run lint` (backend), `npm run typecheck` and `npm run build` (frontend).

## 8. Release gate

```powershell
cd backend;  npm run verify
cd frontend; npm run verify
```

Backend `verify` runs type-check, lint, build and the full test suite. Frontend `verify` runs type-check, build and the tests (no lint step). Both print the passed and failed test counts and exit non-zero on any failure. A release requires both `verify` commands to pass.

