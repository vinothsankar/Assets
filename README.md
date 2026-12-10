# IT Asset Management System

Web application for tracking IT assets, employees, assignments, stock, purchases and reports.

- `backend/`: Node.js, Express, PostgreSQL API
- `frontend/`: React and Vite web app
- `Dockerfile`: one file with a `dev` and a `prod` target
- `docker-compose.yml`, `.env.example`: run the app and its database
- `docs/`: documentation

## Without Docker (local)

```powershell
.\setup.ps1               # install packages (once)
.\start.ps1 --init        # check the database, create tables if missing, start API (:3000) and web app (:5173)
```

`start.mjs` uses an embedded dev Postgres and `backend/.env`. After the first run use `.\start.ps1`. Add `--no-web` to start only the API. Create an admin with `cd backend; npm run create-admin -- --email you@example.com --password "<12+ characters>"`.

## Docker

Building and running are two separate steps. **Building** (`docker build`) only creates an image. **Running** (`docker compose up -d`) only starts containers from an image that already exists; it never builds, and fails with a clear message if you forgot to build.

### 1. Configure: the root `.env` (once)

```powershell
copy .env.example .env      # Linux/macOS: cp .env.example .env
```

Edit `.env` and replace every `CHANGE_ME`. It is the only configuration file; Compose, the database container and the app all read it, and it is git-ignored. Never commit it.

| Variable | Meaning |
|---|---|
| `COMPOSE_PROFILES` | `prod` or `dev` chooses the app container (and so which image it needs). Add `,db` to also start the bundled database container, for example `prod,db`. |
| `APP_PORT`, `DEV_WEB_PORT` | Host ports for the app (default 3000) and, in dev, the Vite web server (default 5173). |
| `CORS_ORIGINS` | Address(es) users open the app at, comma separated, exactly as typed in the browser (for example `https://itam.example.com`). |
| `COOKIE_SECURE` | `true` when served over HTTPS (set this in production behind a TLS proxy), `false` for plain HTTP. |
| `POSTGRES_USER`, `POSTGRES_PASSWORD` | Database superuser. Used by the database container and, at startup only, to create the database and roles. |
| `DB_ENCODING` | Encoding of a newly created database cluster (default `UTF8`). Only applies when the data volume is first created. |
| `DB_HOST`, `DB_PORT`, `DB_NAME` | Where the app finds the database (default `db`, `5432`, `itam`). |
| `DB_OWNER_PASSWORD`, `DB_APP_PASSWORD` | Passwords of the roles created automatically: `itam_owner` (runs migrations) and `itam_app` (used by the running app, no permission to alter audit history). Any characters are allowed. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` | The default admin (see below). The password needs at least 12 characters. |
| `LOG_LEVEL`, `SESSION_*`, `RATE_LIMIT_*`, `SMTP_*`, `STORAGE_*`, `S3_*`, `MAX_UPLOAD_BYTES` | Optional tuning, all listed in `.env.example`. |

The app validates its settings at startup and exits, naming any invalid variable (never its value). No secret is stored in an image or a Dockerfile.

### Choosing the database

Use either the bundled Docker database or a PostgreSQL you already have. Only `.env` changes.

| | Bundled Docker container | Installed / existing PostgreSQL |
|---|---|---|
| `COMPOSE_PROFILES` | `prod,db` (or `dev,db`) | `prod` (or `dev`) |
| `DB_HOST` | `db` | `host.docker.internal` for Postgres on this machine, otherwise its hostname or IP |
| `DB_PORT` | `5432` | the server's port, usually `5432` |
| `POSTGRES_USER`, `POSTGRES_PASSWORD` | any values; they become the container's superuser | an existing superuser (or a role with CREATEDB and CREATEROLE) |

With an installed PostgreSQL:
- It must accept TCP connections from Docker. In `postgresql.conf`, set `listen_addresses = '*'` (or include the host's address). In `pg_hba.conf`, allow the Docker network, for example `host all all 172.16.0.0/12 scram-sha-256`. Restart the PostgreSQL service afterwards.
- Startup creates the `itam` database and the `itam_owner` and `itam_app` roles on that server, using `DB_OWNER_PASSWORD` and `DB_APP_PASSWORD`. If they already exist, their passwords are reset to those values.
- `DB_ENCODING` applies only to the bundled container. A new `itam` database on your server uses the server's default encoding.
- `docker compose down -v` does not touch an external server's data.

### 2. Development

```powershell
docker build --target dev -t app:dev .      # BUILD only
# in .env set: COMPOSE_PROFILES=dev
docker compose up -d                        # RUN only
```

Open http://localhost:5173 (web app, hot reload) and http://localhost:3000/api/health (API). The folders `backend/src` and `frontend/src` are mounted into the container: edits to the web app reload automatically, and `docker compose restart app-dev` applies backend changes. Rebuild the image only when `package.json` files change.

### 3. Production

```powershell
docker build --target prod -t app:prod .    # BUILD only
# in .env set: COMPOSE_PROFILES=prod  (default)
docker compose up -d                        # RUN only
```

Open http://localhost:3000 (or your `APP_PORT`). The prod image is small, runs as a non-root user, serves the API and the built web app on one port, has a health check, and shuts down cleanly on `docker stop` (in-flight requests finish, the database pool closes). Only the app port is published; the database is reachable only from the app container. Put a TLS reverse proxy in front, then set `COOKIE_SECURE=true` and `CORS_ORIGINS` to the public address.

To update: pull or edit the code, run the build command again, then `docker compose up -d` (it recreates the container with the new image; data is kept).

### Database setup and automatic initialization

You do not run any database command. Every time the app container starts, before it accepts requests, it runs an initialization that is safe to repeat (also if several containers start at once):

1. waits for the database server (up to `BOOTSTRAP_TIMEOUT_SECONDS`, default 60);
2. creates the database and the `itam_owner` / `itam_app` roles if they are missing;
3. applies any pending migrations (creating the tables on a new database), grants, and the seed data (default categories, departments, locations);
4. verifies that all required tables exist;
5. creates the default admin if it does not exist.

If any step fails, the container exits with the reason in its log and Docker restarts it; the server never starts against a half-initialized database. With the bundled database, data lives in the `itam_db-data` volume. Uploaded files are in the `itam_app-data` volume either way.

### Default admin

On first start the admin from `ADMIN_EMAIL`, `ADMIN_PASSWORD` and `ADMIN_NAME` is created with the Super Admin role. The password is hashed with argon2id before it is stored and is never logged. After that:

- If a user with `ADMIN_EMAIL` exists, nothing is created or changed, so changing the password in the app (or in `.env`) later has no effect on an existing account.
- If any Super Admin already exists, no second one is created. The default admin is not re-created if you delete or deactivate it while another Super Admin exists.
- If `ADMIN_EMAIL` or `ADMIN_PASSWORD` is empty, no admin is created and a warning is logged.

Sign in with those credentials, then change the password from "Change password" in the top bar. For safety, remove `ADMIN_PASSWORD` from `.env` after the first start; the app does not need it again.

### Useful commands

| Task | Command |
|---|---|
| Status and health | `docker compose ps` |
| Logs (follow) | `docker compose logs -f app` (dev: `app-dev`; database: `db`) |
| Restart the app | `docker compose restart app` (dev: `app-dev`) |
| Stop (keeps data) | `docker compose stop`, then `docker compose start` |
| Stop and remove containers (keeps data) | `docker compose down` |
| **Delete everything including all data** | `docker compose down -v` (cannot be undone) |
| Shell in the app container | `docker compose exec app sh` |
| Database console | `docker compose exec db psql -U postgres -d itam` |
| Backup | `docker compose exec -T db pg_dump -U postgres -d itam -Fc > itam.dump` |
| Restore into an empty database | `docker compose exec -T db pg_restore -U postgres -d itam --clean --if-exists < itam.dump` |
| Remove the images | `docker rmi app:dev app:prod` |
| Remove unused Docker data | `docker image prune` |

Uploaded files are in the `itam_app-data` volume; back it up too if you use local storage.

## User management and roles

**User Management** (sidebar) lists accounts with search, role and status filters. Create, edit, activate, deactivate, reset password and delete are offered only when you are allowed to do them to that account.

| | Super Admin | IT Admin | IT Manager, Viewer |
|---|---|---|---|
| Open User Management | yes | yes | no |
| Create users | any role | IT Manager and Viewer only | no |
| Edit, change role, activate, deactivate, reset password | any other user | IT Manager and Viewer accounts only | no |
| Delete users | yes (accounts with no recorded activity) | no | no |
| Assign the Super Admin role | yes | no | no |

Rules that apply to everyone:
- Nobody can change their own role, deactivate, delete or reset their own password here (use "Change password"). A Super Admin may still edit their own name and email.
- The last active Super Admin can never be deactivated, demoted or deleted. The API checks this, and a database trigger enforces it even for direct SQL.
- Deleting is permanent and only possible for accounts that have not recorded any activity (no assets created, assignments made and so on). For all others, deactivate the account. Deactivating ends the user's sessions at once.
- A new user, and a user whose password was reset, must change the password at next sign-in. Passwords are hashed with argon2id and are 12 to 128 characters.
- Every action is written to the audit log (who, what, which account, when). Passwords are never logged. Refused attempts are written to the server log.

Where the rules live: `backend/src/domain/userPolicy.ts` is the only place that decides who may do what. The API enforces it on every request, and sends the browser a list of allowed actions for each account (`capabilities`) and the roles the signed-in user may assign. The web app only shows or hides controls from that list; it contains no role checks of its own. The permission keys (`users.view`, `users.manage`, `users.delete`) are granted to roles in `backend/src/db/seeds`. Roles themselves are fixed and cannot be edited.

After updating an existing installation, restart it so the new migration and permissions are applied: `docker compose up -d` after rebuilding the image (the container applies them at startup), or `.\start.ps1 --init` without Docker.
## Tests and release gate

- `npm test` in `backend/` and `frontend/`
- `npm run verify` in `backend/` and `frontend/` (type-check, build, tests; the backend also runs lint)

## More documentation

[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): migrations and backups without Docker, and the release gate.