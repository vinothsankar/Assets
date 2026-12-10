// Backup and restore round trip (Requirement 17.12).
// Dumps the embedded-postgres test database, restores it into a new database and compares
// row counts of every public table. Skips when pg_dump/pg_restore are unavailable
// (set PG_BIN_DIR to a PostgreSQL bin directory to run it).
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { createBackup, resolvePgBinary, restoreBackup } from '../scripts/backup-lib.js';

const toolsAvailable = ['pg_dump', 'pg_restore'].every((n) => {
  const p = resolvePgBinary(n as 'pg_dump' | 'pg_restore');
  return p !== n && existsSync(p);
});

if (!toolsAvailable) {
  console.warn(
    '[backupRestore.test] SKIPPED: pg_dump/pg_restore not found. Install PostgreSQL client tools or set PG_BIN_DIR.',
  );
}

const RESTORED_DB = 'itam_restore_test';

async function rowCounts(url: string): Promise<Record<string, number>> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const { rows } = await client.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`,
    );
    const counts: Record<string, number> = {};
    for (const { table_name } of rows) {
      const r = await client.query<{ n: string }>(`SELECT count(*) AS n FROM "${table_name}"`);
      counts[table_name] = Number(r.rows[0]!.n);
    }
    return counts;
  } finally {
    await client.end();
  }
}

describe.skipIf(!toolsAvailable)('backup and restore', () => {
  const adminUrl = process.env.TEST_ADMIN_DATABASE_URL!;
  const ownerUrl = process.env.TEST_OWNER_DATABASE_URL!;
  const restoredUrl = (() => {
    const u = new URL(adminUrl);
    u.pathname = `/${RESTORED_DB}`;
    return u.toString();
  })();
  let dir: string | undefined;

  afterAll(async () => {
    const u = new URL(adminUrl);
    u.pathname = '/postgres';
    const admin = new pg.Client({ connectionString: u.toString() });
    await admin.connect();
    try {
      await admin.query(`DROP DATABASE IF EXISTS ${RESTORED_DB} WITH (FORCE)`);
    } finally {
      await admin.end();
    }
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('restores a backup into a new database with matching row counts', async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'itam-backup-test-'));
    const file = await createBackup(ownerUrl, dir);
    expect(existsSync(file)).toBe(true);

    const u = new URL(adminUrl);
    u.pathname = '/postgres';
    const admin = new pg.Client({ connectionString: u.toString() });
    await admin.connect();
    try {
      await admin.query(`DROP DATABASE IF EXISTS ${RESTORED_DB} WITH (FORCE)`);
      await admin.query(`CREATE DATABASE ${RESTORED_DB}`);
    } finally {
      await admin.end();
    }
    await restoreBackup(file, restoredUrl);

    const source = await rowCounts(ownerUrl);
    const restored = await rowCounts(restoredUrl);
    expect(Object.keys(source).length).toBeGreaterThan(0);
    expect(restored).toEqual(source);
  }, 120_000);
});
