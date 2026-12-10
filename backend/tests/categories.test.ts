import fc from 'fast-check';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { withTx } from '../src/db/tx.js';
import { allocateAssetTags, formatAssetTag } from '../src/domain/tagAllocator.js';
import { createTestApp } from './helpers/appFactory.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { appPool, ownerPool, truncateAndReseed } from './helpers/db.js';

const owner = ownerPool();
const pool = appPool();
let app: Awaited<ReturnType<typeof createTestApp>>;

async function newCategory(code: string, active = true): Promise<string> {
  const { rows } = await owner.query<{ id: string }>(
    'INSERT INTO asset_categories (name, code, is_active) VALUES ($1, $1, $2) RETURNING id',
    [code, active],
  );
  return rows[0]!.id;
}
const counter = async (id: string) =>
  (await owner.query<{ last_value: number }>('SELECT last_value FROM asset_id_counters WHERE category_id = $1', [id]))
    .rows[0]!.last_value;

beforeAll(async () => {
  app = await createTestApp();
});
beforeEach(async () => {
  await truncateAndReseed(owner);
});
afterAll(async () => {
  await pool.end();
  await owner.end();
});

describe('allocateAssetTags', () => {
  it('issues zero-padded consecutive tags starting at 0001', async () => {
    const id = await newCategory('ZAP');
    expect(await withTx(pool, (tx) => allocateAssetTags(tx, id, 1))).toEqual(['ZAP-0001']);
    expect(await withTx(pool, (tx) => allocateAssetTags(tx, id, 3))).toEqual(['ZAP-0002', 'ZAP-0003', 'ZAP-0004']);
    expect(await counter(id)).toBe(4);
  });

  it('rolls the counter back when the transaction fails', async () => {
    const id = await newCategory('ZAP');
    await expect(
      withTx(pool, async (tx) => {
        await allocateAssetTags(tx, id, 5);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await counter(id)).toBe(0);
  });

  it('rejects n outside 1..500', async () => {
    const id = await newCategory('ZAP');
    for (const n of [0, -1, 501, 1.5]) {
      await expect(withTx(pool, (tx) => allocateAssetTags(tx, id, n))).rejects.toMatchObject({ status: 400 });
    }
    expect(await withTx(pool, (tx) => allocateAssetTags(tx, id, 500))).toHaveLength(500);
  });

  it('404 CATEGORY_NOT_FOUND for an unknown category', async () => {
    await expect(
      withTx(pool, (tx) => allocateAssetTags(tx, '00000000-0000-4000-8000-000000000000', 1)),
    ).rejects.toMatchObject({ status: 404, code: 'CATEGORY_NOT_FOUND' });
  });

  it('rejects an inactive category and leaves the counter unchanged', async () => {
    const id = await newCategory('ZAP', false);
    await expect(withTx(pool, (tx) => allocateAssetTags(tx, id, 1))).rejects.toMatchObject({
      code: 'CATEGORY_INACTIVE',
    });
    expect(await counter(id)).toBe(0);
  });

  it('rejects past 9999 without changing the counter, and allows exactly 9999', async () => {
    const id = await newCategory('ZAP');
    await owner.query('UPDATE asset_id_counters SET last_value = 9998 WHERE category_id = $1', [id]);
    await expect(withTx(pool, (tx) => allocateAssetTags(tx, id, 2))).rejects.toMatchObject({
      status: 409,
      code: 'TAG_LIMIT_REACHED',
    });
    expect(await counter(id)).toBe(9998);
    expect(await withTx(pool, (tx) => allocateAssetTags(tx, id, 1))).toEqual(['ZAP-9999']);
    await expect(withTx(pool, (tx) => allocateAssetTags(tx, id, 1))).rejects.toMatchObject({
      code: 'TAG_LIMIT_REACHED',
    });
  });

  it('concurrent allocations never share a tag', async () => {
    const id = await newCategory('ZAP');
    const results = await Promise.all(
      Array.from({ length: 8 }, () => withTx(pool, (tx) => allocateAssetTags(tx, id, 5))),
    );
    const all = results.flat();
    expect(new Set(all).size).toBe(40);
    expect(await counter(id)).toBe(40);
  });

  it('property: formatAssetTag pads to four digits', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 9999 }), (n) => {
        expect(formatAssetTag('ABC', n)).toMatch(/^ABC-\d{4}$/);
        expect(Number(formatAssetTag('ABC', n).slice(4))).toBe(n);
      }),
    );
  });
});

describe('/api/categories', () => {
  const admin = () => createUser(owner, { roleKey: 'super_admin' }).then((u) => authenticatedClient(app, u));

  it('lists seeded categories for viewers and forbids writes without categories.manage', async () => {
    const viewer = await createUser(owner, { roleKey: 'viewer' }).then((u) => authenticatedClient(app, u));
    const list = await viewer.get('/api/categories');
    expect(list.status).toBe(200);
    expect(list.body.data.map((c: { code: string }) => c.code)).toContain('LAP');
    const post = await viewer.post('/api/categories').send({ name: 'Tablet', code: 'TAB' });
    expect(post.status).toBe(403);
    expect(post.body.error.details.required).toBe('categories.manage');
  });

  it('creates, audits, validates and enforces case-insensitive uniqueness', async () => {
    const a = await admin();
    const ok = await a.post('/api/categories').send({ name: 'Tablet', code: 'TAB' });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ name: 'Tablet', code: 'TAB', isActive: true, tagsIssued: 0 });
    const audit = await owner.query("SELECT 1 FROM audit_logs WHERE action = 'category.create' AND record_id = $1", [
      ok.body.id,
    ]);
    expect(audit.rowCount).toBe(1);

    const badCases: Array<[Record<string, unknown>, string]> = [
      [{ name: '', code: 'AAA' }, 'name'],
      [{ name: 'x'.repeat(51), code: 'AAA' }, 'name'],
      [{ name: 'Fine', code: 'A' }, 'code'],
      [{ name: 'Fine', code: 'ABCDEF' }, 'code'],
      [{ name: 'Fine', code: 'abc' }, 'code'],
      [{ name: 'Fine', code: 'AB1' }, 'code'],
      [{ name: 'TABLET', code: 'ZZZ' }, 'name'],
      [{ name: 'Fine', code: 'TAB' }, 'code'],
    ];
    for (const [body, field] of badCases) {
      const r = await a.post('/api/categories').send(body);
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(r.body.error.code).toBe('VALIDATION_ERROR');
      expect(r.body.error.details.fields).toHaveProperty(field);
    }
  });

  it('deactivates via PATCH, locks the code once tags are issued, and has no DELETE', async () => {
    const a = await admin();
    const created = await a.post('/api/categories').send({ name: 'Tablet', code: 'TAB' });
    const id = created.body.id as string;

    const rename = await a.patch(`/api/categories/${id}`).send({ code: 'TBL' });
    expect(rename.status).toBe(200);
    expect(rename.body.code).toBe('TBL');

    await withTx(pool, (tx) => allocateAssetTags(tx, id, 1));
    const locked = await a.patch(`/api/categories/${id}`).send({ code: 'TAB' });
    expect(locked.status).toBe(400);
    expect(locked.body.error.details.fields).toHaveProperty('code');
    expect((await a.get(`/api/categories/${id}`)).body).toMatchObject({ code: 'TBL', codeLocked: true });

    const off = await a.patch(`/api/categories/${id}`).send({ isActive: false, name: 'Tablets' });
    expect(off.status).toBe(200);
    expect(off.body).toMatchObject({ isActive: false, name: 'Tablets' });
    const audit = await owner.query("SELECT 1 FROM audit_logs WHERE action = 'category.deactivate' AND record_id = $1", [id]);
    expect(audit.rowCount).toBe(1);

    expect((await a.delete(`/api/categories/${id}`)).status).toBe(404);
    expect((await a.get('/api/categories/00000000-0000-4000-8000-000000000000')).body.error.code).toBe(
      'CATEGORY_NOT_FOUND',
    );
  });
});
