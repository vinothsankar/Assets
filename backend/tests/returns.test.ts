import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers/appFactory.js';
import { createAssignedAsset } from './helpers/assignments.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { ownerPool, truncateAndReseed } from './helpers/db.js';

// Task 10.5. Requirements 5.1-5.11.
const owner = ownerPool();
let app: Awaited<ReturnType<typeof createTestApp>>;
let admin: Awaited<ReturnType<typeof authenticatedClient>>;
let adminId: string;
let catId: string;
let empId: string;

let base = { returns: 0, maintenance: 0, history: 0, audit: 0 };
const rawCounts = async () => {
  const q = async (t: string) => Number((await owner.query(`SELECT count(*) AS n FROM ${t}`)).rows[0].n);
  return {
    returns: await q('asset_returns'),
    maintenance: await q('asset_maintenance'),
    history: await q(`asset_history WHERE event_type = 'returned'`),
    audit: await q(`audit_logs WHERE action = 'return.create'`),
  };
};
const counts = async () => {
  const c = await rawCounts();
  return { returns: c.returns - base.returns, maintenance: c.maintenance - base.maintenance, history: c.history - base.history, audit: c.audit - base.audit };
};
const asset = async (id: string) =>
  (await owner.query(`SELECT status, condition, status_reason, assigned_employee_id FROM assets WHERE id = $1`, [id]))
    .rows[0];
const make = (condition: 'new' | 'good' | 'fair' | 'damaged' = 'good') =>
  createAssignedAsset(owner, { categoryId: catId, employeeId: empId, assignedBy: adminId, condition });

beforeAll(async () => {
  app = await createTestApp();
});
beforeEach(async () => {
  await truncateAndReseed(owner);
  const dept = (await owner.query(`INSERT INTO departments (name) VALUES ('Eng') RETURNING id`)).rows[0].id;
  catId = (await owner.query(`INSERT INTO asset_categories (name, code) VALUES ('RetCat', 'RTC') RETURNING id`)).rows[0].id;
  empId = (
    await owner.query(
      `INSERT INTO employees (employee_code, full_name, work_email, department_id, designation, joining_date)
       VALUES ('E1', 'Ret Person', 'ret@example.test', $1, 'Eng', '2024-01-01') RETURNING id`,
      [dept],
    )
  ).rows[0].id;
  const u = await createUser(owner, { roleKey: 'it_admin' });
  adminId = u.id;
  admin = await authenticatedClient(app, u);
  base = await rawCounts();
});
afterAll(async () => {
  await owner.end();
});

describe('POST /api/returns', () => {
  it.each(['new', 'good', 'fair'] as const)('returns a %s asset to available', async (c) => {
    const a = await make('damaged');
    const res = await admin.post('/api/returns').send({ assignmentId: a.assignmentId, conditionAtReturn: c, remarks: 'ok' });
    expect(res.status).toBe(201);
    expect(res.body.resultingStatus).toBe('available');
    expect(await asset(a.assetId)).toMatchObject({ status: 'available', condition: c, assigned_employee_id: null });
    const asg = (await owner.query(`SELECT returned_at FROM asset_assignments WHERE id = $1`, [a.assignmentId])).rows;
    expect(asg).toHaveLength(1);
    expect(asg[0].returned_at).not.toBeNull();
    expect(await counts()).toEqual({ returns: 1, maintenance: 0, history: 1, audit: 1 });
    const h = (await owner.query(`SELECT event_type FROM asset_history WHERE asset_id = $1 AND event_type = 'returned'`, [a.assetId])).rows;
    expect(h[0].event_type).toBe('returned');
  });

  it('returns 409 ALREADY_RETURNED on a second return and changes nothing', async () => {
    const a = await make();
    const body = { assignmentId: a.assignmentId, conditionAtReturn: 'good' };
    expect((await admin.post('/api/returns').send(body)).status).toBe(201);
    const before = await counts();
    const res = await admin.post('/api/returns').send({ ...body, conditionAtReturn: 'damaged', damageDetails: 'x' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ALREADY_RETURNED');
    expect(await counts()).toEqual(before);
  });

  it('returns 404 for an unknown assignment', async () => {
    const res = await admin
      .post('/api/returns')
      .send({ assignmentId: '00000000-0000-0000-0000-000000000000', conditionAtReturn: 'good' });
    expect(res.status).toBe(404);
  });

  it('damaged defaults to under_repair and opens one maintenance record', async () => {
    const a = await make();
    const res = await admin
      .post('/api/returns')
      .send({ assignmentId: a.assignmentId, conditionAtReturn: 'damaged', damageDetails: '  Cracked screen  ' });
    expect(res.status).toBe(201);
    expect(await asset(a.assetId)).toMatchObject({ status: 'under_repair', condition: 'damaged', assigned_employee_id: null });
    const m = (await owner.query(`SELECT issue, source, return_id FROM asset_maintenance`)).rows;
    expect(m).toEqual([{ issue: 'Cracked screen', source: 'return', return_id: res.body.id }]);
  });

  it('damaged accepts another permitted status without maintenance', async () => {
    const a = await make();
    const res = await admin.post('/api/returns').send({
      assignmentId: a.assignmentId, conditionAtReturn: 'damaged', damageDetails: 'Water', damagedOutcome: 'available',
    });
    expect(res.status).toBe(201);
    expect(await asset(a.assetId)).toMatchObject({ status: 'available', condition: 'damaged' });
    expect((await counts()).maintenance).toBe(0);
  });

  it('damaged retired requires a reason and stores it', async () => {
    const a = await make();
    const base = { assignmentId: a.assignmentId, conditionAtReturn: 'damaged', damageDetails: 'Burnt', damagedOutcome: 'retired' };
    expect((await admin.post('/api/returns').send(base)).status).toBe(422);
    expect((await admin.post('/api/returns').send({ ...base, reason: 'Beyond repair' })).status).toBe(201);
    expect(await asset(a.assetId)).toMatchObject({ status: 'retired', status_reason: 'Beyond repair' });
  });

  it.each(['', '   ', undefined])('rejects damaged with details %j (DAMAGE_DETAILS_REQUIRED)', async (d) => {
    const a = await make();
    const res = await admin
      .post('/api/returns')
      .send({ assignmentId: a.assignmentId, conditionAtReturn: 'damaged', damageDetails: d });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('DAMAGE_DETAILS_REQUIRED');
    expect(await asset(a.assetId)).toMatchObject({ status: 'assigned' });
    expect(await counts()).toEqual({ returns: 0, maintenance: 0, history: 0, audit: 0 });
  });

  it('rejects damage details over 2000 characters and accepts exactly 2000', async () => {
    const a = await make();
    const send = (d: string) =>
      admin.post('/api/returns').send({ assignmentId: a.assignmentId, conditionAtReturn: 'damaged', damageDetails: d });
    expect((await send('x'.repeat(2001))).status).toBe(422);
    expect((await send('x'.repeat(2000))).status).toBe(201);
  });

  it.each(['reserved', 'assigned'])('rejects a damaged outcome of %s with 422', async (o) => {
    const a = await make();
    const res = await admin.post('/api/returns').send({
      assignmentId: a.assignmentId, conditionAtReturn: 'damaged', damageDetails: 'x', damagedOutcome: o,
    });
    expect(res.status).toBe(422);
    expect(await asset(a.assetId)).toMatchObject({ status: 'assigned' });
    expect(await counts()).toEqual({ returns: 0, maintenance: 0, history: 0, audit: 0 });
  });

  it('lost requires a 1-500 character reason', async () => {
    const a = await make('fair');
    const send = (reason?: string) =>
      admin.post('/api/returns').send({ assignmentId: a.assignmentId, conditionAtReturn: 'lost', reason });
    expect((await send()).status).toBe(422);
    expect((await send('   ')).status).toBe(422);
    expect((await send('r'.repeat(501))).status).toBe(422);
    expect((await asset(a.assetId)).status).toBe('assigned');
    const ok = await send('Left on train');
    expect(ok.status).toBe(201);
    expect(await asset(a.assetId)).toMatchObject({
      status: 'lost', status_reason: 'Left on train', condition: 'fair', assigned_employee_id: null,
    });
  });

  it('limits remarks to 1000 characters', async () => {
    const a = await make();
    const send = (remarks: string) =>
      admin.post('/api/returns').send({ assignmentId: a.assignmentId, conditionAtReturn: 'good', remarks });
    expect((await send('r'.repeat(1001))).status).toBe(422);
    expect((await send('r'.repeat(1000))).status).toBe(201);
  });

  it('rolls everything back when a step fails (maintenance conflict)', async () => {
    const a = await make();
    await owner.query(`INSERT INTO asset_maintenance (asset_id, source, issue) VALUES ($1, 'manual', 'open')`, [a.assetId]);
    const res = await admin
      .post('/api/returns')
      .send({ assignmentId: a.assignmentId, conditionAtReturn: 'damaged', damageDetails: 'Broken' });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(await asset(a.assetId)).toMatchObject({ status: 'assigned', condition: 'good', assigned_employee_id: empId });
    const asg = (await owner.query(`SELECT returned_at FROM asset_assignments WHERE id = $1`, [a.assignmentId])).rows[0];
    expect(asg.returned_at).toBeNull();
    expect(await counts()).toEqual({ returns: 0, maintenance: 1, history: 0, audit: 0 });
  });

  it('requires returns.create', async () => {
    const a = await make();
    const viewer = await authenticatedClient(app, await createUser(owner, { roleKey: 'viewer' }));
    const res = await viewer.post('/api/returns').send({ assignmentId: a.assignmentId, conditionAtReturn: 'good' });
    expect(res.status).toBe(403);
  });
});

describe('GET /api/returns', () => {
  it('lists paginated returns with filters and requires returns.view', async () => {
    const a = await make();
    const b = await make();
    await admin.post('/api/returns').send({ assignmentId: a.assignmentId, conditionAtReturn: 'good' });
    await admin
      .post('/api/returns')
      .send({ assignmentId: b.assignmentId, conditionAtReturn: 'damaged', damageDetails: 'Dent' });

    const all = await admin.get('/api/returns?pageSize=1');
    expect(all.status).toBe(200);
    expect(all.body).toMatchObject({ page: 1, pageSize: 1, total: 2 });
    expect(all.body.data).toHaveLength(1);

    const dmg = await admin.get('/api/returns?condition=damaged');
    expect(dmg.body.total).toBe(1);
    expect(dmg.body.data[0]).toMatchObject({ assetId: b.assetId, employeeName: 'Ret Person', resultingStatus: 'under_repair' });
    expect((await admin.get(`/api/returns?assetId=${a.assetId}`)).body.total).toBe(1);
    expect((await admin.get('/api/returns?from=2999-01-01')).body.total).toBe(0);
    expect((await admin.get('/api/returns?condition=bogus')).status).toBe(400);

    const mgr = await authenticatedClient(app, await createUser(owner, { roleKey: 'it_manager' }));
    expect((await mgr.get('/api/returns')).status).toBe(200);
    const viewer = await authenticatedClient(app, await createUser(owner, { roleKey: 'viewer' }));
    expect((await viewer.get('/api/returns')).status).toBe(403);
  });
});

