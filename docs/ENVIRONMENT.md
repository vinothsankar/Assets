# Environment findings

Checked on the dev machine (Windows, PowerShell).

| Item | Result |
|---|---|
| Node | v21.7.3 |
| npm | 10.5.0 |
| Docker CLI | 29.6.2 installed; `docker compose` v5.3.1 installed |
| Docker daemon | **Not running** (Docker Desktop engine pipe missing) |
| Local PostgreSQL | **Not installed** (no `psql`, no `pg_dump`, no postgres service, no `C:\Program Files\PostgreSQL`) |
| `embedded-postgres` npm | **Works.** `embedded-postgres@19.0.0-beta.20` installed (binary package `@embedded-postgres/windows-x64`). Initialised, started on port 54329, queried with `pg` (`PostgreSQL 19.0 on x86_64-windows`), stopped cleanly. |
| Playwright browsers | **Works.** `playwright@1.65.2`; `npx playwright install chromium` succeeded (chromium-1255, headless shell). |

## Recommendation: embedded-postgres

Use `embedded-postgres` for both dev and the backend test suite. It is a real PostgreSQL server, needs no admin rights or daemon, and is installed through npm.

Notes:
- The tested version is a PostgreSQL 19 beta build. Pin a stable major with `npm i -D embedded-postgres@<version>` (for example a 17.x or 16.x tag from `npm view embedded-postgres versions`) and avoid Postgres 19-only features.
- `pg_dump` is not available on the machine. Backups should use the binaries bundled in `node_modules/@embedded-postgres/windows-x64/native/bin`, or be implemented in code.
- Docker Desktop is installed, so Docker Postgres is an alternative once the daemon is started.

### Commands

```powershell
# in backend/
npm i -D embedded-postgres
npm i pg

# Start a dev DB (run as a background process, do not block):
#   node scripts/dev-db.mjs
```

Minimal script (`backend/scripts/dev-db.mjs`):

```js
import EmbeddedPostgres from 'embedded-postgres';
const pg = new EmbeddedPostgres({
  databaseDir: './.pgdata', user: 'postgres', password: 'postgres',
  port: 54320, persistent: true,
});
await pg.initialise();   // skip if ./.pgdata already exists
await pg.start();
await pg.createDatabase('itam');
```

Tests: start an instance with `persistent: false`, a temp `databaseDir` and a free port in the global setup, then `await pg.stop()` in teardown.

Connection string for dev: `postgres://postgres:postgres@localhost:54320/itam`

Playwright: `npx playwright install chromium`.

Add `.pgdata` to `.gitignore` when the backend is created.
