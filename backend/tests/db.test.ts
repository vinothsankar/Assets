import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { appPool, ownerPool, truncateAndReseed } from './helpers/db.js';
import { createTestClient } from './helpers/appFactory.js';

const app = appPool();
const owner = ownerPool();
afterAll(async () => {
  await app.end();
  await owner.end();
});

describe('test database harness', () => {
  it('provides a migrated database with a restricted app role', async () => {
    const who = await app.query('SELECT current_user AS u');
    expect(who.rows[0].u).toBe('itam_app');
    const mig = await owner.query(`SELECT to_regclass('public.pgmigrations') AS t`);
    expect(mig.rows[0].t).toBe('pgmigrations');
  });

  it('denies DDL and migration-table access to itam_app', async () => {
    await expect(app.query('CREATE TABLE should_fail (id int)')).rejects.toThrow(/permission denied/);
    await expect(app.query('SELECT * FROM pgmigrations')).rejects.toThrow(/permission denied/);
  });

  it('itam_app is not a superuser and cannot create roles', async () => {
    const r = await app.query<{ rolsuper: boolean; rolcreaterole: boolean }>(
      `SELECT rolsuper, rolcreaterole FROM pg_roles WHERE rolname = current_user`,
    );
    expect(r.rows[0]).toEqual({ rolsuper: false, rolcreaterole: false });
  });

  it('truncateAndReseed empties non-audit tables and is repeatable', async () => {
    await owner.query('CREATE TABLE IF NOT EXISTS harness_tmp (id serial PRIMARY KEY, v text)');
    try {
      await owner.query(`INSERT INTO harness_tmp (v) VALUES ('a')`);
      await truncateAndReseed(owner);
      await truncateAndReseed(owner);
      const n = await owner.query('SELECT count(*)::int AS n FROM harness_tmp');
      expect(n.rows[0].n).toBe(0);
    } finally {
      await owner.query('DROP TABLE harness_tmp');
    }
  });

  it('wrong password is rejected for the app role', async () => {
    const url = new URL(process.env.TEST_DATABASE_URL!);
    url.password = 'nope';
    const c = new pg.Client({ connectionString: url.toString() });
    await expect(c.connect()).rejects.toThrow();
  });

  it('app factory builds a working app', async () => {
    const { http } = await createTestClient();
    const res = await http.get('/api/health');
    expect(res.status).toBe(200);
  });
});
