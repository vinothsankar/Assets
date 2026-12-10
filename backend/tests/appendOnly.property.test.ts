import fc from 'fast-check';
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { appPool, ownerPool } from './helpers/db.js';

/**
 * Feature: it-asset-management-system, Property 10: Append-only audit
 * **Validates: Requirements 13.3, 11.7**
 */
const app = appPool();
const owner = ownerPool();
afterAll(async () => {
  await app.end();
  await owner.end();
});

const text = fc.string({ minLength: 1, maxLength: 40 });
const EVENTS = ['created', 'updated', 'assigned', 'returned', 'status_changed', 'imported'];

type Row = Record<string, unknown>;

async function snapshot(table: string, ids: string[]): Promise<Row[]> {
  const r = await owner.query(`SELECT * FROM ${table} WHERE id = ANY($1::bigint[]) ORDER BY id`, [ids]);
  return r.rows;
}

async function expectRejected(sql: string, params: unknown[] = []): Promise<void> {
  await expect(app.query(sql, params)).rejects.toThrow();
}

describe('Property 10: Append-only audit', () => {
  it('rejects UPDATE, DELETE and TRUNCATE on audit_logs for itam_app and leaves rows unchanged', async () => {
    await fc.assert(
      fc.asyncProperty(text, text, text, async (action, recordType, remarks) => {
        const ins = await app.query<{ id: string }>(
          `INSERT INTO audit_logs (action, record_type, record_id, remarks, new_value)
           VALUES ($1, $2, $3, $4, $5::jsonb) RETURNING id`,
          [action, recordType, randomUUID(), remarks, JSON.stringify({ a: action })],
        );
        const ids = [ins.rows[0]!.id];
        const before = await snapshot('audit_logs', ids);
        const total = (await owner.query('SELECT count(*)::int AS n FROM audit_logs')).rows[0].n;

        await expectRejected('UPDATE audit_logs SET action = $1, remarks = $2 WHERE id = $3', [
          'tampered',
          remarks + 'x',
          ids[0],
        ]);
        await expectRejected('DELETE FROM audit_logs WHERE id = $1', [ids[0]]);
        await expectRejected('TRUNCATE audit_logs');

        expect(await snapshot('audit_logs', ids)).toEqual(before);
        expect((await owner.query('SELECT count(*)::int AS n FROM audit_logs')).rows[0].n).toBe(total);
      }),
      { numRuns: 25 },
    );
  });

  it('rejects UPDATE, DELETE and TRUNCATE on asset_history for itam_app and leaves rows unchanged', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...EVENTS), text, async (eventType, summary) => {
        const ins = await app.query<{ id: string }>(
          `INSERT INTO asset_history (asset_id, event_type, summary, details)
           VALUES ($1, $2, $3, $4::jsonb) RETURNING id`,
          [randomUUID(), eventType, summary, JSON.stringify({ s: summary })],
        );
        const ids = [ins.rows[0]!.id];
        const before = await snapshot('asset_history', ids);
        const total = (await owner.query('SELECT count(*)::int AS n FROM asset_history')).rows[0].n;

        await expectRejected('UPDATE asset_history SET summary = $1 WHERE id = $2', [summary + 'x', ids[0]]);
        await expectRejected('DELETE FROM asset_history WHERE id = $1', [ids[0]]);
        await expectRejected('TRUNCATE asset_history');

        expect(await snapshot('asset_history', ids)).toEqual(before);
        expect((await owner.query('SELECT count(*)::int AS n FROM asset_history')).rows[0].n).toBe(total);
      }),
      { numRuns: 25 },
    );
  });
});
