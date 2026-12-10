import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers/appFactory.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { ownerPool } from './helpers/db.js';

/**
 * Feature: it-asset-management-system, Property 11: Atomic audit
 * **Validates: Requirements 13.1, 13.4, 13.5**
 *
 * Successful mutations write the expected audit rows. An audit-write failure is injected with a
 * trigger on audit_logs that rejects rows whose user_agent is the marker below; the mutation and
 * every audit/history row of the request must then roll back together.
 * No truncation: each run creates its own records and inspects only those.
 */
const owner = ownerPool();
let app: Awaited<ReturnType<typeof createTestApp>>;
let admin: Awaited<ReturnType<typeof authenticatedClient>>;

const FAIL_UA = 'atomic-audit-inject-failure';
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const randomCode = (): string => Array.from({ length: 5 }, () => LETTERS[Math.floor(Math.random() * 26)]).join('');

beforeAll(async () => {
  app = await createTestApp();
  admin = await authenticatedClient(app, await createUser(owner, { roleKey: 'it_admin' }));
  await owner.query(`
    CREATE OR REPLACE FUNCTION pt_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.user_agent = '${FAIL_UA}' THEN RAISE EXCEPTION 'injected audit write failure'; END IF;
      RETURN NEW;
    END $$`);
  await owner.query('DROP TRIGGER IF EXISTS pt_fail_audit_trg ON audit_logs');
  await owner.query(
    'CREATE TRIGGER pt_fail_audit_trg BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION pt_fail_audit()',
  );
}, 60_000);
afterAll(async () => {
  await owner.query('DROP TRIGGER IF EXISTS pt_fail_audit_trg ON audit_logs');
  await owner.query('DROP FUNCTION IF EXISTS pt_fail_audit()');
  await owner.end();
});

async function newCategory(): Promise<string> {
  for (let i = 0; i < 5; i++) {
    const code = randomCode();
    const r = await owner.query<{ id: string }>(
      `INSERT INTO asset_categories (name, code) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id`,
      [`PT-${code}`, code],
    );
    if (r.rows[0]) return r.rows[0].id;
  }
  throw new Error('could not create a unique category');
}
async function newAsset(categoryId: string): Promise<string> {
  return (
    await owner.query<{ id: string }>(
      `INSERT INTO assets (asset_tag, category_id, name, condition) VALUES ($1, $2, 'PT asset', 'good') RETURNING id`,
      [`T-${randomUUID()}`, categoryId],
    )
  ).rows[0]!.id;
}
const count = async (sql: string, params: unknown[]): Promise<number> =>
  Number((await owner.query<{ n: string }>(sql, params)).rows[0]!.n);
const auditFor = (recordId: string, action?: string) =>
  count(`SELECT count(*) AS n FROM audit_logs WHERE record_id = $1 AND ($2::text IS NULL OR action = $2)`, [
    recordId,
    action ?? null,
  ]);
const historyFor = (assetId: string) =>
  count(`SELECT count(*) AS n FROM asset_history WHERE asset_id = $1 AND event_type = 'status_changed'`, [assetId]);

const targetArb = fc.constantFrom('lost' as const, 'retired' as const);
const reasonArb = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9 ,.-]{0,30}[A-Za-z0-9]$/);

describe('Property 11: Atomic audit', () => {
  it('category create and update each write exactly one audit row', async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), async (deactivate) => {
        const code = randomCode();
        const created = await admin.post('/api/categories').send({ name: `PT-${randomUUID()}`.slice(0, 50), code });
        expect(created.status).toBe(201);
        const id = created.body.id as string;
        expect(await auditFor(id, 'category.create')).toBe(1);

        const upd = await admin.patch(`/api/categories/${id}`).send({ isActive: !deactivate ? true : false, description: 'x' });
        expect(upd.status).toBe(200);
        expect(await auditFor(id, 'category.update') + (await auditFor(id, 'category.deactivate'))).toBe(1);
        expect(await auditFor(id)).toBe(2);
      }),
      { numRuns: 8 },
    );
  }, 120_000);

  it('a failed audit write rolls back category create and update', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constant(null), async () => {
        const name = `PT-${randomUUID()}`.slice(0, 50);
        const failed = await admin.post('/api/categories').set('User-Agent', FAIL_UA).send({ name, code: randomCode() });
        expect(failed.status).toBeGreaterThanOrEqual(500);
        expect(await count('SELECT count(*) AS n FROM asset_categories WHERE name = $1', [name])).toBe(0);
        expect(await count(`SELECT count(*) AS n FROM audit_logs WHERE new_value->>'name' = $1`, [name])).toBe(0);

        const ok = await admin.post('/api/categories').send({ name, code: randomCode() });
        expect(ok.status).toBe(201);
        const id = ok.body.id as string;
        const failedUpd = await admin
          .patch(`/api/categories/${id}`)
          .set('User-Agent', FAIL_UA)
          .send({ description: 'changed', isActive: false });
        expect(failedUpd.status).toBeGreaterThanOrEqual(500);
        const row = (await owner.query('SELECT description, is_active FROM asset_categories WHERE id = $1', [id])).rows[0];
        expect(row).toEqual({ description: null, is_active: true });
        expect(await auditFor(id)).toBe(1);
      }),
      { numRuns: 5 },
    );
  }, 120_000);

  it('bulk status update writes one audit row and history event per asset', async () => {
    const cat = await newCategory();
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 4 }), targetArb, reasonArb, async (n, target, reason) => {
        const ids: string[] = [];
        for (let i = 0; i < n; i++) ids.push(await newAsset(cat));
        const res = await admin.post('/api/assets/bulk-update').send({ assetIds: ids, status: target, reason });
        expect(res.status).toBe(200);
        for (const id of ids) {
          expect(await auditFor(id, 'asset.bulk_update')).toBe(1);
          expect(await historyFor(id)).toBe(1);
          const a = await owner.query('SELECT status FROM assets WHERE id = $1', [id]);
          expect(a.rows[0].status).toBe(target);
        }
      }),
      { numRuns: 8 },
    );
  }, 180_000);

  it('a failed audit write leaves no asset change, history or audit rows (single and bulk)', async () => {
    const cat = await newCategory();
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 4 }), targetArb, reasonArb, fc.boolean(), async (n, target, reason, bulk) => {
        const ids: string[] = [];
        for (let i = 0; i < n; i++) ids.push(await newAsset(cat));
        const before = (await owner.query('SELECT id, status, status_reason, version FROM assets WHERE id = ANY($1::uuid[]) ORDER BY id', [ids])).rows;
        const res = bulk
          ? await admin.post('/api/assets/bulk-update').set('User-Agent', FAIL_UA).send({ assetIds: ids, status: target, reason })
          : await admin.post(`/api/assets/${ids[0]}/status`).set('User-Agent', FAIL_UA).send({ status: target, reason });
        expect(res.status).toBeGreaterThanOrEqual(500);
        const after = (await owner.query('SELECT id, status, status_reason, version FROM assets WHERE id = ANY($1::uuid[]) ORDER BY id', [ids])).rows;
        expect(after).toEqual(before);
        for (const id of ids) {
          expect(await auditFor(id, 'asset.bulk_update')).toBe(0);
          expect(await auditFor(id, 'asset.status_change')).toBe(0);
          expect(await historyFor(id)).toBe(0);
        }
      }),
      { numRuns: 8 },
    );
  }, 180_000);
});
