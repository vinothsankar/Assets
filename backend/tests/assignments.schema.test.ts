import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers/appFactory.js';
import { createAssignedAsset, returnAsset } from './helpers/assignments.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { appPool, ownerPool, truncateAndReseed } from './helpers/db.js';

// Task 9.1 (Requirements 4.4, 5.2, 6.5, 8.1, 11.7): Phase 2 schema invariants and the employee
// assignment views that read it.
const owner = ownerPool();
const app = appPool();
let api: Awaited<ReturnType<typeof createTestApp>>;
let admin: Awaited<ReturnType<typeof authenticatedClient>>;
let userId: string;
let deptId: string;
let catId: string;

async function makeEmployee(): Promise<string> {
  const r = await owner.query<{ id: string }>(
    `INSERT INTO employees (employee_code, full_name, work_email, department_id)
     VALUES ($1, 'Emp', $2, $3) RETURNING id`,
    [`E-${randomUUID()}`, `${randomUUID()}@example.test`, deptId],
  );
  return r.rows[0]!.id;
}
async function makeAsset(): Promise<string> {
  const r = await owner.query<{ id: string }>(
    `INSERT INTO assets (asset_tag, category_id, name, condition) VALUES ($1, $2, 'A', 'good') RETURNING id`,
    [`T-${randomUUID()}`, catId],
  );
  return r.rows[0]!.id;
}
const insertAssignment = (assetId: string, employeeId: string, extra = '') =>
  owner.query(
    `INSERT INTO asset_assignments (batch_id, asset_id, employee_id, assignment_date, assigned_by, condition_at_assignment${extra ? ', ' + extra.split('=')[0] : ''})
     VALUES ($1, $2, $3, current_date, $4, 'good'${extra ? ', ' + extra.split('=')[1] : ''})`,
    [randomUUID(), assetId, employeeId, userId],
  );

/** Opens an assignment and marks the asset assigned in one transaction. */
async function openAssignment(assetId: string, employeeId: string): Promise<void> {
  const c = await owner.connect();
  try {
    await c.query('BEGIN');
    await c.query(`INSERT INTO asset_assignments (batch_id, asset_id, employee_id, assignment_date, assigned_by, condition_at_assignment)
       VALUES ($1, $2, $3, current_date, $4, 'good')`, [randomUUID(), assetId, employeeId, userId]);
    await c.query(`UPDATE assets SET status = 'assigned', assigned_employee_id = $2 WHERE id = $1`, [assetId, employeeId]);
    await c.query('COMMIT');
  } catch (err) {
    await c.query('ROLLBACK');
    throw err;
  } finally {
    c.release();
  }
}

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
});
afterAll(async () => {
  await owner.end();
  await app.end();
});

describe('assignment schema', () => {
  it('allows only one open assignment per asset but any number of closed ones', async () => {
    const emp = await makeEmployee();
    const asset = await makeAsset();
    await insertAssignment(asset, emp, `returned_at=now() + interval '1 second'`);
    await insertAssignment(asset, emp, `returned_at=now() + interval '2 seconds'`);
    await openAssignment(asset, emp);
    await expect(openAssignment(asset, emp)).rejects.toMatchObject({ constraint: 'asg_one_active_per_asset' });
  });

  it('enforces exit_flag, acknowledgement and return-time checks', async () => {
    const emp = await makeEmployee();
    await expect(insertAssignment(await makeAsset(), emp, `exit_flag='lost'`)).rejects.toMatchObject({
      constraint: 'asg_lost_is_closed',
    });
    await expect(insertAssignment(await makeAsset(), emp, `acknowledgement_type='typed'`)).rejects.toMatchObject({
      constraint: 'asg_acknowledgement_complete',
    });
    await expect(insertAssignment(await makeAsset(), emp, `returned_at=now() - interval '1 day'`)).rejects.toMatchObject({
      constraint: 'asg_returned_after_assigned',
    });
  });

  it('rejects a second return for the same assignment', async () => {
    const emp = await makeEmployee();
    const { assignmentId } = await createAssignedAsset(owner, { categoryId: catId, employeeId: emp, assignedBy: userId });
    await returnAsset(owner, { assignmentId, receivedBy: userId });
    await expect(
      owner.query(
        `INSERT INTO asset_returns (assignment_id, asset_id, employee_id, returned_on, received_by, condition_at_return, resulting_status)
         SELECT id, asset_id, employee_id, current_date, $2, 'good', 'available' FROM asset_assignments WHERE id = $1`,
        [assignmentId, userId],
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('checks assets.assigned_employee_id against the open assignment at commit', async () => {
    const emp = await makeEmployee();
    const asset = await makeAsset();
    // assets updated, no assignment
    await expect(
      owner.query(`UPDATE assets SET status = 'assigned', assigned_employee_id = $2 WHERE id = $1`, [asset, emp]),
    ).rejects.toMatchObject({ code: '23514' });
    // assignment inserted, assets not updated
    await expect(insertAssignment(asset, emp)).rejects.toMatchObject({ code: '23514' });
    // both in one transaction commits
    await openAssignment(asset, emp);
    // closing the assignment without freeing the asset is rejected, with another employee too
    await expect(owner.query(`UPDATE asset_assignments SET returned_at = now() WHERE asset_id = $1`, [asset])).rejects.toMatchObject({
      code: '23514',
    });
    const other = await makeEmployee();
    await expect(
      owner.query(`UPDATE assets SET assigned_employee_id = $2 WHERE id = $1`, [asset, other]),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('never deletes assignments or returns, for the app role or the owner', async () => {
    const emp = await makeEmployee();
    const { assignmentId } = await createAssignedAsset(owner, { categoryId: catId, employeeId: emp, assignedBy: userId });
    await returnAsset(owner, { assignmentId, receivedBy: userId });
    await expect(app.query('DELETE FROM asset_assignments')).rejects.toThrow(/permission denied/);
    await expect(app.query('DELETE FROM asset_returns')).rejects.toThrow(/permission denied/);
    await expect(owner.query('DELETE FROM asset_assignments')).rejects.toMatchObject({ code: '42501' });
    await expect(owner.query('DELETE FROM asset_returns')).rejects.toMatchObject({ code: '42501' });
    await app.query(`UPDATE asset_assignments SET remarks = 'ok' WHERE id = $1`, [assignmentId]);
  });

  it('allows one open reservation and one open maintenance record per asset', async () => {
    const asset = await makeAsset();
    const reserve = () => owner.query(`INSERT INTO asset_reservations (asset_id, reserved_by) VALUES ($1, $2)`, [asset, userId]);
    await reserve();
    await expect(reserve()).rejects.toMatchObject({ constraint: 'res_one_open_per_asset' });
    const repair = () => owner.query(`INSERT INTO asset_maintenance (asset_id, source, issue) VALUES ($1, 'manual', 'x')`, [asset]);
    await repair();
    await expect(repair()).rejects.toMatchObject({ constraint: 'maint_one_open_per_asset' });
  });

  it('requires a document to belong to an asset or a purchase', async () => {
    const file = await owner.query<{ id: string }>(
      `INSERT INTO stored_files (storage_key, driver, original_name, mime_type, size_bytes, sha256)
       VALUES ($1, 'local', 'a.pdf', 'application/pdf', 1, 'x') RETURNING id`,
      [randomUUID()],
    );
    await expect(
      owner.query(`INSERT INTO asset_documents (doc_type, file_id) VALUES ('invoice', $1)`, [file.rows[0]!.id]),
    ).rejects.toMatchObject({ constraint: 'docs_has_owner' });
  });
});

describe('employee assignment views and exit flow', () => {
  it('lists open assets and full assignment history, newest first', async () => {
    const emp = await makeEmployee();
    const old = await createAssignedAsset(owner, {
      categoryId: catId, employeeId: emp, assignedBy: userId, assetTag: 'OLD-1', assignedAt: '2024-01-01T10:00:00Z',
    });
    await returnAsset(owner, { assignmentId: old.assignmentId, receivedBy: userId });
    await createAssignedAsset(owner, {
      categoryId: catId, employeeId: emp, assignedBy: userId, assetTag: 'NEW-1', assignedAt: '2024-02-01T10:00:00Z',
    });
    const open = await admin.get(`/api/employees/${emp}/assets`);
    expect(open.status).toBe(200);
    expect(open.body.data).toHaveLength(1);
    expect(open.body.data[0]).toMatchObject({ assetTag: 'NEW-1', returnedAt: null, exitFlag: null, assignmentDate: '2024-02-01' });
    const all = await admin.get(`/api/employees/${emp}/assignments`);
    expect(all.body.data.map((a: { assetTag: string }) => a.assetTag)).toEqual(['NEW-1', 'OLD-1']);
    expect(all.body.data[1].returnedAt).not.toBeNull();
  });

  it('blocks leaving with unresolved assets, then flags them return_pending', async () => {
    const emp = await makeEmployee();
    const { assignmentId } = await createAssignedAsset(owner, {
      categoryId: catId, employeeId: emp, assignedBy: userId, assetTag: 'KEEP-1',
    });
    const version = (await owner.query<{ version: number }>('SELECT version FROM employees WHERE id = $1', [emp])).rows[0]!.version;
    const blocked = await admin.patch(`/api/employees/${emp}/status`).send({ status: 'resigned', reason: 'left', version });
    expect(blocked.status).toBe(422);
    expect(blocked.body.error.code).toBe('ASSETS_UNRESOLVED');
    expect(blocked.body.error.details.assetTags).toEqual(['KEEP-1']);

    const stray = await admin.patch(`/api/employees/${emp}/status`).send({
      status: 'resigned', reason: 'left', version,
      dispositions: [{ assignmentId: randomUUID(), action: 'return_pending' }],
    });
    expect(stray.status).toBe(422);

    const ok = await admin.patch(`/api/employees/${emp}/status`).send({
      status: 'resigned', reason: 'left', version,
      dispositions: [{ assignmentId, action: 'return_pending' }],
    });
    expect(ok.status).toBe(200);
    const flagged = await owner.query(`SELECT exit_flag, exit_flag_by FROM asset_assignments WHERE id = $1`, [assignmentId]);
    expect(flagged.rows[0]).toEqual({ exit_flag: 'return_pending', exit_flag_by: userId });
    const open = await admin.get(`/api/employees/${emp}/assets`);
    expect(open.body.data[0].exitFlag).toBe('return_pending');
  });
});
