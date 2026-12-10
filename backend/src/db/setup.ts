import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { runner } from 'node-pg-migrate';
import pg from 'pg';

import { APP_ROLE, DEFAULT_DB_NAME, OWNER_ROLE } from './dbConfig.js';
export { APP_ROLE, DEFAULT_DB_NAME, OWNER_ROLE };
export const MIGRATIONS_TABLE = 'pgmigrations';
/** Tables the application role may only read and insert into (Requirement 13.3). */
export const APPEND_ONLY_TABLES = ['audit_logs', 'asset_history'] as const;
/** Tables whose rows the application role may update but never delete (Requirement 6.5). */
export const NO_DELETE_TABLES = ['asset_assignments', 'asset_returns'] as const;

const BACKEND_ROOT = path.resolve(import.meta.dirname, '..', '..');
export const DEFAULT_MIGRATIONS_DIR = path.join(BACKEND_ROOT, 'migrations');
export const DEFAULT_SEEDS_DIR = path.join(BACKEND_ROOT, 'src', 'db', 'seeds');

export interface SetupOptions {
  /** Superuser connection URL (any database; it is re-targeted as needed). */
  adminUrl: string;
  database?: string;
  ownerPassword: string;
  appPassword: string;
  migrationsDir?: string;
  seedsDir?: string;
  log?: (msg: string) => void;
}

export interface SetupResult {
  ownerUrl: string;
  appUrl: string;
  adminDbUrl: string;
}

function urlFor(base: string, user: string | null, password: string | null, database: string): string {
  const u = new URL(base);
  if (user !== null) u.username = user;
  if (password !== null) u.password = password;
  u.pathname = `/${database}`;
  return u.toString();
}

async function withClient<T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

async function ensureRole(c: pg.Client, role: string, password: string, extra: string): Promise<void> {
  const exists = await c.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
  const verb = exists.rowCount ? 'ALTER' : 'CREATE';
  await c.query(`${verb} ROLE ${quoteIdent(role)} LOGIN ${extra} PASSWORD ${c.escapeLiteral(password)}`);
}

/** Applies least-privilege grants for itam_app. Idempotent; run after every migration. */
export async function applyGrants(c: pg.Client): Promise<void> {
  const app = quoteIdent(APP_ROLE);
  await c.query(`GRANT USAGE ON SCHEMA public TO ${app}`);
  await c.query(`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${app}`);
  await c.query(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM ${app}`);
  await c.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${app}`);
  await c.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${app}`);
  await c.query(`REVOKE ALL ON TABLE ${quoteIdent(MIGRATIONS_TABLE)} FROM ${app}`);
  for (const table of APPEND_ONLY_TABLES) {
    const exists = await c.query('SELECT to_regclass($1) AS t', [`public.${table}`]);
    if (exists.rows[0]?.t) {
      await c.query(`REVOKE UPDATE, DELETE, TRUNCATE ON TABLE ${quoteIdent(table)} FROM ${app}`);
    }
  }
  for (const table of NO_DELETE_TABLES) {
    const exists = await c.query('SELECT to_regclass($1) AS t', [`public.${table}`]);
    if (exists.rows[0]?.t) {
      await c.query(`REVOKE DELETE, TRUNCATE ON TABLE ${quoteIdent(table)} FROM ${app}`);
    }
  }
}

/** Runs every `*.sql` file in seedsDir (sorted) as the owner. Seeds must be idempotent. */
export async function applySeeds(c: pg.Client, seedsDir: string): Promise<string[]> {
  let files: string[];
  try {
    files = (await readdir(seedsDir)).filter((f) => f.endsWith('.sql')).sort();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  for (const f of files) {
    const sql = await readFile(path.join(seedsDir, f), 'utf8');
    await c.query('BEGIN');
    try {
      await c.query(sql);
      await c.query('COMMIT');
    } catch (err) {
      await c.query('ROLLBACK');
      throw err;
    }
  }
  return files;
}

/**
 * Creates the owner and restricted app roles and the database, runs migrations as the
 * owner, applies grants and seeds. Safe to run repeatedly.
 */
export async function setupDatabase(opts: SetupOptions): Promise<SetupResult> {
  const database = opts.database ?? DEFAULT_DB_NAME;
  const log = opts.log ?? (() => {});
  const migrationsDir = opts.migrationsDir ?? DEFAULT_MIGRATIONS_DIR;
  const seedsDir = opts.seedsDir ?? DEFAULT_SEEDS_DIR;
  const maintenanceUrl = urlFor(opts.adminUrl, null, null, 'postgres');
  const adminDbUrl = urlFor(opts.adminUrl, null, null, database);
  const ownerUrl = urlFor(opts.adminUrl, OWNER_ROLE, opts.ownerPassword, database);
  const appUrl = urlFor(opts.adminUrl, APP_ROLE, opts.appPassword, database);

  await withClient(maintenanceUrl, async (c) => {
    await ensureRole(c, OWNER_ROLE, opts.ownerPassword, 'NOSUPERUSER NOCREATEDB NOCREATEROLE');
    await ensureRole(c, APP_ROLE, opts.appPassword, 'NOSUPERUSER NOCREATEDB NOCREATEROLE');
    const db = await c.query('SELECT 1 FROM pg_database WHERE datname = $1', [database]);
    if (!db.rowCount) {
      await c.query(`CREATE DATABASE ${quoteIdent(database)} OWNER ${quoteIdent(OWNER_ROLE)}`);
      log(`created database ${database}`);
    }
    // The database may pre-exist (dev-db.mjs creates it as the superuser).
    await c.query(`ALTER DATABASE ${quoteIdent(database)} OWNER TO ${quoteIdent(OWNER_ROLE)}`);
    await c.query(`REVOKE ALL ON DATABASE ${quoteIdent(database)} FROM PUBLIC`);
    await c.query(`GRANT CONNECT ON DATABASE ${quoteIdent(database)} TO ${quoteIdent(APP_ROLE)}`);
  });

  await withClient(adminDbUrl, async (c) => {
    await c.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
    await c.query(`ALTER SCHEMA public OWNER TO ${quoteIdent(OWNER_ROLE)}`);
  });

  const applied = await runner({
    databaseUrl: ownerUrl,
    dir: migrationsDir,
    migrationsTable: MIGRATIONS_TABLE,
    direction: 'up',
    singleTransaction: true,
    log: () => {},
    logger: { debug() {}, info: log, warn: log, error: log },
  });
  log(`migrations applied: ${applied.length}`);

  await withClient(ownerUrl, async (c) => {
    await applyGrants(c);
    const seeds = await applySeeds(c, seedsDir);
    log(`seeds applied: ${seeds.length}`);
  });

  return { ownerUrl, appUrl, adminDbUrl };
}
