import pg from 'pg';
import { createFirstSuperAdmin } from './modules/users/createAdmin.js';
import { createLogger } from './core/logger.js';
import { APP_ROLE, buildDbUrl, OWNER_ROLE, readDbParts } from './db/dbConfig.js';
import { setupDatabase } from './db/setup.js';

/**
 * Runs before the server on every container start. Idempotent: it can run any number of times,
 * also from several containers at once (migrations and admin creation are serialized by locks).
 *
 *   1. wait for the database server
 *   2. create the database, roles, tables (migrations), grants and seed data when missing
 *   3. verify the required tables exist
 *   4. create the default Super Admin from ADMIN_EMAIL / ADMIN_PASSWORD when it does not exist
 *
 * The server only starts if this exits 0. Passwords are never logged.
 */
const REQUIRED_TABLES = [
  'roles', 'permissions', 'role_permissions', 'users', 'sessions', 'departments', 'asset_locations',
  'asset_categories', 'asset_id_counters', 'employees', 'assets', 'asset_assignments', 'asset_history',
  'audit_logs', 'application_settings', 'vendors', 'purchases', 'notifications',
];

const env = process.env;
const log = createLogger(env.LOG_LEVEL || 'info').child({ component: 'bootstrap' });

class ConfigError extends Error {}

function readConfig() {
  const missing: string[] = [];
  const parts = readDbParts(env);
  if (!parts) missing.push('DB_HOST', 'DB_PORT');
  for (const name of ['POSTGRES_PASSWORD', 'DB_OWNER_PASSWORD', 'DB_APP_PASSWORD'] as const) {
    if (!env[name]) missing.push(name);
  }
  if (missing.length || !parts) throw new ConfigError(`Missing or invalid environment variables: ${[...new Set(missing)].join(', ')}`);
  return {
    parts,
    adminUser: env.POSTGRES_USER || 'postgres',
    adminPassword: env.POSTGRES_PASSWORD!,
    ownerPassword: env.DB_OWNER_PASSWORD!,
    appPassword: env.DB_APP_PASSWORD!,
    timeoutMs: Number(env.BOOTSTRAP_TIMEOUT_SECONDS || 60) * 1000,
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function withClient<T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: 5000 });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

async function waitForServer(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (let attempt = 1; ; attempt++) {
    try {
      await withClient(url, (c) => c.query('SELECT 1'));
      return;
    } catch (err) {
      if (Date.now() > deadline) {
        throw new Error(`Database server not reachable within ${timeoutMs / 1000}s (${(err as Error).message})`);
      }
      if (attempt === 1 || attempt % 5 === 0) log.info({ attempt }, 'waiting for the database server');
      await sleep(2000);
    }
  }
}

/** Reports what exists before setup, so the log says whether anything is being created. */
async function inspect(adminUrl: string, adminDbUrl: string, database: string) {
  const exists = await withClient(adminUrl, async (c) => {
    const r = await c.query('SELECT 1 FROM pg_database WHERE datname = $1', [database]);
    return (r.rowCount ?? 0) > 0;
  });
  if (!exists) return { databaseExists: false, missingTables: REQUIRED_TABLES };
  const have = await withClient(adminDbUrl, async (c) => {
    const r = await c.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = ANY($1::text[])`,
      [REQUIRED_TABLES],
    );
    return new Set(r.rows.map((x) => x.table_name));
  });
  return { databaseExists: true, missingTables: REQUIRED_TABLES.filter((t) => !have.has(t)) };
}

async function ensureAdmin(appUrl: string): Promise<void> {
  const email = env.ADMIN_EMAIL?.trim();
  const password = env.ADMIN_PASSWORD;
  if (!email || !password) {
    log.warn('ADMIN_EMAIL / ADMIN_PASSWORD not set; no default admin will be created');
    return;
  }
  const pool = new pg.Pool({ connectionString: appUrl, max: 1 });
  try {
    const found = await pool.query('SELECT 1 FROM users WHERE lower(email) = lower($1)', [email]);
    if (found.rowCount) {
      log.info('default admin already exists; nothing to create');
      return;
    }
    // Hashes the password (argon2id) and creates it only if no Super Admin exists yet, under a lock.
    const result = await createFirstSuperAdmin(pool, { email, password, fullName: env.ADMIN_NAME });
    log.info(result.created ? 'default admin created' : 'a Super Admin already exists; default admin not created');
  } finally {
    await pool.end();
  }
}

async function main(): Promise<void> {
  const cfg = readConfig();
  const { parts } = cfg;
  const adminUrl = buildDbUrl({ ...parts, database: 'postgres' }, cfg.adminUser, cfg.adminPassword);
  const adminDbUrl = buildDbUrl(parts, cfg.adminUser, cfg.adminPassword);
  const appUrl = buildDbUrl(parts, APP_ROLE, cfg.appPassword);

  await waitForServer(adminUrl, cfg.timeoutMs);
  const before = await inspect(adminUrl, adminDbUrl, parts.database);
  log.info(
    { database: parts.database, databaseExists: before.databaseExists, missingTables: before.missingTables.length },
    before.databaseExists && before.missingTables.length === 0
      ? 'database and tables exist; checking migrations'
      : 'database or tables missing; creating them',
  );

  await setupDatabase({
    adminUrl,
    database: parts.database,
    ownerPassword: cfg.ownerPassword,
    appPassword: cfg.appPassword,
    log: (m) => log.info(String(m).trim()),
  });

  const after = await inspect(adminUrl, adminDbUrl, parts.database);
  if (after.missingTables.length) throw new Error(`Required tables are still missing: ${after.missingTables.join(', ')}`);
  log.info({ tables: REQUIRED_TABLES.length, ownerRole: OWNER_ROLE, appRole: APP_ROLE }, 'database ready');

  await ensureAdmin(appUrl);
}

main().then(
  () => process.exit(0),
  (err: unknown) => {
    // Error text only: connection strings and passwords are never included.
    log.error({ err: err instanceof Error ? err.message : String(err) }, 'database initialization failed');
    process.exit(1);
  },
);