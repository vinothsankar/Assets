#!/usr/bin/env node
// Starts the ITAM stack: checks the database connection and tables, then runs API + web app.
// Usage: node start.mjs [--init] [--no-web]
//   --init    run db:setup (roles, migrations, grants, seeds) if tables are missing
//   --no-web  start only the API
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const root = import.meta.dirname;
const backend = path.join(root, 'backend');
const frontend = path.join(root, 'frontend');
const args = new Set(process.argv.slice(2));
const log = (m) => console.log(`[start] ${m}`);
const fail = (m) => {
  console.error(`[start] ERROR: ${m}`);
  process.exit(1);
};

// --- Preconditions ---------------------------------------------------------------------
if (Number(process.versions.node.split('.')[0]) < 20) fail(`Node.js 20+ required (found ${process.version}).`);
for (const dir of [backend, frontend]) {
  if (!existsSync(path.join(dir, 'node_modules'))) fail(`Dependencies missing in ${path.basename(dir)}. Run setup.ps1 (or setup.sh) first.`);
}

// --- Environment (backend/.env, real env vars win) --------------------------------------
const env = { ...process.env };
const envFile = path.join(backend, '.env');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !m[1].startsWith('#') && env[m[1]] === undefined) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
} else {
  log('backend/.env not found, using development defaults.');
}
if (!env.DATABASE_URL && env.DB_HOST && env.DB_APP_PASSWORD) {
  const c = encodeURIComponent;
  env.DATABASE_URL = `postgres://itam_app:${c(env.DB_APP_PASSWORD)}@${env.DB_HOST}:${env.DB_PORT || 5432}/${c(env.DB_NAME || 'itam')}`;
}
env.DATABASE_URL ??= 'postgres://itam_app:itam_app_dev@localhost:54320/itam';
env.PORT ??= '3000';
env.CORS_ORIGINS ??= 'http://localhost:5173';
env.NODE_ENV ??= 'development';
env.COOKIE_SECURE ??= 'false';

const { Client } = createRequire(path.join(backend, 'package.json'))('pg');
const dbUrl = new URL(env.DATABASE_URL);
const masked = `${dbUrl.protocol}//${dbUrl.username}:****@${dbUrl.host}${dbUrl.pathname}`;

// --- Child process management -----------------------------------------------------------
const children = [];
function killAll() {
  for (const c of children) {
    if (c.pid === undefined || c.exitCode !== null) continue;
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(c.pid), '/T', '/F']);
    else c.kill('SIGTERM');
  }
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK']) {
  process.on(sig, () => {
    killAll();
    process.exit(0);
  });
}
process.on('exit', killAll);

function spawnTracked(label, cmd, cmdArgs, cwd, extraEnv = {}) {
  const child = spawn(cmd, cmdArgs, { cwd, env: { ...env, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  const out = (d) => String(d).split(/\r?\n/).filter(Boolean).forEach((l) => console.log(`[${label}] ${l}`));
  child.stdout.on('data', out);
  child.stderr.on('data', out);
  return child;
}

// --- Database check ---------------------------------------------------------------------
async function tryQuery(sql, params = []) {
  const client = new Client({ connectionString: env.DATABASE_URL, connectionTimeoutMillis: 3000 });
  try {
    await client.connect();
    return (await client.query(sql, params)).rows;
  } finally {
    await client.end().catch(() => {});
  }
}

async function canConnect() {
  try {
    await tryQuery('SELECT 1');
    return true;
  } catch {
    return false;
  }
}

const isLocalDevDb = ['localhost', '127.0.0.1'].includes(dbUrl.hostname) && (dbUrl.port || '5432') === '54320';

log(`Checking database connection ${masked}`);
if (!(await canConnect())) {
  if (!isLocalDevDb) {
    // Remote database (for example a Postgres container). On the first run the application login
    // does not exist yet, so with --init accept a reachable admin connection and let db:setup create it.
    let ready = false;
    if (args.has('--init') && env.ADMIN_DATABASE_URL) {
      log('Application login not available yet; waiting for the database server (ADMIN_DATABASE_URL)...');
      for (let i = 0; i < 30 && !ready; i++) {
        const admin = new Client({ connectionString: env.ADMIN_DATABASE_URL, connectionTimeoutMillis: 2000 });
        try {
          await admin.connect();
          await admin.end();
          ready = true;
        } catch {
          await new Promise((r) => setTimeout(r, 1000));
        }
      }
    }
    if (!ready) {
      fail(`Cannot connect to the database at ${masked}. Check DATABASE_URL and that the server is running (on a new database use --init with ADMIN_DATABASE_URL).`);
    }
  }
  if (isLocalDevDb) {
  log('Dev database is not running, starting the embedded PostgreSQL...');
  spawnTracked('db', process.execPath, ['scripts/dev-db.mjs'], backend);
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    up = await canConnect();
    // The embedded server accepts postgres-user logins first; the app role exists only after db:setup.
    if (!up) {
      const admin = new Client({ connectionString: 'postgres://postgres:postgres@localhost:54320/postgres', connectionTimeoutMillis: 2000 });
      try {
        await admin.connect();
        await admin.end();
        up = 'admin-only';
      } catch {
        /* still starting */
      }
    }
  }
  if (!up) fail('The embedded database did not become ready within 60 seconds.');
  if (up === 'admin-only') log('Database server is up, but the application login does not work yet (db:setup not run).');
  }
}

const REQUIRED = [
  'roles', 'permissions', 'role_permissions', 'users', 'sessions', 'departments', 'asset_locations',
  'asset_categories', 'asset_id_counters', 'employees', 'assets', 'asset_assignments', 'asset_history',
  'audit_logs', 'application_settings', 'vendors', 'purchases', 'notifications',
];

async function missingTables() {
  try {
    const rows = await tryQuery(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = ANY($1::text[])`,
      [REQUIRED],
    );
    const have = new Set(rows.map((r) => r.table_name));
    return REQUIRED.filter((t) => !have.has(t));
  } catch (e) {
    return { error: e.message };
  }
}

async function initDatabase() {
  log('Running db:setup (roles, migrations, grants, seeds)...');
  const r = spawnSync(process.execPath, [path.join(backend, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'scripts/db-setup.ts'], {
    cwd: backend,
    env,
    stdio: 'inherit',
  });
  if (r.status !== 0) fail('db:setup failed.');
}

let missing = await missingTables();
// --init also runs when tables exist: db:setup is idempotent and applies new migrations and seed changes.
if (args.has('--init') && Array.isArray(missing) && missing.length === 0) await initDatabase();
if (!Array.isArray(missing) || missing.length > 0) {
  const reason = Array.isArray(missing) ? `missing tables: ${missing.join(', ')}` : `cannot query the database (${missing.error})`;
  if (!args.has('--init')) {
    fail(`Database is not initialised (${reason}).\n         Run again with --init to create it:  node start.mjs --init`);
  }
  await initDatabase();
  missing = await missingTables();
  if (!Array.isArray(missing) || missing.length > 0) {
    fail(`Tables are still missing after db:setup: ${Array.isArray(missing) ? missing.join(', ') : missing.error}`);
  }
}
log(`Database OK: connected, all ${REQUIRED.length} required tables exist.`);

try {
  const [{ n }] = await tryQuery(
    `SELECT count(*)::int AS n FROM users u JOIN roles r ON r.id = u.role_id WHERE r.key = 'super_admin' AND u.is_active`,
  );
  if (n === 0) log('WARNING: no active Super Admin yet. Create one:  cd backend && npm run create-admin -- --email <email> --password <12+ chars>');
} catch {
  /* non-fatal */
}

// --- Start API and web app --------------------------------------------------------------
const tsx = path.join(backend, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const api = spawnTracked('api', process.execPath, [tsx, 'src/server.ts'], backend);
const procs = [['api', api]];
if (!args.has('--no-web')) {
  const vite = path.join(frontend, 'node_modules', 'vite', 'bin', 'vite.js');
  procs.push(['web', spawnTracked('web', process.execPath, [vite, '--port', '5173', '--strictPort', ...(env.VITE_HOST ? ['--host', env.VITE_HOST] : [])], frontend)]);
}
for (const [name, child] of procs) {
  child.on('exit', (code) => {
    console.error(`[start] ${name} exited (${code}). Stopping everything.`);
    killAll();
    process.exit(code || 1);
  });
}
log(`API:  http://localhost:${env.PORT}/api/health`);
if (!args.has('--no-web')) log('Web:  http://localhost:5173   (Ctrl+C stops everything)');
