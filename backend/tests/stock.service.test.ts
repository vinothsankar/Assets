import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers/appFactory.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { ownerPool, truncateAndReseed } from './helpers/db.js';

// Task 12.2 (Requirements 7.1-7.5, 7.7-7.12).
const owner = ownerPool();
let app: Awaited<ReturnType<typeof createTestApp>>;
let admin: Awaited<ReturnType<typeof authenticatedClient>>;
let manager: Awaited<ReturnType<typeof authenticatedClient>>;
let viewer: Awaited<ReturnType<typeof authenticatedClient>>;
let lapId: string;
let monId: string;
let hq: string;
let branch: string;
let store: string;
let empId: string;

async function loc(name: string, type: 'office' | 'storage', parent: string | null = null) {
  return (
    await owner.query<{ id: string }>(
      `INSERT INTO asset_locations (name, type, parent_location_id) VALUES ($1, $2, $3) RETURNING id`,
      [name, type, parent],
    )
  ).rows[0]!.id;
}
async function make(tag: string, o: { cat?: string; status?: string; office?: string | null; storage?: string | null } = {}) {
  const status = o.status ?? 'available';
  const id = (
    await owner.query<{ id: string }>(
      `INSERT INTO assets (asset_tag, category_id, name, condition, status, status_reason, office_location_id, storage_location_id)
       VALUES ($1, $2, 'A', 'good', $3, $4, $5, $6) RETURNING id`,
      [tag, o.cat ?? lapId, status === 'assigned' ? 'available' : status, status === 'retired' || status === 'lost' ? 'x' : null, o.office === undefined ? hq : o.office, o.storage ?? null],
    )
  ).rows[0]!.id;
  if (status === 'assigned') {
    const c = await owner.connect();
    try {
      await c.query('BEGIN');
      await c.query(
        `INSERT INTO asset_assignments (batch_id, asset_id, employee_id, assignment_date, assigned_by, condition_at_assignment)
         VALUES (gen_random_uuid(), $1, $2, current_date, (SELECT id FROM users LIMIT 1), 'good')`,
        [id, empId],
      );
      await c.query(`UPDATE assets SET status = 'assigned', assigned_employee_id = $2 WHERE id = $1`, [id, empId]);
      await c.query('COMMIT');
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  }
  return id;
}
const one = async (sql: string, p: unknown[] = []) => (await owner.query(sql, p)).rows[0];
const n = async (sql: string, p: unknown[] = []) => Number((await one(sql, p)).n);
const side = async () => ({
  hist: await n(`SELECT count(*) AS n FROM asset_history`),
  aud: await n(`SELECT count(*) AS n FROM audit_logs WHERE action LIKE 'stock.%'`),
  res: await n(`SELECT count(*) AS n FROM asset_reservations`),
});

beforeAll(async () => {
  app = await createTestApp();
});
beforeEach(async () => {
  await truncateAndReseed(owner);
  lapId = (await one(`SELECT id FROM asset_categories WHERE code = 'LAP'`)).id;
  monId = (await one(`SELECT id FROM asset_categories WHERE code = 'MON'`)).id;
  hq = await loc('HQ', 'office');
  branch = await loc('Branch', 'office');
  store = await loc('HQ Store', 'storage', hq);
  const dept = (await one(`INSERT INTO departments (name) VALUES ('Eng') RETURNING id`)).id;
  empId = (await one(`INSERT INTO employees (employee_code, full_name, work_email, department_id) VALUES ('E1', 'Emp One', 'e1@example.test', $1) RETURNING id`, [dept])).id;
  admin = await authenticatedClient(app, await createUser(owner, { roleKey: 'it_admin' }));
  manager = await authenticatedClient(app, await createUser(owner, { roleKey: 'it_manager' }));
  viewer = await authenticatedClient(app, await createUser(owner, { roleKey: 'viewer' }));
});
afterAll(async () => {
  await owner.end();
});

describe('GET /api/stock/summary', () => {
  it('counts per category and office location by status; retired not in available stock', async () => {
    await make('LAP-0001');
    await make('LAP-0002');
    await make('LAP-0003', { status: 'retired' });
    await make('LAP-0004', { status: 'assigned', office: branch });
    await make('MON-0001', { cat: monId, status: 'reserved' });
    const res = await viewer.get('/api/stock/summary');
    expect(res.status).toBe(200);
    const row = (cat: string, office: string) =>
      res.body.data.find((r: { categoryId: string; officeLocationId: string }) => r.categoryId === cat && r.officeLocationId === office);
    expect(row(lapId, hq)).toMatchObject({ total: 3, availableStock: 2, counts: { available: 2, retired: 1, assigned: 0 } });
    expect(row(lapId, branch)).toMatchObject({ availableStock: 0, counts: { assigned: 1 } });
    expect(row(monId, hq)).toMatchObject({ counts: { reserved: 1 }, availableStock: 0 });
    expect(res.body.data).toHaveLength(3);
  });

  it('applies category, office and storage filters together', async () => {
    await make('LAP-0001', { storage: store });
    await make('LAP-0002');
    await make('LAP-0003', { office: branch, storage: store });
    await make('MON-0001', { cat: monId, storage: store });
    const total = (b: { data: { total: number }[] }) => b.data.reduce((s, r) => s + r.total, 0);
    expect(total((await admin.get(`/api/stock/summary?categoryId=${lapId}`)).body)).toBe(3);
    expect(total((await admin.get(`/api/stock/summary?officeLocationId=${hq}`)).body)).toBe(3);
    expect(total((await admin.get(`/api/stock/summary?storageLocationId=${store}`)).body)).toBe(3);
    const all = await admin.get(`/api/stock/summary?categoryId=${lapId}&officeLocationId=${hq}&storageLocationId=${store}`);
    expect(total(all.body)).toBe(1);
  });

  it('rejects a malformed filter with 400', async () => {
    expect((await admin.get('/api/stock/summary?categoryId=nope')).status).toBe(400);
  });
});

describe('POST /api/stock/reserve', () => {
  it('reserves an available asset for an employee with history and audit', async () => {
    const a = await make('LAP-0001');
    const res = await admin.post('/api/stock/reserve').send({ assetId: a, intendedEmployeeId: empId });
    expect(res.status).toBe(201);
    expect(await one(`SELECT status FROM assets WHERE id = $1`, [a])).toMatchObject({ status: 'reserved' });
    expect(await one(`SELECT intended_employee_id, released_at FROM asset_reservations`)).toMatchObject({
      intended_employee_id: empId,
      released_at: null,
    });
    expect(await one(`SELECT from_status, to_status FROM asset_history WHERE event_type = 'reserved'`)).toMatchObject({
      from_status: 'available',
      to_status: 'reserved',
    });
    expect(await n(`SELECT count(*) AS n FROM audit_logs WHERE action = 'stock.reserve' AND record_id = $1`, [a])).toBe(1);
  });

  it.each([['x'], ['x'.repeat(100)], ['  Visitor  ']])('accepts intended name %j', async (name) => {
    const a = await make('LAP-0001');
    expect((await admin.post('/api/stock/reserve').send({ assetId: a, intendedName: name })).status).toBe(201);
  });

  it.each([[undefined], [''], ['   '], ['x'.repeat(101)]])('rejects intended name %j with no employee (422)', async (name) => {
    const a = await make('LAP-0001');
    const before = await side();
    const res = await admin.post('/api/stock/reserve').send({ assetId: a, intendedName: name });
    expect(res.status).toBe(422);
    expect(await side()).toEqual(before);
    expect(await one(`SELECT status FROM assets WHERE id = $1`, [a])).toMatchObject({ status: 'available' });
  });

  it.each(['assigned', 'reserved', 'under_repair', 'lost', 'retired'])('409 ASSET_NOT_AVAILABLE for %s', async (status) => {
    const a = await make('LAP-0001', { status });
    const before = await side();
    const res = await admin.post('/api/stock/reserve').send({ assetId: a, intendedName: 'Bob' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ASSET_NOT_AVAILABLE');
    expect(await side()).toEqual(before);
    expect(await one(`SELECT status FROM assets WHERE id = $1`, [a])).toMatchObject({ status });
  });

  it('returns 404 for an unknown asset and 422 for an unknown employee', async () => {
    expect((await admin.post('/api/stock/reserve').send({ assetId: '00000000-0000-0000-0000-000000000000', intendedName: 'B' })).status).toBe(404);
    const a = await make('LAP-0001');
    const res = await admin.post('/api/stock/reserve').send({ assetId: a, intendedEmployeeId: '00000000-0000-0000-0000-000000000000' });
    expect(res.status).toBe(422);
    expect(await one(`SELECT status FROM assets WHERE id = $1`, [a])).toMatchObject({ status: 'available' });
  });

  it('only one of two concurrent reservations wins', async () => {
    const a = await make('LAP-0001');
    const rs = await Promise.all([
      admin.post('/api/stock/reserve').send({ assetId: a, intendedName: 'A' }),
      admin.post('/api/stock/reserve').send({ assetId: a, intendedName: 'B' }),
    ]);
    expect(rs.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await n(`SELECT count(*) AS n FROM asset_reservations`)).toBe(1);
  });

  it('blocks assignment of a reserved asset and leaves it reserved', async () => {
    const a = await make('LAP-0001');
    await admin.post('/api/stock/reserve').send({ assetId: a, intendedName: 'A' });
    const res = await admin.post('/api/assignments').send({ employeeId: empId, assetTags: ['LAP-0001'] });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ASSET_NOT_AVAILABLE');
    expect(await one(`SELECT status FROM assets WHERE id = $1`, [a])).toMatchObject({ status: 'reserved' });
    expect(await n(`SELECT count(*) AS n FROM asset_reservations WHERE released_at IS NULL`)).toBe(1);
  });
});

describe('POST /api/stock/release', () => {
  async function reserved() {
    const a = await make('LAP-0001');
    const r = await admin.post('/api/stock/reserve').send({ assetId: a, intendedName: 'A' });
    return { a, reservationId: r.body.id as string };
  }

  it('closes the reservation and makes the asset available again', async () => {
    const { a, reservationId } = await reserved();
    const res = await admin.post('/api/stock/release').send({ reservationId, note: ' changed plans ' });
    expect(res.status).toBe(200);
    expect(await one(`SELECT status FROM assets WHERE id = $1`, [a])).toMatchObject({ status: 'available' });
    const r = await one(`SELECT released_at, released_by, release_note FROM asset_reservations`);
    expect(r.released_at).not.toBeNull();
    expect(r.released_by).not.toBeNull();
    expect(r.release_note).toBe('changed plans');
    expect(await one(`SELECT from_status, to_status FROM asset_history WHERE event_type = 'released'`)).toMatchObject({
      from_status: 'reserved',
      to_status: 'available',
    });
    expect(await n(`SELECT count(*) AS n FROM audit_logs WHERE action = 'stock.release'`)).toBe(1);
    // the asset can be reserved again
    expect((await admin.post('/api/stock/reserve').send({ assetId: a, intendedName: 'B' })).status).toBe(201);
  });

  it('409 when the reservation is already closed, changing nothing', async () => {
    const { a, reservationId } = await reserved();
    await admin.post('/api/stock/release').send({ reservationId });
    await owner.query(`UPDATE assets SET status = 'under_repair' WHERE id = $1`, [a]);
    const before = await side();
    const res = await admin.post('/api/stock/release').send({ reservationId });
    expect(res.status).toBe(409);
    expect(await side()).toEqual(before);
    expect(await one(`SELECT status FROM assets WHERE id = $1`, [a])).toMatchObject({ status: 'under_repair' });
  });

  it('404 for an unknown reservation', async () => {
    expect((await admin.post('/api/stock/release').send({ reservationId: '00000000-0000-0000-0000-000000000000' })).status).toBe(404);
  });
});

describe('POST /api/stock/move', () => {
  it('moves the asset and records previous and new location in history and audit', async () => {
    const a = await make('LAP-0001');
    const res = await admin.post('/api/stock/move').send({ assetId: a, toLocationId: branch });
    expect(res.status).toBe(200);
    expect(await one(`SELECT office_location_id FROM assets WHERE id = $1`, [a])).toMatchObject({ office_location_id: branch });
    expect(await one(`SELECT from_location_id, to_location_id FROM asset_history WHERE event_type = 'location_moved'`)).toMatchObject({
      from_location_id: hq,
      to_location_id: branch,
    });
    const audit = await one(`SELECT previous_value, new_value FROM audit_logs WHERE action = 'stock.move'`);
    expect(audit.previous_value).toEqual({ officeLocationId: hq });
    expect(audit.new_value).toEqual({ officeLocationId: branch });
  });

  it('moves an asset with no location yet', async () => {
    const a = await make('LAP-0001', { office: null });
    expect((await admin.post('/api/stock/move').send({ assetId: a, toLocationId: hq })).status).toBe(200);
  });

  it('422 for the current location, adding no history or audit', async () => {
    const a = await make('LAP-0001');
    const before = await side();
    const res = await admin.post('/api/stock/move').send({ assetId: a, toLocationId: hq });
    expect(res.status).toBe(422);
    expect(await side()).toEqual(before);
  });

  it('422 for a storage or unknown location, 404 for an unknown asset', async () => {
    const a = await make('LAP-0001');
    expect((await admin.post('/api/stock/move').send({ assetId: a, toLocationId: store })).status).toBe(422);
    expect((await admin.post('/api/stock/move').send({ assetId: a, toLocationId: '00000000-0000-0000-0000-000000000000' })).status).toBe(422);
    expect((await admin.post('/api/stock/move').send({ assetId: '00000000-0000-0000-0000-000000000000', toLocationId: branch })).status).toBe(404);
  });
});

describe('permissions', () => {
  it('403 for reserve, release and move without stock.manage, changing nothing', async () => {
    const a = await make('LAP-0001');
    const r = await admin.post('/api/stock/reserve').send({ assetId: await make('LAP-0002'), intendedName: 'A' });
    const before = await side();
    for (const c of [viewer, manager]) {
      expect((await c.post('/api/stock/reserve').send({ assetId: a, intendedName: 'X' })).status).toBe(403);
      expect((await c.post('/api/stock/release').send({ reservationId: r.body.id })).status).toBe(403);
      expect((await c.post('/api/stock/move').send({ assetId: a, toLocationId: branch })).status).toBe(403);
    }
    expect(await side()).toEqual(before);
    expect(await one(`SELECT status FROM assets WHERE id = $1`, [a])).toMatchObject({ status: 'available' });
  });

  it('read access: viewer and manager can view summary and reservations', async () => {
    expect((await viewer.get('/api/stock/summary')).status).toBe(200);
    expect((await manager.get('/api/stock/reservations')).status).toBe(200);
  });
});

describe('GET /api/stock/reservations', () => {
  it('lists open and closed reservations with filters', async () => {
    const a = await make('LAP-0001');
    const b = await make('LAP-0002');
    await admin.post('/api/stock/reserve').send({ assetId: a, intendedEmployeeId: empId });
    const rb = await admin.post('/api/stock/reserve').send({ assetId: b, intendedName: 'Visitor' });
    await admin.post('/api/stock/release').send({ reservationId: rb.body.id });
    const open = await viewer.get('/api/stock/reservations?open=true');
    expect(open.body.total).toBe(1);
    expect(open.body.data[0]).toMatchObject({ assetTag: 'LAP-0001', intendedEmployeeName: 'Emp One' });
    expect((await viewer.get('/api/stock/reservations?open=false')).body.data[0]).toMatchObject({ assetTag: 'LAP-0002' });
    expect((await viewer.get('/api/stock/reservations')).body.total).toBe(2);
    expect((await viewer.get(`/api/stock/reservations?assetId=${b}`)).body.total).toBe(1);
  });
});
