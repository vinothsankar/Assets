import pg from 'pg';
import { APPEND_ONLY_TABLES, DEFAULT_SEEDS_DIR, MIGRATIONS_TABLE, applySeeds } from '../../src/db/setup.js';

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set; is tests/globalSetup.ts configured?`);
  return v;
}

/** Pool for the restricted itam_app role (what the application uses). */
export function appPool(): pg.Pool {
  return new pg.Pool({ connectionString: required('TEST_DATABASE_URL'), max: 4 });
}

/** Pool for the owner role (fixtures, truncation). */
export function ownerPool(): pg.Pool {
  return new pg.Pool({ connectionString: required('TEST_OWNER_DATABASE_URL'), max: 2 });
}

/**
 * Empties every table except the append-only audit tables and the migrations table,
 * then re-applies seeds. Audit tables are never truncated (they reject TRUNCATE).
 */
export async function truncateAndReseed(pool: pg.Pool = ownerPool()): Promise<void> {
  const excluded = [...APPEND_ONLY_TABLES, MIGRATIONS_TABLE];
  const { rows } = await pool.query<{ tablename: string }>(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> ALL($1::text[])`,
    [excluded],
  );
  const client = await pool.connect();
  try {
    if (rows.length > 0) {
      const list = rows.map((r) => `"${r.tablename.replace(/"/g, '""')}"`).join(', ');
      await client.query(`TRUNCATE ${list} RESTART IDENTITY`);
    }
    await applySeeds(client as unknown as pg.Client, DEFAULT_SEEDS_DIR);
  } finally {
    client.release();
  }
}
