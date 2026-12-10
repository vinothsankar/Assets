import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers/appFactory.js';
import { createAssignedAsset, returnAsset } from './helpers/assignments.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { appPool, ownerPool, truncateAndReseed } from './helpers/db.js';

// Task 10.11 (Requirements 2.10-2.15, 4.10): employee status change with exit handling.
const owner = ownerPool();
const app = appPool();
let api: Awaited<ReturnType<typeof createTestApp>>;
let admin: Awaited<ReturnType<typeof authenticatedClient>>;
let userId: string;
let deptId: string;
let catId: string;
let emp: string;

async function makeEmployee(): Promise<string> {
  const r = await owner.query<{ id: string }>(
    `INSERT INTO employees (employee_code, full_name, work_email, department_id)
     VALUES ($1, 'Emp', $2, $3) RETURNING id`,
    [`E-${randomUUID()}`, `${randomUUID()}@example.test`, deptId],
  );
  return r.rows[0]!.id;
}
const assign = (tag: string) =>
  createAssignedAsset(owner, { categoryId: catId, employeeId: emp, assignedBy: userId, assetTag: tag });
const version = async () =>
  (await owner.query<{ version: number }>('SELECT version FROM employees WHERE id = $1', [emp])).rows[0]!.version;
const empStatus = async () =>
  (await owner.query<{ status: string }>('SELECT status FROM employees WHERE id = $1', [emp])).rows[0]!.status;

beforeAll(async () => {
  api = await createTestApp();
});
beforeEach(async () => {
  await truncateAndReseed(owner);
  deptId = (await owner.query<{ id: string }>(`INSERT INTO departments (name) VALUES ('Eng') RETURNING id`)).rows[0]!.id;
  catId = (await owner.query<{ id: string }>(`SELECT id FROM asset_categories WHERE code = 'LAP'`)).rows[0]!.id;
  const u = await createUser(owner, { roleKey: 'it_admin' });
  userId = u.id;
  admin = await authenticatedClient(api, u);
  emp = await makeEmployee();
});
afterAll(async () => {
  await owner.end();
  await app.end();
});

describe('POST /employees/:id/status with exit handling', () => {
  it('resolves return_pending and lost in one request and leaves returned assets alone', async () => {
    const pending = await assign('PEND-1');
    const lost = await assign('LOST-1');
    const back = await assign('BACK-1');
    await returnAsset(owner, { assignmentId: back.assignmentId, receivedBy: userId });

    const res = await admin.post(`/api/employees/${emp}/status`).send({
      status: 'resigned', reason: 'left', version: await version(),
      resolutions: [
        { assignmentId: pending.assignmentId, action: 'return_pending' },
        { assignmentId: lost.assignmentId, action: 'lost', reason: 'Not found at exit' },
        { assignmentId: back.assignmentId, action: 'returned' },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('resigned');

    const p = await owner.query(
      `SELECT a.exit_flag, a.returned_at, s.status FROM asset_assignments a JOIN assets s ON s.id = a.asset_id WHERE a.id = $1`,
      [pending.assignmentId],
    );
    expect(p.rows[0]).toMatchObject({ exit_flag: 'return_pending', returned_at: null, status: 'assigned' });

    const l = await owner.query(
      `SELECT a.exit_flag, a.returned_at, s.status, s.status_reason, s.assigned_employee_id
         FROM asset_assignments a JOIN assets s ON s.id = a.asset_id WHERE a.id = $1`,
      [lost.assignmentId],
    );
    expect(l.rows[0]).toMatchObject({ exit_flag: 'lost', status: 'lost', status_reason: 'Not found at exit', assigned_employee_id: null });
    expect(l.rows[0].returned_at).not.toBeNull();
    const ret = await owner.query(`SELECT condition_at_return, resulting_status FROM asset_returns WHERE assignment_id = $1`, [lost.assignmentId]);
    expect(ret.rows[0]).toEqual({ condition_at_return: 'lost', resulting_status: 'lost' });
    expect((await owner.query(`SELECT 1 FROM asset_history WHERE asset_id = $1 AND to_status = 'lost'`, [lost.assetId])).rowCount).toBe(1);
    expect((await owner.query(`SELECT 1 FROM audit_logs WHERE record_id = $1 AND action = 'assignment.exit_lost'`, [lost.assetId])).rowCount).toBe(1);
  });

  it('returns 422 ASSETS_UNRESOLVED with tags and changes nothing when one asset is unresolved', async () => {
    const a = await assign('A-1');
    await assign('B-1');
    const res = await admin.post(`/api/employees/${emp}/status`).send({
      status: 'inactive', reason: 'x', version: await version(),
      resolutions: [{ assignmentId: a.assignmentId, action: 'return_pending' }],
    });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('ASSETS_UNRESOLVED');
    expect(res.body.error.details.assetTags).toEqual(['B-1']);
    expect(await empStatus()).toBe('active');
    const flags = await owner.query(`SELECT exit_flag FROM asset_assignments WHERE exit_flag IS NOT NULL`);
    expect(flags.rowCount).toBe(0);
  });

  it('requires a lost reason of 1-500 characters and rolls everything back', async () => {
    const a = await assign('A-1');
    const b = await assign('B-1');
    for (const reason of [undefined, '   ', 'r'.repeat(501)]) {
      const res = await admin.post(`/api/employees/${emp}/status`).send({
        status: 'inactive', reason: 'x', version: await version(),
        resolutions: [
          { assignmentId: a.assignmentId, action: 'return_pending' },
          { assignmentId: b.assignmentId, action: 'lost', reason },
        ],
      });
      expect(res.status).toBe(422);
    }
    expect(await empStatus()).toBe('active');
    expect((await owner.query(`SELECT 1 FROM asset_assignments WHERE exit_flag IS NOT NULL`)).rowCount).toBe(0);
    expect((await owner.query(`SELECT status FROM assets WHERE asset_tag = 'B-1'`)).rows[0].status).toBe('assigned');
  });

  it('accepts an employee with no open assets and still honours the PATCH alias', async () => {
    const res = await admin.post(`/api/employees/${emp}/status`).send({ status: 'inactive', version: await version() });
    expect(res.status).toBe(200);
    const back = await admin.patch(`/api/employees/${emp}/status`).send({ status: 'active', version: await version() });
    expect(back.status).toBe(200);
  });
});

describe('POST /assignments/:id/exit-flag', () => {
  it('flags return_pending and keeps the assignment open', async () => {
    const a = await assign('F-1');
    const res = await admin.post(`/api/assignments/${a.assignmentId}/exit-flag`).send({ action: 'return_pending' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ exitFlag: 'return_pending', returnedAt: null });
    expect((await owner.query(`SELECT status FROM assets WHERE id = $1`, [a.assetId])).rows[0].status).toBe('assigned');
  });

  it('marks lost with a reason, requires the reason, and rejects closed or unknown assignments', async () => {
    const a = await assign('F-2');
    const noReason = await admin.post(`/api/assignments/${a.assignmentId}/exit-flag`).send({ action: 'lost' });
    expect(noReason.status).toBe(422);
    const ok = await admin.post(`/api/assignments/${a.assignmentId}/exit-flag`).send({ action: 'lost', reason: 'gone' });
    expect(ok.status).toBe(200);
    expect(ok.body.exitFlag).toBe('lost');
    expect((await owner.query(`SELECT status FROM assets WHERE id = $1`, [a.assetId])).rows[0].status).toBe('lost');
    const again = await admin.post(`/api/assignments/${a.assignmentId}/exit-flag`).send({ action: 'return_pending' });
    expect(again.status).toBe(409);
    const missing = await admin.post(`/api/assignments/${randomUUID()}/exit-flag`).send({ action: 'return_pending' });
    expect(missing.status).toBe(404);
  });
});
