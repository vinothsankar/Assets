import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers/appFactory.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { ownerPool, truncateAndReseed } from './helpers/db.js';

const owner = ownerPool();
let app: Awaited<ReturnType<typeof createTestApp>>;
let admin: Awaited<ReturnType<typeof authenticatedClient>>;
let lapId: string;
let monId: string;
let locId: string;
let loc2Id: string;

const body = (n: number, extra: Record<string, unknown> = {}) => ({
  categoryId: lapId,
  name: `Laptop ${n}`,
  brand: 'Dell',
  model: `XPS ${n}`,
  serialNumber: `SN-${n}`,
  ...extra,
});
const counter = async (id: string) =>
  (await owner.query<{ last_value: number }>('SELECT last_value FROM asset_id_counters WHERE category_id = $1', [id]))
    .rows[0]!.last_value;

beforeAll(async () => {
  app = await createTestApp();
});
beforeEach(async () => {
  await truncateAndReseed(owner);
  lapId = (await owner.query<{ id: string }>(`SELECT id FROM asset_categories WHERE code = 'LAP'`)).rows[0]!.id;
  monId = (await owner.query<{ id: string }>(`SELECT id FROM asset_categories WHERE code = 'MON'`)).rows[0]!.id;
  locId = (await owner.query<{ id: string }>(`INSERT INTO asset_locations (name, type) VALUES ('HQ', 'office') RETURNING id`)).rows[0]!.id;
  loc2Id = (await owner.query<{ id: string }>(`INSERT INTO asset_locations (name, type) VALUES ('Store', 'office') RETURNING id`)).rows[0]!.id;
  admin = await authenticatedClient(app, await createUser(owner, { roleKey: 'it_admin' }));
});
afterAll(async () => {
  await owner.end();
});

describe('assets API', () => {
  it('creates an available asset with allocated tag, default condition, history and audit', async () => {
    const res = await admin.post('/api/assets').send(body(1, { officeLocationId: locId }));
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      assetTag: 'LAP-0001', status: 'available', condition: 'new', version: 1, category: 'Laptop', officeLocation: 'HQ',
    });
    const second = await admin.post('/api/assets').send(body(2));
    expect(second.body.assetTag).toBe('LAP-0002');
    const h = await owner.query(`SELECT 1 FROM asset_history WHERE asset_id = $1 AND event_type = 'created'`, [res.body.id]);
    expect(h.rowCount).toBe(1);
    const a = await owner.query(`SELECT 1 FROM audit_logs WHERE action = 'asset.create' AND record_id = $1`, [res.body.id]);
    expect(a.rowCount).toBe(1);
  });

  it('rejects a duplicate serial (case/space variants) with 409 and consumes no tag', async () => {
    await admin.post('/api/assets').send(body(1, { serialNumber: 'ABC123' }));
    expect(await counter(lapId)).toBe(1);
    const dup = await admin.post('/api/assets').send(body(2, { serialNumber: '  abc123 ' }));
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('DUPLICATE_SERIAL');
    expect(await counter(lapId)).toBe(1);
    expect((await owner.query('SELECT 1 FROM assets')).rowCount).toBe(1);
    // a serial held by an asset in another category also conflicts
    const other = await admin.post('/api/assets').send(body(3, { categoryId: monId, serialNumber: 'ABC123' }));
    expect(other.status).toBe(409);
    expect(await counter(monId)).toBe(0);
  });

  it('validates fields and warranty dates with 422', async () => {
    const res = await admin
      .post('/api/assets')
      .send(body(1, { name: '', condition: 'broken', warrantyStart: '2024-05-01', warrantyExpiry: '2024-04-01' }));
    expect(res.status).toBe(422);
    expect(Object.keys(res.body.error.details.fields).sort()).toEqual(['condition', 'name']);
    const range = await admin.post('/api/assets').send(body(1, { warrantyStart: '2024-05-01', warrantyExpiry: '2024-04-01' }));
    expect(range.status).toBe(422);
    expect(range.body.error.details.fields.warrantyExpiry).toBeDefined();
    expect(await counter(lapId)).toBe(0);
  });

  it('edits with optimistic locking and records history', async () => {
    const a = (await admin.post('/api/assets').send(body(1))).body;
    const ok = await admin.patch(`/api/assets/${a.id}`).send({ version: 1, name: 'Renamed', condition: 'good', storageLocationId: loc2Id });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ name: 'Renamed', condition: 'good', version: 2, storageLocation: 'Store', assetTag: 'LAP-0001' });
    const stale = await admin.patch(`/api/assets/${a.id}`).send({ version: 1, name: 'Stale' });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('STALE_VERSION');
    const cat = await admin.patch(`/api/assets/${a.id}`).send({ version: 2, categoryId: monId });
    expect(cat.status).toBe(422);
    const warranty = await admin.patch(`/api/assets/${a.id}`).send({ version: 2, warrantyStart: '2024-05-01' });
    expect(warranty.status).toBe(200);
    const bad = await admin.patch(`/api/assets/${a.id}`).send({ version: 3, warrantyExpiry: '2024-01-01' });
    expect(bad.status).toBe(422);
    const dupe = (await admin.post('/api/assets').send(body(2, { serialNumber: 'OTHER' }))).body;
    const clash = await admin.patch(`/api/assets/${dupe.id}`).send({ version: 1, serialNumber: 'sn-1' });
    expect(clash.status).toBe(409);
    const upd = await owner.query(`SELECT 1 FROM asset_history WHERE asset_id = $1 AND event_type = 'updated'`, [a.id]);
    expect(upd.rowCount).toBe(2);
  });

  it('has no delete endpoint', async () => {
    const a = (await admin.post('/api/assets').send(body(1))).body;
    const res = await admin.delete(`/api/assets/${a.id}`);
    expect(res.status).toBeGreaterThanOrEqual(404);
    expect((await owner.query('SELECT 1 FROM assets')).rowCount).toBe(1);
  });

  it('searches, filters, sorts and paginates', async () => {
    await admin.post('/api/assets').send(body(1, { brand: 'Dell', officeLocationId: locId }));
    await admin.post('/api/assets').send(body(2, { brand: 'Lenovo', model: 'T14', storageLocationId: loc2Id }));
    await admin.post('/api/assets').send(body(3, { categoryId: monId, name: 'Screen', brand: 'LG', serialNumber: 'MS-9' }));
    const ids = async (qs: string) => ((await admin.get(`/api/assets?${qs}`)).body.data as { assetTag: string }[]).map((r) => r.assetTag);
    expect(await ids('q=lenovo')).toEqual(['LAP-0002']);
    expect(await ids('q=ms-9')).toEqual(['MON-0001']);
    expect(await ids('q=LAP-0001')).toEqual(['LAP-0001']);
    expect(await ids('q=t14')).toEqual(['LAP-0002']);
    expect(await ids(`categoryId=${monId}`)).toEqual(['MON-0001']);
    expect(await ids(`locationId=${loc2Id}`)).toEqual(['LAP-0002']);
    expect(await ids('status=assigned')).toEqual([]);
    expect(await ids('sort=assetTag:desc')).toEqual(['MON-0001', 'LAP-0002', 'LAP-0001']);
    const page = await admin.get('/api/assets?pageSize=2&page=2');
    expect(page.body).toMatchObject({ page: 2, pageSize: 2, total: 3 });
    expect(page.body.data).toHaveLength(1);
  });

  it('filters by vendor and purchase date range', async () => {
    // Sequential so asset tags (LAP-0001..3) map to the order of creation.
    const tags: string[] = [];
    for (const n of [1, 2, 3]) tags.push((await admin.post('/api/assets').send(body(n))).body.id as string);
    const vendor = async (name: string) =>
      (await owner.query<{ id: string }>(`INSERT INTO vendors (name) VALUES ($1) RETURNING id`, [name])).rows[0]!.id;
    const [v1, v2] = [await vendor('V1'), await vendor('V2')];
    const buy = async (vendorId: string, date: string, assetId: string) => {
      const p = await owner.query<{ id: string }>(
        `INSERT INTO purchases (vendor_id, purchase_date, currency, total_amount) VALUES ($1, $2, 'INR', 10) RETURNING id`,
        [vendorId, date],
      );
      await owner.query(`INSERT INTO purchase_items (purchase_id, asset_id, unit_price, line_no) VALUES ($1, $2, 10, 1)`, [
        p.rows[0]!.id, assetId,
      ]);
    };
    await buy(v1, '2024-01-10', tags[0]!);
    await buy(v1, '2024-03-10', tags[1]!);
    await buy(v2, '2024-03-20', tags[2]!);
    const ids = async (qs: string) => ((await admin.get(`/api/assets?${qs}&sort=assetTag:asc`)).body.data as { assetTag: string }[]).map((r) => r.assetTag);
    expect(await ids(`vendorId=${v1}`)).toEqual(['LAP-0001', 'LAP-0002']);
    expect(await ids(`vendorId=${v2}`)).toEqual(['LAP-0003']);
    expect(await ids('purchaseFrom=2024-03-01')).toEqual(['LAP-0002', 'LAP-0003']);
    expect(await ids('purchaseTo=2024-02-01')).toEqual(['LAP-0001']);
    expect(await ids(`vendorId=${v1}&purchaseFrom=2024-02-01&purchaseTo=2024-03-15`)).toEqual(['LAP-0002']);
    expect(await ids(`vendorId=${monId}`)).toEqual([]);
  });

  it('rejects bad sort and page size with 400', async () => {
    expect((await admin.get('/api/assets?sort=password:asc')).status).toBe(400);
    expect((await admin.get('/api/assets?sort=name:sideways')).status).toBe(400);
    expect((await admin.get('/api/assets?pageSize=201')).status).toBe(400);
    expect((await admin.get('/api/assets?pageSize=0')).status).toBe(400);
    expect((await admin.get('/api/assets?pageSize=200')).status).toBe(200);
  });

  it('serves history newest first and 404 for unknown asset', async () => {
    const a = (await admin.post('/api/assets').send(body(1))).body;
    await admin.patch(`/api/assets/${a.id}`).send({ version: 1, name: 'B' });
    const res = await admin.get(`/api/assets/${a.id}/history`);
    expect(res.status).toBe(200);
    expect(res.body.data.map((h: { eventType: string }) => h.eventType)).toEqual(['updated', 'created']);
    const missing = await admin.get('/api/assets/00000000-0000-4000-8000-000000000000/history');
    expect(missing.status).toBe(404);
  });

  it('enforces permissions', async () => {
    const viewer = await authenticatedClient(app, await createUser(owner, { roleKey: 'viewer' }));
    const a = (await admin.post('/api/assets').send(body(1))).body;
    expect((await viewer.get('/api/assets')).status).toBe(200);
    expect((await viewer.get(`/api/assets/${a.id}/history`)).status).toBe(200);
    expect((await viewer.post('/api/assets').send(body(2))).status).toBe(403);
    expect((await viewer.patch(`/api/assets/${a.id}`).send({ version: 1, name: 'x' })).status).toBe(403);
  });
});
