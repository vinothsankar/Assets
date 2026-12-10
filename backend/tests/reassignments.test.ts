import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers/appFactory.js';
import { createAssignedAsset, returnAsset } from './helpers/assignments.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { ownerPool, truncateAndReseed } from './helpers/db.js';

// Task 10.7. Requirements 6.1-6.10.
const owner = ownerPool();
let app: Awaited<ReturnType<typeof createTestApp>>;
let admin: Awaited<ReturnType<typeof authenticatedClient>>;
let adminId: string;
let catId: string;
let deptId: string;
let empA: string;
let empB: string;
let seq = 0;

const makeEmployee = async (status = 'active') => {
  seq += 1;
  return (
    await owner.query<{ id: string }>(
      `INSERT INTO employees (employee_code, full_name, work_email, department_id, designation, joining_date, status)
       VALUES ($1, $2, $3, $4, 'Eng', '2024-01-01', $5) RETURNING id`,
      [`R${seq}`, `Person ${seq}`, `r${seq}@example.test`, deptId, status],
    )
  ).rows[0]!.id;
};
const make = (assignedAt?: string) =>
  createAssignedAsset(owner, { categoryId: catId, employeeId: empA, assignedBy: adminId, assignedAt });

// asset_history and audit_logs are append-only and survive truncateAndReseed, so count only this test's assets/actor.
let base = { history: 0, audit: 0 };
const rawCounts = async () => {
  const q = async (t: string) => Number((await owner.query(`SELECT count(*) AS n FROM ${t}`)).rows[0].n);
  return {
    assignments: await q('asset_assignments'),
    returns: await q('asset_returns'),
    history: await q('asset_history'),
    audit: await q(`audit_logs WHERE action = 'assignment.reassign'`),
  };
};
const counts = async () => {
  const c = await rawCounts();
  return { ...c, history: c.history - base.history, audit: c.audit - base.audit };
};

beforeAll(async () => {
  app = await createTestApp();
});
beforeEach(async () => {
  await truncateAndReseed(owner);
  deptId = (await owner.query(`INSERT INTO departments (name) VALUES ('Eng') RETURNING id`)).rows[0].id;
  catId = (await owner.query(`INSERT INTO asset_categories (name, code) VALUES ('RaCat', 'RAC') RETURNING id`)).rows[0].id;
  empA = await makeEmployee();
  empB = await makeEmployee();
  const u = await createUser(owner, { roleKey: 'it_admin' });
  adminId = u.id;
  admin = await authenticatedClient(app, u);
  const c = await rawCounts();
  base = { history: c.history, audit: c.audit };
});
afterAll(async () => {
  await owner.end();
});

const body = (assetId: string, newEmployeeId: string, extra: Record<string, unknown> = {}) => ({
  assetId,
  newEmployeeId,
  conditionAtReturn: 'good',
  ...extra,
});

describe('POST /api/reassignments', () => {
  it('reassigns, preserving the closed assignment and recording history and audit', async () => {
    const a = await make('2024-03-01T10:00:00Z');
    const before = (await owner.query(`SELECT * FROM asset_assignments WHERE id = $1`, [a.assignmentId])).rows[0];
    const res = await admin.post('/api/reassignments').send(body(a.assetId, empB));
    expect(res.status).toBe(201);
    const { reassignmentGroupId: g, returnId, assignmentId } = res.body;
    expect(g).toBeTruthy();

    const after = (await owner.query(`SELECT * FROM asset_assignments WHERE id = $1`, [a.assignmentId])).rows[0];
    expect(after.returned_at).not.toBeNull();
    const { returned_at: _r1, updated_at: _u1, ...restBefore } = before;
    const { returned_at: _r2, updated_at: _u2, ...restAfter } = after;
    expect(restAfter).toEqual({ ...restBefore, reassignment_group_id: restAfter.reassignment_group_id });
    expect(restAfter.reassignment_group_id).toBeNull();

    const ret = (await owner.query(`SELECT * FROM asset_returns WHERE id = $1`, [returnId])).rows[0];
    expect(ret).toMatchObject({ assignment_id: a.assignmentId, resulting_status: 'assigned', reassignment_group_id: g });
    const asg = (await owner.query(`SELECT * FROM asset_assignments WHERE id = $1`, [assignmentId])).rows[0];
    expect(asg).toMatchObject({
      employee_id: empB, returned_at: null, reassigned_from_assignment_id: a.assignmentId, reassignment_group_id: g,
      assigned_by: adminId,
    });
    expect(await owner.query(`SELECT status, assigned_employee_id FROM assets WHERE id = $1`, [a.assetId]).then((r) => r.rows[0]))
      .toEqual({ status: 'assigned', assigned_employee_id: empB });

    const c = await counts();
    expect(c).toMatchObject({ assignments: 2, returns: 1, history: 2, audit: 1 });
    const h = (await owner.query(`SELECT event_type FROM asset_history WHERE asset_id = $1 ORDER BY occurred_at DESC, id DESC`, [a.assetId])).rows;
    expect(h.map((r) => r.event_type)).toEqual(['reassigned', 'returned']);
    const api = await admin.get(`/api/assets/${a.assetId}/history`);
    expect(api.status).toBe(200);
  });

  it('returns 409 ASSET_NOT_ASSIGNED for an available asset', async () => {
    const a = await make();
    await returnAsset(owner, { assignmentId: a.assignmentId, receivedBy: adminId });
    const before = await counts();
    const res = await admin.post('/api/reassignments').send(body(a.assetId, empB));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ASSET_NOT_ASSIGNED');
    expect(await counts()).toEqual(before);
  });

  it.each([
    ['inactive', 422, 'EMPLOYEE_NOT_ACTIVE'],
    ['resigned', 422, 'EMPLOYEE_NOT_ACTIVE'],
  ])('rejects a %s target employee', async (status, code, err) => {
    const a = await make();
    const e = await makeEmployee(status);
    const before = await counts();
    const res = await admin.post('/api/reassignments').send(body(a.assetId, e));
    expect(res.status).toBe(code);
    expect(res.body.error.code).toBe(err);
    expect(await counts()).toEqual(before);
  });

  it('rejects the same employee with 422 SAME_EMPLOYEE', async () => {
    const a = await make();
    const before = await counts();
    const res = await admin.post('/api/reassignments').send(body(a.assetId, empA));
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('SAME_EMPLOYEE');
    expect(await counts()).toEqual(before);
  });

  it('returns 404 for an unknown asset or employee', async () => {
    const a = await make();
    const zero = '00000000-0000-0000-0000-000000000000';
    expect((await admin.post('/api/reassignments').send(body(zero, empB))).status).toBe(404);
    expect((await admin.post('/api/reassignments').send(body(a.assetId, zero))).status).toBe(404);
  });

  it('validates the body and requires reassignments.create', async () => {
    const a = await make();
    expect((await admin.post('/api/reassignments').send({ assetId: a.assetId })).status).toBe(422);
    expect((await admin.post('/api/reassignments').send(body(a.assetId, empB, { conditionAtReturn: 'damaged' }))).status).toBe(422);
    const viewer = await authenticatedClient(app, await createUser(owner, { roleKey: 'viewer' }));
    expect((await viewer.post('/api/reassignments').send(body(a.assetId, empB))).status).toBe(403);
  });

  it('allows exactly one of two concurrent reassignments of the same assignment', async () => {
    const a = await make();
    const empC = await makeEmployee();
    const [r1, r2] = await Promise.all([
      admin.post('/api/reassignments').send(body(a.assetId, empB, { assignmentId: a.assignmentId })),
      admin.post('/api/reassignments').send(body(a.assetId, empC, { assignmentId: a.assignmentId })),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([201, 409]);
    const loser = r1.status === 409 ? r1 : r2;
    expect(loser.body.error.code).toBe('ASSET_NOT_ASSIGNED');
    expect(await counts()).toMatchObject({ assignments: 2, returns: 1, history: 2, audit: 1 });
  });

  it('rolls back everything when a late step fails', async () => {
    const a = await make();
    await owner.query(`CREATE OR REPLACE FUNCTION fail_reassign_audit() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN IF NEW.action = 'assignment.reassign' THEN RAISE EXCEPTION 'boom'; END IF; RETURN NEW; END; $$`);
    await owner.query(`CREATE TRIGGER fail_reassign_audit BEFORE INSERT ON audit_logs
      FOR EACH ROW EXECUTE FUNCTION fail_reassign_audit()`);
    try {
      const before = await counts();
      const res = await admin.post('/api/reassignments').send(body(a.assetId, empB));
      expect(res.status).toBe(500);
      expect(await counts()).toEqual(before);
      const open = (await owner.query(`SELECT employee_id FROM asset_assignments WHERE returned_at IS NULL`)).rows;
      expect(open).toEqual([{ employee_id: empA }]);
      expect((await owner.query(`SELECT assigned_employee_id FROM assets WHERE id = $1`, [a.assetId])).rows[0].assigned_employee_id).toBe(empA);
    } finally {
      await owner.query(`DROP TRIGGER fail_reassign_audit ON audit_logs`);
      await owner.query(`DROP FUNCTION fail_reassign_audit()`);
    }
  });
});
