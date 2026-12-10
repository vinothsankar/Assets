import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers/appFactory.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { ownerPool, truncateAndReseed } from './helpers/db.js';

// Task 12.4 (Requirements 7.1, 7.3, 7.6, 7.7, 7.10, 7.11, 18.3). Complements stock.service.test.ts.
const owner = ownerPool();
let app: Awaited<ReturnType<typeof createTestApp>>;
let admin: Awaited<ReturnType<typeof authenticatedClient>>;
let manager: Awaited<ReturnType<typeof authenticatedClient>>;
let viewer: Awaited<ReturnType<typeof authenticatedClient>>;
let lapId: string;
let monId: string;
let hq: string;
let branch: string;
let empId: string;

type Row = {
  categoryId: string;
  officeLocationId: string | null;
  total: number;
  availableStock: number;
  counts: Record<string, number>;
};

async function office(name: string) {
  return (
    await owner.query<{ id: string }>(`INSERT INTO asset_locations (name, type) VALUES ($1, 'office') RETURNING id`, [name])
  ).rows[0]!.id;
}
async function make(tag: string, o: { cat?: string; status?: string; office?: string | null } = {}) {
  const status = o.status ?? 'available';
  return (
    await owner.query<{ id: string }>(
      `INSERT INTO assets (asset_tag, category_id, name, condition, status, status_reason, office_location_id)
       VALUES ($1, $2, 'A', 'good', $3, $4, $5) RETURNING id`,
      [tag, o.cat ?? lapId, status, status === 'retired' ? 'x' : null, o.office === undefined ? hq : o.office],
    )
  ).rows[0]!.id;
}
const status = async (id: string) =>
  (await owner.query<{ status: string }>(`SELECT status FROM assets WHERE id = $1`, [id])).rows[0]!.status;

beforeAll(async () => {
  app = await createTestApp();
});
beforeEach(async () => {
  await truncateAndReseed(owner);
  lapId = (await owner.query<{ id: string }>(`SELECT id FROM asset_categories WHERE code = 'LAP'`)).rows[0]!.id;
  monId = (await owner.query<{ id: string }>(`SELECT id FROM asset_categories WHERE code = 'MON'`)).rows[0]!.id;
  hq = await office('HQ');
  branch = await office('Branch');
  const dept = (await owner.query<{ id: string }>(`INSERT INTO departments (name) VALUES ('Eng') RETURNING id`)).rows[0]!.id;
  empId = (
    await owner.query<{ id: string }>(
      `INSERT INTO employees (employee_code, full_name, work_email, department_id) VALUES ('E1', 'Emp One', 'e1@example.test', $1) RETURNING id`,
      [dept],
    )
  ).rows[0]!.id;
  admin = await authenticatedClient(app, await createUser(owner, { roleKey: 'it_admin' }));
  manager = await authenticatedClient(app, await createUser(owner, { roleKey: 'it_manager' }));
  viewer = await authenticatedClient(app, await createUser(owner, { roleKey: 'viewer' }));
});
afterAll(async () => {
  await owner.end();
});

describe('stock summary counts and filters', () => {
  it('combines several categories and locations and excludes retired from available stock', async () => {
    await make('LAP-0001');
    await make('LAP-0002', { status: 'retired' });
    await make('LAP-0003', { office: branch });
    await make('MON-0001', { cat: monId });
    await make('MON-0002', { cat: monId, office: branch, status: 'reserved' });
    const res = await admin.get('/api/stock/summary');
    const data: Row[] = res.body.data;
    expect(data).toHaveLength(4);
    const find = (c: string, o: string) => data.find((r) => r.categoryId === c && r.officeLocationId === o)!;
    expect(find(lapId, hq)).toMatchObject({ total: 2, availableStock: 1, counts: { available: 1, retired: 1 } });
    expect(find(lapId, branch)).toMatchObject({ total: 1, availableStock: 1 });
    expect(find(monId, hq)).toMatchObject({ total: 1, availableStock: 1 });
    expect(find(monId, branch)).toMatchObject({ total: 1, availableStock: 0, counts: { reserved: 1 } });
    const sum = (rows: Row[]) => rows.reduce((s, r) => s + r.availableStock, 0);
    expect(sum(data)).toBe(3);

    const filtered = await admin.get(`/api/stock/summary?categoryId=${monId}&officeLocationId=${branch}`);
    expect(filtered.body.data).toHaveLength(1);
    expect(filtered.body.data[0]).toMatchObject({ categoryId: monId, officeLocationId: branch, total: 1 });
  });

  it('reports zero for every status not present and returns nothing when no asset matches', async () => {
    expect((await admin.get('/api/stock/summary')).body.data).toEqual([]);
    await make('LAP-0001');
    const res = await admin.get('/api/stock/summary');
    const counts = res.body.data[0].counts as Record<string, number>;
    expect(counts.available).toBe(1);
    const others = Object.entries(counts).filter(([k]) => k !== 'available');
    expect(others.length).toBeGreaterThan(0);
    expect(others.every(([, v]) => v === 0)).toBe(true);

    const none = await admin.get(`/api/stock/summary?categoryId=${monId}`);
    expect(none.status).toBe(200);
    expect(none.body.data).toEqual([]);
  });

  it('drops an asset from available stock once retired', async () => {
    const a = await make('LAP-0001');
    await make('LAP-0002');
    expect((await admin.get('/api/stock/summary')).body.data[0].availableStock).toBe(2);
    await owner.query(`UPDATE assets SET status = 'retired', status_reason = 'old' WHERE id = $1`, [a]);
    expect((await admin.get('/api/stock/summary')).body.data[0]).toMatchObject({ availableStock: 1, total: 2 });
  });
});

describe('reserve, release and assignment', () => {
  it('rejects assigning a reserved asset, then succeeds after release', async () => {
    const a = await make('LAP-0001');
    const r = await admin.post('/api/stock/reserve').send({ assetId: a, intendedName: 'Visitor' });
    expect(r.status).toBe(201);

    const blocked = await admin.post('/api/assignments').send({ employeeId: empId, assetTags: ['LAP-0001'] });
    expect(blocked.status).toBe(409);
    expect(await status(a)).toBe('reserved');

    expect((await admin.post('/api/stock/release').send({ reservationId: r.body.id })).status).toBe(200);
    expect(await status(a)).toBe('available');

    const ok = await admin.post('/api/assignments').send({ employeeId: empId, assetTags: ['LAP-0001'] });
    expect(ok.status).toBe(201);
    expect(await status(a)).toBe('assigned');
  });
});

describe('move', () => {
  it('moves, reflects in the summary, and rejects the same location', async () => {
    const a = await make('LAP-0001');
    expect((await admin.post('/api/stock/move').send({ assetId: a, toLocationId: branch })).status).toBe(200);
    const data: Row[] = (await admin.get('/api/stock/summary')).body.data;
    expect(data).toHaveLength(1);
    expect(data[0]).toMatchObject({ officeLocationId: branch, availableStock: 1 });

    const same = await admin.post('/api/stock/move').send({ assetId: a, toLocationId: branch });
    expect(same.status).toBe(422);
    expect(same.body.error.code).toBe('SAME_LOCATION');
  });
});

describe('role enforcement', () => {
  it('returns 403 for viewer and it_manager on every mutation and changes nothing', async () => {
    const a = await make('LAP-0001');
    for (const c of [viewer, manager]) {
      expect((await c.post('/api/stock/reserve').send({ assetId: a, intendedName: 'X' })).status).toBe(403);
      expect((await c.post('/api/stock/move').send({ assetId: a, toLocationId: branch })).status).toBe(403);
      expect(
        (await c.post('/api/stock/release').send({ reservationId: '00000000-0000-0000-0000-000000000000' })).status,
      ).toBe(403);
    }
    expect(await status(a)).toBe('available');
    const h = await owner.query(`SELECT 1 FROM asset_history WHERE asset_id = $1`, [a]);
    expect(h.rowCount).toBe(0);
  });
});

describe('asset history timeline', () => {
  it('shows reserved, released and location_moved events via GET /api/assets/:id/history', async () => {
    const a = await make('LAP-0001');
    const r = await admin.post('/api/stock/reserve').send({ assetId: a, intendedEmployeeId: empId });
    await admin.post('/api/stock/release').send({ reservationId: r.body.id, note: 'not needed' });
    await admin.post('/api/stock/move').send({ assetId: a, toLocationId: branch });

    const res = await viewer.get(`/api/assets/${a}/history`);
    expect(res.status).toBe(200);
    const events = res.body.data as {
      eventType: string;
      fromStatus: string | null;
      toStatus: string | null;
      fromLocationId: string | null;
      toLocationId: string | null;
      employeeId: string | null;
      actorId: string | null;
    }[];
    const types = events.map((e) => e.eventType);
    expect(types).toEqual(expect.arrayContaining(['reserved', 'released', 'location_moved']));
    // newest first
    expect(types.indexOf('location_moved')).toBeLessThan(types.indexOf('released'));
    expect(types.indexOf('released')).toBeLessThan(types.indexOf('reserved'));
    const get = (t: string) => events.find((e) => e.eventType === t)!;
    expect(get('reserved')).toMatchObject({ fromStatus: 'available', toStatus: 'reserved', employeeId: empId });
    expect(get('released')).toMatchObject({ fromStatus: 'reserved', toStatus: 'available' });
    expect(get('location_moved')).toMatchObject({ fromLocationId: hq, toLocationId: branch });
    expect(get('reserved').actorId).not.toBeNull();
  });
});
