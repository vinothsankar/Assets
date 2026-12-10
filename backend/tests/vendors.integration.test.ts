import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers/appFactory.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { ownerPool, truncateAndReseed } from './helpers/db.js';

// Task 9.3 (Requirements 8.1, 8.2, 8.3, 8.9, 8.10, 8.11, 8.12).
const owner = ownerPool();
let app: Awaited<ReturnType<typeof createTestApp>>;
let admin: Awaited<ReturnType<typeof authenticatedClient>>;
let viewer: Awaited<ReturnType<typeof authenticatedClient>>;

const GST = '27ABCDE1234F1Z5';

beforeAll(async () => {
  app = await createTestApp();
});
beforeEach(async () => {
  await truncateAndReseed(owner);
  admin = await authenticatedClient(app, await createUser(owner, { roleKey: 'it_admin' }));
  viewer = await authenticatedClient(app, await createUser(owner, { roleKey: 'it_manager' }));
});
afterAll(async () => {
  await owner.end();
});

const fields = (res: { body: { error: { details: { fields: Record<string, string> } } } }) =>
  res.body.error.details.fields;

async function seedPurchase(vendorId: string, date: string, prices: number[], tagPrefix: string) {
  const cat = (await owner.query<{ id: string }>(`SELECT id FROM asset_categories LIMIT 1`)).rows[0]!.id;
  const p = (
    await owner.query<{ id: string }>(
      `INSERT INTO purchases (vendor_id, purchase_date, currency, total_amount) VALUES ($1, $2, 'INR', 0) RETURNING id`,
      [vendorId, date],
    )
  ).rows[0]!.id;
  let line = 1;
  for (const price of prices) {
    const a = (
      await owner.query<{ id: string }>(
        `INSERT INTO assets (asset_tag, category_id, name, condition) VALUES ($1, $2, 'Item', 'new') RETURNING id`,
        [`${tagPrefix}-${line}`, cat],
      )
    ).rows[0]!.id;
    await owner.query(
      `INSERT INTO purchase_items (purchase_id, asset_id, unit_price, line_no) VALUES ($1, $2, $3, $4)`,
      [p, a, price, line++],
    );
  }
  return p;
}

describe('vendor CRUD', () => {
  it('creates, reads, lists and audits a vendor', async () => {
    const res = await admin.post('/api/vendors').send({ name: '  Acme Corp ', email: 'a@acme.test', gstNumber: GST.toLowerCase() });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ name: 'Acme Corp', gstNumber: GST, version: 1, isActive: true });
    expect((await admin.get(`/api/vendors/${res.body.id}`)).body.name).toBe('Acme Corp');
    const list = await admin.get('/api/vendors?q=acm');
    expect(list.body).toMatchObject({ page: 1, pageSize: 25, total: 1 });
    const audit = await owner.query(`SELECT 1 FROM audit_logs WHERE action = 'vendor.create' AND record_id = $1`, [res.body.id]);
    expect(audit.rowCount).toBe(1);
  });

  it('returns 422 with per-field errors', async () => {
    const res = await admin.post('/api/vendors').send({ name: '', email: 'nope', gstNumber: 'SHORT', website: 'ftp://x' });
    expect(res.status).toBe(422);
    expect(Object.keys(fields(res)).sort()).toEqual(['email', 'gstNumber', 'name', 'website']);
    const long = await admin.post('/api/vendors').send({ name: 'x'.repeat(151) });
    expect(long.status).toBe(422);
    const sym = await admin.post('/api/vendors').send({ name: 'V', gstNumber: '27ABCDE1234F1Z!' });
    expect(fields(sym)).toHaveProperty('gstNumber');
  });

  it('rejects duplicate names case-insensitively with 409', async () => {
    await admin.post('/api/vendors').send({ name: 'Acme' }).expect(201);
    const dup = await admin.post('/api/vendors').send({ name: 'ACME' });
    expect(dup.status).toBe(409);
    expect(fields(dup)).toHaveProperty('name');
    const other = await admin.post('/api/vendors').send({ name: 'Other' });
    const upd = await admin.patch(`/api/vendors/${other.body.id}`).send({ name: 'acme', version: 1 });
    expect(upd.status).toBe(409);
  });

  it('updates with optimistic locking', async () => {
    const v = (await admin.post('/api/vendors').send({ name: 'Acme', phone: '123' })).body;
    const ok = await admin.patch(`/api/vendors/${v.id}`).send({ phone: null, remarks: 'r', version: 1 });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ phone: null, remarks: 'r', version: 2, name: 'Acme' });
    const stale = await admin.patch(`/api/vendors/${v.id}`).send({ remarks: 'x', version: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');
  });

  it('blocks delete when purchases exist and deletes otherwise', async () => {
    const a = (await admin.post('/api/vendors').send({ name: 'Has Purchases' })).body;
    const b = (await admin.post('/api/vendors').send({ name: 'Empty' })).body;
    await seedPurchase(a.id, '2024-01-10', [100], 'LAP');
    const blocked = await admin.delete(`/api/vendors/${a.id}`);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('VENDOR_HAS_PURCHASES');
    expect((await owner.query('SELECT 1 FROM vendors WHERE id = $1', [a.id])).rowCount).toBe(1);
    expect((await admin.delete(`/api/vendors/${b.id}`)).status).toBe(204);
    expect((await admin.get(`/api/vendors/${b.id}`)).status).toBe(404);
  });

  it('enforces vendors.view and vendors.manage', async () => {
    expect((await viewer.get('/api/vendors')).status).toBe(200);
    expect((await viewer.post('/api/vendors').send({ name: 'X' })).status).toBe(403);
  });
});

describe('vendor assets and spend', () => {
  it('lists vendor assets with pagination limits', async () => {
    const v = (await admin.post('/api/vendors').send({ name: 'Acme' })).body;
    const other = (await admin.post('/api/vendors').send({ name: 'Other' })).body;
    await seedPurchase(v.id, '2024-01-10', [100, 250.5, 50], 'LAP');
    await seedPurchase(other.id, '2024-01-10', [10], 'MOU');
    const res = await admin.get(`/api/vendors/${v.id}/assets?pageSize=2&page=2`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ page: 2, pageSize: 2, total: 3 });
    expect(res.body.data).toHaveLength(1);
    expect((await admin.get(`/api/vendors/${v.id}/assets?pageSize=201`)).status).toBe(400);
    expect((await admin.get('/api/vendors/00000000-0000-4000-8000-000000000000/assets')).status).toBe(404);
  });

  it('computes purchase count and spend, with optional date range', async () => {
    const v = (await admin.post('/api/vendors').send({ name: 'Acme' })).body;
    await admin.post('/api/vendors').send({ name: 'Idle' });
    await seedPurchase(v.id, '2024-01-10', [1000000, 234567.5], 'LAP');
    await seedPurchase(v.id, '2024-03-10', [100], 'MOU');
    const all = await admin.get('/api/vendors/spend');
    expect(all.status).toBe(200);
    const acme = all.body.data.find((r: { vendorName: string }) => r.vendorName === 'Acme');
    expect(acme).toMatchObject({ purchaseCount: 2, totalSpend: '1234667.50', totalSpendFormatted: '12,34,667.50', currency: 'INR' });
    const idle = all.body.data.find((r: { vendorName: string }) => r.vendorName === 'Idle');
    expect(idle).toMatchObject({ purchaseCount: 0, totalSpend: '0.00' });
    const ranged = await admin.get('/api/vendors/spend?from=2024-03-01&to=2024-03-31');
    const r = ranged.body.data.find((x: { vendorName: string }) => x.vendorName === 'Acme');
    expect(r).toMatchObject({ purchaseCount: 1, totalSpend: '100.00' });
    expect((await admin.get('/api/vendors/spend?from=2024-05-01&to=2024-01-01')).status).toBe(400);
    expect((await admin.get('/api/vendors/spend?from=bad')).status).toBe(400);
  });
});
