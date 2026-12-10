# IT Asset Management System

Web application for tracking IT assets, employees, assignments, licenses and reports.

- `backend/`: Node.js, Express, PostgreSQL API
- `frontend/`: React and Vite web app
- `docker-compose.yml`, `deploy.env.example`: container deployment
- `docs/`: documentation

## Quick start (local)

```powershell
cd backend
npm install
copy .env.example .env
npm run dev:db        # embedded Postgres, keep running
# in a second terminal, with ADMIN_DATABASE_URL, ITAM_OWNER_PASSWORD, ITAM_APP_PASSWORD set:
npm run db:setup
npm run create-admin -- --email admin@example.com --password '<12+ characters>'
npm run dev           # API on :3000

cd ..\frontend
npm install
npm run dev           # web app on :5173
```

## Tests and release gate

- `npm test` in `backend/` and `frontend/`
- `npm run verify` in `backend/` and `frontend/` (type-check, build, tests; the backend also runs lint)

## Deployment and operations

See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for environment variables, migrations, backup and restore (requires `pg_dump` and `pg_restore`, or `PG_BIN_DIR`), container deployment, and the release gate.

## Start the project

`.\start.ps1` (Windows) or `./start.sh` runs `start.mjs`: it checks the database connection (starting the embedded dev database if needed), checks that the tables exist, then starts the API (http://localhost:3000) and web app (http://localhost:5173). On a new database run `.\start.ps1 --init` once to create roles, tables and seed data. Use `--no-web` to start only the API.

