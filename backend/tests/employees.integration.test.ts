import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers/appFactory.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { ownerPool, truncateAndReseed } from './helpers/db.js';

// Task 5.3. Complements employees.test.ts (Requirements 2.2-2.6, 2.9, 18.1).
const owner = ownerPool();
let app: Awaited<ReturnType<typeof createTestApp>>;
let admin: Awaited<ReturnType<typeof authenticatedClient>>;
let deptId: string;
let dept2Id: string;
let locId: string;
let loc2Id: string;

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

const fieldsOf = (res: { body: { error: { details: { fields: Record<string, string> } } } }) =>
  Object.keys(res.body.error.details.fields);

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
  loc2Id = (
    await owner.query<{ id: string }>(`INSERT INTO asset_locations (name, type) VALUES ('Branch', 'office') RETURNING id`)
  ).rows[0]!.id;
  admin = await authenticatedClient(app, await createUser(owner, { roleKey: 'it_admin' }));
});
afterAll(async () => {
  await owner.end();
});

describe('employee creation', () => {
  it('stores optional fields, trims input and persists the row', async () => {
    const res = await admin
      .post('/api/employees')
      .send(body(1, { fullName: '  Padded Name  ', contactNumber: '+91 98', remarks: 'note' }));
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      fullName: 'Padded Name',
      contactNumber: '+91 98',
      remarks: 'note',
      joiningDate: '2024-01-15',
      exitDate: null,
      departmentId: deptId,
      locationId: locId,
    });
    const get = await admin.get(`/api/employees/${res.body.id}`);
    expect(get.status).toBe(200);
    expect(get.body.id).toBe(res.body.id);
    const row = await owner.query('SELECT 1 FROM employees WHERE id = $1', [res.body.id]);
    expect(row.rowCount).toBe(1);
  });

  it('accepts values at the maximum field lengths', async () => {
    const res = await admin.post('/api/employees').send(
      body(1, {
        employeeCode: 'C'.repeat(30),
        fullName: 'N'.repeat(150),
        designation: 'D'.repeat(100),
        contactNumber: '9'.repeat(20),
        remarks: 'R'.repeat(1000),
      }),
    );
    expect(res.status).toBe(201);
  });

  it('returns 404 for an unknown employee and 400 for a malformed id', async () => {
    const missing = await admin.get('/api/employees/00000000-0000-0000-0000-000000000000');
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('EMPLOYEE_NOT_FOUND');
    expect((await admin.get('/api/employees/not-a-uuid')).status).toBe(400);
  });

  it('forbids a viewer from creating employees but allows listing', async () => {
    const viewer = await authenticatedClient(app, await createUser(owner, { roleKey: 'viewer' }));
    expect((await viewer.post('/api/employees').send(body(1))).status).toBe(403);
    expect((await viewer.get('/api/employees')).status).toBe(200);
    expect((await owner.query('SELECT 1 FROM employees')).rowCount).toBe(0);
  });
});

describe('employee validation, per field', () => {
  const cases: [string, Record<string, unknown>][] = [
    ['employeeCode', { employeeCode: '' }],
    ['employeeCode', { employeeCode: 'C'.repeat(31) }],
    ['employeeCode', { employeeCode: '   ' }],
    ['employeeCode', { employeeCode: undefined }],
    ['fullName', { fullName: '' }],
    ['fullName', { fullName: 'N'.repeat(151) }],
    ['fullName', { fullName: undefined }],
    ['workEmail', { workEmail: 'not-an-email' }],
    ['workEmail', { workEmail: '' }],
    ['workEmail', { workEmail: `${'a'.repeat(250)}@x.io` }],
    ['workEmail', { workEmail: undefined }],
    ['departmentId', { departmentId: 'abc' }],
    ['departmentId', { departmentId: undefined }],
    ['departmentId', { departmentId: '00000000-0000-0000-0000-000000000000' }],
    ['designation', { designation: '' }],
    ['designation', { designation: 'D'.repeat(101) }],
    ['designation', { designation: undefined }],
    ['locationId', { locationId: 'abc' }],
    ['locationId', { locationId: undefined }],
    ['locationId', { locationId: '00000000-0000-0000-0000-000000000000' }],
    ['joiningDate', { joiningDate: '15-01-2024' }],
    ['joiningDate', { joiningDate: '2024-02-30' }],
    ['joiningDate', { joiningDate: undefined }],
    ['contactNumber', { contactNumber: '9'.repeat(21) }],
    ['remarks', { remarks: 'R'.repeat(1001) }],
    ['status', { status: 'retired' }],
    ['exitDate', { exitDate: '2024-01-14', status: 'resigned' }],
    ['exitDate', { exitDate: '2025-01-01' }], // exit date with active status
  ];

  it.each(cases)('rejects an invalid %s with 422 naming only that field (%#)', async (field, override) => {
    const res = await admin.post('/api/employees').send(body(1, override));
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(fieldsOf(res)).toEqual([field]);
    expect((await owner.query('SELECT 1 FROM employees')).rowCount).toBe(0);
  });

  it('rejects invalid edits with 422 and leaves the record unchanged', async () => {
    const e = (await admin.post('/api/employees').send(body(1))).body;
    const bad = await admin.patch(`/api/employees/${e.id}`).send({ version: 1, workEmail: 'bad', fullName: '' });
    expect(bad.status).toBe(422);
    expect(fieldsOf(bad).sort()).toEqual(['fullName', 'workEmail']);
    const missingVersion = await admin.patch(`/api/employees/${e.id}`).send({ fullName: 'X' });
    expect(missingVersion.status).toBe(422);
    expect(fieldsOf(missingVersion)).toEqual(['version']);
    const after = (await admin.get(`/api/employees/${e.id}`)).body;
    expect(after).toMatchObject({ fullName: 'Person 1', version: 1 });
  });
});

describe('employee duplicates', () => {
  it('reports the duplicated field and creates nothing', async () => {
    await admin.post('/api/employees').send(body(1));
    const code = await admin.post('/api/employees').send(body(2, { employeeCode: 'E1' }));
    expect(code.status).toBe(409);
    expect(code.body.error.code).toBe('DUPLICATE_VALUE');
    expect(fieldsOf(code)).toEqual(['employeeCode']);
    const mail = await admin.post('/api/employees').send(body(3, { workEmail: 'p1@example.test' }));
    expect(mail.status).toBe(409);
    expect(fieldsOf(mail)).toEqual(['workEmail']);
    expect((await owner.query('SELECT 1 FROM employees')).rowCount).toBe(1);
  });

  it('matches code and email regardless of case', async () => {
    await admin.post('/api/employees').send(body(1, { employeeCode: 'Abc-1', workEmail: 'Mixed.Case@Example.Test' }));
    const code = await admin.post('/api/employees').send(body(2, { employeeCode: 'aBC-1' }));
    expect(code.status).toBe(409);
    const mail = await admin.post('/api/employees').send(body(3, { workEmail: 'mixed.case@example.test' }));
    expect(mail.status).toBe(409);
  });

  it('allows an edit that keeps or re-cases its own code and email', async () => {
    const e = (await admin.post('/api/employees').send(body(1))).body;
    const res = await admin.patch(`/api/employees/${e.id}`).send({ version: 1, employeeCode: 'e1', workEmail: 'P1@example.test' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ employeeCode: 'e1', version: 2 });
  });

  it('rejects an edit that takes another employee\'s email', async () => {
    await admin.post('/api/employees').send(body(1));
    const other = (await admin.post('/api/employees').send(body(2))).body;
    const res = await admin.patch(`/api/employees/${other.id}`).send({ version: 1, workEmail: 'P1@EXAMPLE.TEST' });
    expect(res.status).toBe(409);
    expect(fieldsOf(res)).toEqual(['workEmail']);
  });
});

describe('employee search and filter', () => {
  beforeEach(async () => {
    await admin.post('/api/employees').send(body(1, { fullName: 'Alice Smith' }));
    await admin.post('/api/employees').send(body(2, { fullName: 'Bob Jones', departmentId: dept2Id, locationId: loc2Id }));
    await admin.post('/api/employees').send(body(3, { fullName: 'Carol Smithers', locationId: loc2Id }));
    await admin.post('/api/employees').send(body(4, { fullName: '100% Real_Name', departmentId: dept2Id }));
  });
  const names = (res: { body: { data: { fullName: string }[] } }) => res.body.data.map((e) => e.fullName);

  it('searches case-insensitively by name or employee code', async () => {
    expect(names(await admin.get('/api/employees').query({ q: 'alice' }))).toEqual(['Alice Smith']);
    expect((await admin.get('/api/employees').query({ q: 'e3' })).body.data[0].fullName).toBe('Carol Smithers');
    expect((await admin.get('/api/employees').query({ q: 'nobody' })).body).toMatchObject({ data: [], total: 0 });
  });

  it('treats % and _ in the search text literally', async () => {
    expect(names(await admin.get('/api/employees').query({ q: '%' }))).toEqual(['100% Real_Name']);
    expect(names(await admin.get('/api/employees').query({ q: 'l_n' }))).toEqual(['100% Real_Name']);
    expect(names(await admin.get('/api/employees').query({ q: 'lxn' }))).toEqual([]);
  });

  it('filters by department, location and status, and combines them', async () => {
    expect((await admin.get('/api/employees').query({ departmentId: dept2Id })).body.total).toBe(2);
    expect((await admin.get('/api/employees').query({ locationId: loc2Id })).body.total).toBe(2);
    const both = await admin.get('/api/employees').query({ departmentId: dept2Id, locationId: loc2Id });
    expect(names(both)).toEqual(['Bob Jones']);
    const combined = await admin.get('/api/employees').query({ departmentId: deptId, q: 'smith' });
    expect(combined.body.total).toBe(2);

    const e = (await admin.get('/api/employees').query({ q: 'e2' })).body.data[0];
    await admin.patch(`/api/employees/${e.id}/status`).send({ version: 1, status: 'inactive' });
    expect(names(await admin.get('/api/employees').query({ status: 'inactive' }))).toEqual(['Bob Jones']);
    expect((await admin.get('/api/employees').query({ status: 'active' })).body.total).toBe(3);
  });

  it('rejects malformed filters with 400', async () => {
    expect((await admin.get('/api/employees').query({ departmentId: 'x' })).status).toBe(400);
    expect((await admin.get('/api/employees').query({ status: 'gone' })).status).toBe(400);
  });

  it('sorts by whitelisted fields and rejects others', async () => {
    const desc = await admin.get('/api/employees').query({ sort: 'fullName:desc' });
    expect(names(desc)[0]).toBe('Carol Smithers');
    const bad = await admin.get('/api/employees').query({ sort: 'password:asc' });
    // Requirement 17.2: a non-whitelisted sort falls back to the default sort (only asset lists are strict).
    expect(bad.status).toBe(200);
    expect(names(bad)).toEqual(names(await admin.get('/api/employees')));
  });
});

describe('employee pagination limits', () => {
  beforeEach(async () => {
    // Bulk insert as owner: 205 rows are enough to see default and max page sizes.
    await owner.query(
      `INSERT INTO employees (employee_code, full_name, work_email, department_id, designation, location_id, joining_date)
       SELECT 'B' || g, 'Bulk ' || lpad(g::text, 4, '0'), 'bulk' || g || '@example.test', $1, 'Eng', $2, '2024-01-01'
         FROM generate_series(1, 205) g`,
      [deptId, locId],
    );
  });

  it('defaults to page 1 with 25 rows', async () => {
    const res = await admin.get('/api/employees');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ page: 1, pageSize: 25, total: 205 });
    expect(res.body.data).toHaveLength(25);
  });

  it('accepts the maximum page size of 200', async () => {
    const res = await admin.get('/api/employees').query({ pageSize: 200 });
    expect(res.status).toBe(200);
    expect(res.body.pageSize).toBe(200);
    expect(res.body.data).toHaveLength(200);
    const last = await admin.get('/api/employees').query({ pageSize: 200, page: 2 });
    expect(last.body.data).toHaveLength(5);
  });

  it('rejects a page size of 201 and other invalid paging values with 400', async () => {
    for (const q of [{ pageSize: 201 }, { pageSize: 0 }, { pageSize: -1 }, { pageSize: 'abc' }, { page: 0 }]) {
      const res = await admin.get('/api/employees').query(q);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('returns an empty data array past the last page and does not repeat rows across pages', async () => {
    const beyond = await admin.get('/api/employees').query({ page: 99 });
    expect(beyond.status).toBe(200);
    expect(beyond.body).toMatchObject({ data: [], total: 205 });
    const ids = new Set<string>();
    for (const page of [1, 2, 3]) {
      const r = await admin.get('/api/employees').query({ page, pageSize: 100 });
      for (const e of r.body.data as { id: string }[]) ids.add(e.id);
    }
    expect(ids.size).toBe(205);
  });
});

describe('employee delete rejection', () => {
  it('returns 409 EMPLOYEE_DELETE_NOT_ALLOWED, keeps the row and writes no audit entry', async () => {
    const e = (await admin.post('/api/employees').send(body(1))).body;
    const before = (await owner.query(`SELECT 1 FROM audit_logs WHERE record_id = $1`, [e.id])).rowCount;
    const del = await admin.delete(`/api/employees/${e.id}`);
    expect(del.status).toBe(409);
    expect(del.body.error.code).toBe('EMPLOYEE_DELETE_NOT_ALLOWED');
    expect((await owner.query('SELECT 1 FROM employees WHERE id = $1', [e.id])).rowCount).toBe(1);
    expect((await owner.query(`SELECT 1 FROM audit_logs WHERE record_id = $1`, [e.id])).rowCount).toBe(before);
  });

  it('rejects delete for a resigned employee too, and for a viewer with 403', async () => {
    const e = (await admin.post('/api/employees').send(body(1))).body;
    await admin.patch(`/api/employees/${e.id}/status`).send({ version: 1, status: 'resigned', exitDate: '2025-01-01' });
    expect((await admin.delete(`/api/employees/${e.id}`)).status).toBe(409);
    const viewer = await authenticatedClient(app, await createUser(owner, { roleKey: 'viewer' }));
    expect((await viewer.delete(`/api/employees/${e.id}`)).status).toBe(403);
    expect((await owner.query('SELECT 1 FROM employees WHERE id = $1', [e.id])).rowCount).toBe(1);
  });
});
