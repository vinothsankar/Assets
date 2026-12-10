import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers/appFactory.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { ownerPool, truncateAndReseed } from './helpers/db.js';

const owner = ownerPool();
let app: Awaited<ReturnType<typeof createTestApp>>;
let admin: Awaited<ReturnType<typeof authenticatedClient>>;
let viewer: Awaited<ReturnType<typeof authenticatedClient>>;
let lapId: string;
let locId: string;

const mk = async (n: number) =>
  (await admin.post('/api/assets').send({ categoryId: lapId, name: `Laptop ${n}`, serialNumber: `SN-${n}` })).body as {
    id: string;
    assetTag: string;
  };
const rowOf = async (id: string) =>
  (await owner.query<{ status: string; status_reason: string | null; condition: string; version: number }>(
    'SELECT status, status_reason, condition, version FROM assets WHERE id = $1',
    [id],
  )).rows[0]!;
const count = async (table: string, id: string, extra = '') =>
  (await owner.query(`SELECT 1 FROM ${table} WHERE ${table === 'audit_logs' ? 'record_id' : 'asset_id'} = $1 ${extra}`, [id]))
    .rowCount;

async function assign(id: string) {
  const dep = (await owner.query<{ id: string }>(`SELECT id FROM departments LIMIT 1`)).rows[0]!.id;
  const emp = (await owner.query<{ id: string }>(
    `INSERT INTO employees (employee_code, full_name, work_email, department_id) VALUES ('E1', 'Eve', 'e@x.test', $1) RETURNING id`,
    [dep],
  )).rows[0]!.id;
  const by = (await owner.query<{ id: string }>(`SELECT id FROM users LIMIT 1`)).rows[0]!.id;
  const c = await owner.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SET CONSTRAINTS ALL DEFERRED`);
    await c.query(`UPDATE assets SET status = 'assigned', assigned_employee_id = $2 WHERE id = $1`, [id, emp]);
    await c.query(
      `INSERT INTO asset_assignments (batch_id, asset_id, employee_id, assignment_date, assigned_by, condition_at_assignment)
       VALUES (gen_random_uuid(), $1, $2, current_date, $3, 'new')`,
      [id, emp, by],
    );
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

beforeAll(async () => {
  app = await createTestApp();
});
beforeEach(async () => {
  await truncateAndReseed(owner);
  lapId = (await owner.query<{ id: string }>(`SELECT id FROM asset_categories WHERE code = 'LAP'`)).rows[0]!.id;
  locId = (await owner.query<{ id: string }>(`INSERT INTO asset_locations (name, type) VALUES ('HQ', 'office') RETURNING id`)).rows[0]!.id;
  admin = await authenticatedClient(app, await createUser(owner, { roleKey: 'it_admin' }));
  viewer = await authenticatedClient(app, await createUser(owner, { roleKey: 'viewer' }));
});
afterAll(async () => {
  await owner.end();
});

describe('POST /api/assets/:id/status', () => {
  it('applies a legal change with history and audit', async () => {
    const a = await mk(1);
    const res = await admin.post(`/api/assets/${a.id}/status`).send({ status: 'under_repair' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'under_repair', statusReason: null, version: 2 });
    expect(await count('asset_history', a.id, `AND event_type = 'status_changed' AND to_status = 'under_repair'`)).toBe(1);
    expect(await count('audit_logs', a.id, `AND action = 'asset.status_change'`)).toBe(1);
  });

  it('requires a trimmed reason for lost and retired and stores it', async () => {
    const a = await mk(1);
    for (const reason of [undefined, '   ', 'x'.repeat(501)]) {
      const bad = await admin.post(`/api/assets/${a.id}/status`).send({ status: 'lost', reason });
      expect(bad.status).toBe(422);
      expect(bad.body.error.details.fields.reason).toBeDefined();
    }
    expect((await rowOf(a.id)).status).toBe('available');
    const ok = await admin.post(`/api/assets/${a.id}/status`).send({ status: 'lost', reason: '  stolen  ' });
    expect(ok.status).toBe(200);
    expect(ok.body.statusReason).toBe('stolen');
    const back = await admin.post(`/api/assets/${a.id}/status`).send({ status: 'available' });
    expect(back.body.statusReason).toBeNull();
  });

  it('rejects illegal transitions with 409 and leaves no history', async () => {
    const a = await mk(1);
    await admin.post(`/api/assets/${a.id}/status`).send({ status: 'retired', reason: 'old' });
    const before = await count('asset_history', a.id);
    const res = await admin.post(`/api/assets/${a.id}/status`).send({ status: 'available' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ILLEGAL_STATUS_TRANSITION');
    expect(await count('asset_history', a.id)).toBe(before);
    expect((await rowOf(a.id)).status).toBe('retired');
  });

  it('rejects direct changes of an assigned asset with RETURN_REQUIRED_FIRST', async () => {
    const a = await mk(1);
    await assign(a.id);
    const before = await count('asset_history', a.id);
    for (const body of [{ status: 'lost', reason: 'gone' }, { status: 'retired', reason: 'old' }, { status: 'available' }]) {
      const res = await admin.post(`/api/assets/${a.id}/status`).send(body);
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('RETURN_REQUIRED_FIRST');
    }
    expect((await rowOf(a.id)).status).toBe('assigned');
    expect(await count('asset_history', a.id)).toBe(before);
  });

  it('404s for unknown assets and enforces permissions', async () => {
    const a = await mk(1);
    const none = await admin.post('/api/assets/00000000-0000-4000-8000-000000000000/status').send({ status: 'reserved' });
    expect(none.status).toBe(404);
    const denied = await viewer.post(`/api/assets/${a.id}/status`).send({ status: 'reserved' });
    expect(denied.status).toBe(403);
  });
});

describe('POST /api/assets/bulk-update', () => {
  it('applies legal changes and reports rejected assets with tag and reason', async () => {
    const a = await mk(1);
    const b = await mk(2);
    const c = await mk(3);
    await assign(b.id);
    await admin.post(`/api/assets/${c.id}/status`).send({ status: 'retired', reason: 'old' });
    const res = await admin.post('/api/assets/bulk-update').send({ assetIds: [a.id, b.id, c.id], status: 'under_repair' });
    expect(res.status).toBe(200);
    expect(res.body.updated).toEqual([{ id: a.id, assetTag: a.assetTag }]);
    expect(res.body.rejected.map((r: { assetTag: string; code: string }) => [r.assetTag, r.code]).sort()).toEqual([
      [b.assetTag, 'RETURN_REQUIRED_FIRST'],
      [c.assetTag, 'ILLEGAL_STATUS_TRANSITION'],
    ]);
    expect((await rowOf(a.id)).status).toBe('under_repair');
    expect((await rowOf(b.id)).status).toBe('assigned');
    expect(await count('audit_logs', a.id, `AND action = 'asset.bulk_update'`)).toBe(1);
  });

  it('updates condition and location with history', async () => {
    const a = await mk(1);
    const res = await admin.post('/api/assets/bulk-update').send({ assetIds: [a.id], condition: 'fair', officeLocationId: locId });
    expect(res.status).toBe(200);
    expect(res.body.updated).toHaveLength(1);
    expect((await rowOf(a.id)).condition).toBe('fair');
    expect(await count('asset_history', a.id, `AND event_type = 'condition_changed'`)).toBe(1);
    expect(await count('asset_history', a.id, `AND event_type = 'location_moved'`)).toBe(1);
  });

  it('rejects 0 or more than 200 assets, missing changes and missing reasons, changing nothing', async () => {
    const a = await mk(1);
    const many = Array.from({ length: 201 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    for (const body of [
      { assetIds: [], status: 'reserved' },
      { assetIds: many, status: 'reserved' },
      { assetIds: [a.id] },
      { assetIds: [a.id], status: 'retired', reason: ' ' },
    ]) {
      const res = await admin.post('/api/assets/bulk-update').send(body);
      expect(res.status).toBe(422);
    }
    expect((await rowOf(a.id)).status).toBe('available');
  });

  it('enforces permissions', async () => {
    const a = await mk(1);
    const res = await viewer.post('/api/assets/bulk-update').send({ assetIds: [a.id], status: 'reserved' });
    expect(res.status).toBe(403);
  });
});
