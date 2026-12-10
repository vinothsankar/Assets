import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers/appFactory.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { ownerPool, truncateAndReseed } from './helpers/db.js';

const owner = ownerPool();
let app: Awaited<ReturnType<typeof createTestApp>>;
let admin: Awaited<ReturnType<typeof authenticatedClient>>;
let deptId: string;
let dept2Id: string;
let locId: string;

const body = (n: number, extra: Record<string, unknown> = {}) => ({
  employeeCode: `E${n}`,
  fullName: `Person ${n}`,
  workEmail: `p${n}@example.test`,
  departmentId: deptId,
  designation: 'Engineer',
  locationId: locId,
  joiningDate: '2024-01-15',
  ...extra,
});

beforeAll(async () => {
  app = await createTestApp();
});
beforeEach(async () => {
  await truncateAndReseed(owner);
  deptId = (await owner.query<{ id: string }>(`INSERT INTO departments (name) VALUES ('Eng') RETURNING id`)).rows[0]!.id;
  dept2Id = (await owner.query<{ id: string }>(`INSERT INTO departments (name) VALUES ('Ops') RETURNING id`)).rows[0]!.id;
  locId = (
    await owner.query<{ id: string }>(`INSERT INTO asset_locations (name, type) VALUES ('HQ', 'office') RETURNING id`)
  ).rows[0]!.id;
  admin = await authenticatedClient(app, await createUser(owner, { roleKey: 'it_admin' }));
});
afterAll(async () => {
  await owner.end();
});

describe('employees API', () => {
  it('creates an employee, audits it, and serves lookups', async () => {
    const res = await admin.post('/api/employees').send(body(1, { contactNumber: '123' }));
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ employeeCode: 'E1', status: 'active', version: 1, department: 'Eng', location: 'HQ' });
    const audit = await owner.query(`SELECT 1 FROM audit_logs WHERE action = 'employee.create' AND record_id = $1`, [res.body.id]);
    expect(audit.rowCount).toBe(1);
    const depts = (await admin.get('/api/departments')).body.data as { name: string }[];
    expect(depts.map((d) => d.name)).toEqual(expect.arrayContaining(['Eng', 'Ops']));
    const locs = (await admin.get('/api/locations')).body.data as { name: string }[];
    expect(locs.map((l) => l.name)).toContain('HQ');
  });

  it('returns 422 with per-field errors', async () => {
    const res = await admin
      .post('/api/employees')
      .send(body(1, { employeeCode: '', workEmail: 'nope', joiningDate: '2024-02-31', remarks: 'x'.repeat(1001), designation: undefined }));
    expect(res.status).toBe(422);
    expect(Object.keys(res.body.error.details.fields).sort()).toEqual(
      ['designation', 'employeeCode', 'joiningDate', 'remarks', 'workEmail'],
    );
    expect((await owner.query('SELECT 1 FROM employees')).rowCount).toBe(0);
    const early = await admin.post('/api/employees').send(body(2, { status: 'resigned', exitDate: '2023-01-01' }));
    expect(early.status).toBe(422);
    expect(early.body.error.details.fields.exitDate).toBeDefined();
  });

  it('rejects duplicate code or email case-insensitively with 409', async () => {
    await admin.post('/api/employees').send(body(1));
    const dupCode = await admin.post('/api/employees').send(body(2, { employeeCode: 'e1' }));
    expect(dupCode.status).toBe(409);
    const dupMail = await admin.post('/api/employees').send(body(3, { workEmail: 'P1@EXAMPLE.TEST' }));
    expect(dupMail.status).toBe(409);
    const other = (await admin.post('/api/employees').send(body(4))).body;
    const edit = await admin.patch(`/api/employees/${other.id}`).send({ version: 1, employeeCode: 'E1' });
    expect(edit.status).toBe(409);
  });

  it('enforces optimistic locking on edit', async () => {
    const e = (await admin.post('/api/employees').send(body(1))).body;
    const ok = await admin.patch(`/api/employees/${e.id}`).send({ version: 1, fullName: 'New Name' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ fullName: 'New Name', version: 2 });
    const stale = await admin.patch(`/api/employees/${e.id}`).send({ version: 1, fullName: 'Stale' });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');
  });

  it('searches, filters and paginates', async () => {
    await admin.post('/api/employees').send(body(1, { fullName: 'Alice Smith' }));
    await admin.post('/api/employees').send(body(2, { fullName: 'Bob Jones', departmentId: dept2Id }));
    await admin.post('/api/employees').send(body(3, { fullName: 'Carol Smithers' }));
    const byName = await admin.get('/api/employees').query({ q: 'SMITH' });
    expect(byName.body.data.map((e: { fullName: string }) => e.fullName)).toEqual(['Alice Smith', 'Carol Smithers']);
    expect((await admin.get('/api/employees').query({ q: 'e2' })).body.total).toBe(1);
    const filtered = await admin.get('/api/employees').query({ departmentId: dept2Id, locationId: locId });
    expect(filtered.body.total).toBe(1);
    const page = await admin.get('/api/employees').query({ pageSize: 2, page: 2 });
    expect(page.body).toMatchObject({ page: 2, pageSize: 2, total: 3 });
    expect(page.body.data).toHaveLength(1);
    expect((await admin.get('/api/employees')).body.pageSize).toBe(25);
    expect((await admin.get('/api/employees').query({ pageSize: 201 })).status).toBe(400);
  });

  it('rejects delete, deactivates, and returns empty assignment lists', async () => {
    const e = (await admin.post('/api/employees').send(body(1))).body;
    const del = await admin.delete(`/api/employees/${e.id}`);
    expect(del.status).toBe(409);
    expect(del.body.error.code).toBe('EMPLOYEE_DELETE_NOT_ALLOWED');
    const off = await admin.patch(`/api/employees/${e.id}/status`).send({ version: 1, status: 'resigned', exitDate: '2025-01-01' });
    expect(off.status).toBe(200);
    expect(off.body).toMatchObject({ status: 'resigned', exitDate: '2025-01-01', version: 2 });
    expect((await admin.get(`/api/employees/${e.id}/assets`)).body.data).toEqual([]);
    expect((await admin.get(`/api/employees/${e.id}/assignments`)).body.data).toEqual([]);
    expect((await admin.post(`/api/employees/${e.id}/photo`)).status).toBe(422);
  });
});
