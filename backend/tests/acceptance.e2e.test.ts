import ExcelJS from 'exceljs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { COLUMNS } from '../src/modules/imports/template.js';
import { createTestApp } from './helpers/appFactory.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { ownerPool, truncateAndReseed } from './helpers/db.js';

// Task 21.1: end-to-end API acceptance. Requirements 18.1, 18.7, 18.8, 18.9.
const owner = ownerPool();
let app: Awaited<ReturnType<typeof createTestApp>>;
let admin: Awaited<ReturnType<typeof authenticatedClient>>;
let deptId: string;
let locId: string;
let lapId: string;
let vendorId: string;
let seq = 0;

beforeAll(async () => {
  app = await createTestApp();
});
beforeEach(async () => {
  await truncateAndReseed(owner);
  deptId = (await owner.query(`INSERT INTO departments (name) VALUES ('Eng') RETURNING id`)).rows[0].id;
  locId = (await owner.query(`INSERT INTO asset_locations (name, type) VALUES ('HQ', 'office') RETURNING id`)).rows[0].id;
  lapId = (await owner.query(`SELECT id FROM asset_categories WHERE code = 'LAP'`)).rows[0].id;
  vendorId = (await owner.query(`INSERT INTO vendors (name) VALUES ('Acme') RETURNING id`)).rows[0].id;
  admin = await authenticatedClient(app, await createUser(owner, { roleKey: 'super_admin' }));
});
afterAll(async () => {
  await owner.end();
});

const createEmployee = async (over: Record<string, unknown> = {}) => {
  seq += 1;
  const res = await admin.post('/api/employees').send({
    employeeCode: `E2E-${seq}`,
    fullName: `Person ${seq}`,
    workEmail: `e2e${seq}@example.test`,
    departmentId: deptId,
    designation: 'Engineer',
    locationId: locId,
    joiningDate: '2024-01-01',
    ...over,
  });
  expect(res.status).toBe(201);
  return res.body as { id: string; version: number; status: string };
};

const createPurchase = async (quantity: number) => {
  seq += 1;
  const res = await admin.post('/api/purchases').send({
    vendorId,
    categoryId: lapId,
    name: 'ThinkPad',
    quantity,
    unitCost: '1000.00',
    purchaseDate: '2024-02-01',
    invoiceNumber: `INV-${seq}`,
  });
  expect(res.status).toBe(201);
  return res.body as { id: string; assets: { id: string; assetTag: string; status: string }[] };
};

const auditActions = async (recordId: string): Promise<string[]> => {
  const res = await admin.get('/api/audit-logs').query({ recordId, pageSize: 100 });
  expect(res.status).toBe(200);
  return (res.body.data as { action: string }[]).map((r) => r.action).sort();
};
const assetStatus = async (id: string) =>
  (await owner.query(`SELECT status, assigned_employee_id FROM assets WHERE id = $1`, [id])).rows[0] as {
    status: string;
    assigned_employee_id: string | null;
  };

describe('end-to-end acceptance', () => {
  it('runs employee, purchase, assign, duplicate assign, return, reassign, report and audit', async () => {
    const empA = await createEmployee();
    const empB = await createEmployee();
    expect(empA.status).toBe('active');
    expect(await auditActions(empA.id)).toEqual(['employee.create']);

    const purchase = await createPurchase(2);
    const [a1, a2] = purchase.assets as [(typeof purchase.assets)[0], (typeof purchase.assets)[0]];
    expect(purchase.assets.map((a) => a.status)).toEqual(['available', 'available']);
    expect(await auditActions(purchase.id)).toEqual(['purchase.create']);
    expect(await auditActions(a1.id)).toEqual(['asset.create']);

    // Assign both to A: available -> assigned.
    const assign = await admin.post('/api/assignments').send({ employeeId: empA.id, assetIds: [a1.id, a2.id] });
    expect(assign.status).toBe(201);
    expect(assign.body.count).toBe(2);
    expect((await assetStatus(a1.id)).status).toBe('assigned');
    expect((await assetStatus(a1.id)).assigned_employee_id).toBe(empA.id);
    expect(await auditActions(a1.id)).toEqual(['asset.create', 'assignment.create']);

    // Duplicate assignment is rejected and changes nothing.
    const dup = await admin.post('/api/assignments').send({ employeeId: empB.id, assetIds: [a1.id] });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('ASSET_NOT_AVAILABLE');
    expect((await assetStatus(a1.id)).assigned_employee_id).toBe(empA.id);
    expect(await auditActions(a1.id)).toEqual(['asset.create', 'assignment.create']);
    const open = await owner.query(`SELECT 1 FROM asset_assignments WHERE asset_id = $1 AND returned_at IS NULL`, [a1.id]);
    expect(open.rowCount).toBe(1);

    // Return a1: assigned -> available.
    const asg1 = assign.body.assignments.find((x: { assetId: string }) => x.assetId === a1.id).id as string;
    const ret = await admin.post('/api/returns').send({ assignmentId: asg1, conditionAtReturn: 'good' });
    expect(ret.status).toBe(201);
    expect(ret.body.resultingStatus).toBe('available');
    expect(await assetStatus(a1.id)).toEqual({ status: 'available', assigned_employee_id: null });
    expect(await auditActions(a1.id)).toEqual(['asset.create', 'assignment.create', 'return.create']);

    // Returned asset can be assigned again (B); a2 is reassigned from A to B.
    expect((await admin.post('/api/assignments').send({ employeeId: empB.id, assetIds: [a1.id] })).status).toBe(201);
    const re = await admin
      .post('/api/reassignments')
      .send({ assetId: a2.id, newEmployeeId: empB.id, conditionAtReturn: 'good' });
    expect(re.status).toBe(201);
    expect(await assetStatus(a2.id)).toEqual({ status: 'assigned', assigned_employee_id: empB.id });
    expect(await auditActions(a2.id)).toEqual(['asset.create', 'assignment.create', 'assignment.reassign']);
    expect(await auditActions(a1.id)).toEqual([
      'asset.create',
      'assignment.create',
      'assignment.create',
      'return.create',
    ]);

    // Report export reflects the current state.
    const xl = await admin
      .get('/api/reports/complete-asset-inventory/export')
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(xl.status).toBe(200);
    expect(xl.headers['content-type']).toContain('spreadsheetml');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xl.body as never);
    const flat: string[] = [];
    wb.worksheets[0]!.eachRow((row) => row.eachCell((c) => flat.push(String(c.value))));
    expect(flat).toContain(a1.assetTag);
    expect(flat).toContain(a2.assetTag);

    // Audit log is queryable by action.
    const created = await admin.get('/api/audit-logs').query({ action: 'asset.create', recordId: a2.id });
    expect(created.body.total).toBe(1);
  });

  it('commits an import and records the import audit entry', async () => {
    const cols = COLUMNS.assets;
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Assets');
    ws.addRow(cols.map((c) => c.header));
    for (const serial of ['IMP-1', 'IMP-2']) {
      ws.addRow(cols.map((c) => ({ categoryCode: 'LAP', name: 'Imported', serialNumber: serial })[c.key as string] ?? ''));
    }
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const preview = await admin.post('/api/imports/assets/preview').attach('file', buf, 'assets.xlsx');
    expect(preview.status).toBe(201);
    expect(preview.body).toMatchObject({ totalRows: 2, validRows: 2, errorRows: 0 });

    const commit = await admin.post(`/api/imports/${preview.body.batchId}/commit`).send({ mode: 'all_or_nothing' });
    expect(commit.status).toBe(200);
    expect(commit.body.savedCount).toBe(2);
    const rows = (await owner.query(`SELECT status, serial_number FROM assets ORDER BY serial_number`)).rows;
    expect(rows).toEqual([
      { status: 'available', serial_number: 'IMP-1' },
      { status: 'available', serial_number: 'IMP-2' },
    ]);
    expect(await auditActions(preview.body.batchId)).toEqual(['asset.import']);
  });

  it('blocks resignation with unresolved assets and applies exit resolutions atomically', async () => {
    const emp = await createEmployee();
    const { assets } = await createPurchase(2);
    const [kept, lost] = assets as [(typeof assets)[0], (typeof assets)[0]];
    const assign = await admin.post('/api/assignments').send({ employeeId: emp.id, assetIds: [kept.id, lost.id] });
    expect(assign.status).toBe(201);
    const idOf = (assetId: string) =>
      assign.body.assignments.find((x: { assetId: string }) => x.assetId === assetId).id as string;

    const blocked = await admin
      .post(`/api/employees/${emp.id}/status`)
      .send({ status: 'resigned', reason: 'left', version: emp.version });
    expect(blocked.status).toBe(422);
    expect(blocked.body.error.code).toBe('ASSETS_UNRESOLVED');
    expect((await owner.query(`SELECT status FROM employees WHERE id = $1`, [emp.id])).rows[0].status).toBe('active');

    const done = await admin.post(`/api/employees/${emp.id}/status`).send({
      status: 'resigned',
      reason: 'left',
      version: emp.version,
      resolutions: [
        { assignmentId: idOf(kept.id), action: 'return_pending' },
        { assignmentId: idOf(lost.id), action: 'lost', reason: 'not returned' },
      ],
    });
    expect(done.status).toBe(200);
    expect(done.body.status).toBe('resigned');
    expect(await assetStatus(kept.id)).toEqual({ status: 'assigned', assigned_employee_id: emp.id });
    expect(await assetStatus(lost.id)).toEqual({ status: 'lost', assigned_employee_id: null });
    expect(
      (await owner.query(`SELECT exit_flag FROM asset_assignments WHERE id = $1`, [idOf(kept.id)])).rows[0].exit_flag,
    ).toBe('return_pending');
    expect(await auditActions(emp.id)).toEqual(['employee.create', 'employee.status.resigned']);
    expect(await auditActions(lost.id)).toContain('assignment.exit_lost');

    // A resigned employee cannot receive assets.
    const { assets: more } = await createPurchase(1);
    const rejected = await admin.post('/api/assignments').send({ employeeId: emp.id, assetIds: [more[0]!.id] });
    expect(rejected.status).toBe(422);
    expect(rejected.body.error.code).toBe('EMPLOYEE_NOT_ACTIVE');
  });

  it('never reuses an asset tag after the asset is retired', async () => {
    const first = (await createPurchase(1)).assets[0]!;
    const retire = await admin.post(`/api/assets/${first.id}/status`).send({ status: 'retired', reason: 'end of life' });
    expect(retire.status).toBe(200);
    expect(retire.body.status).toBe('retired');
    expect(await auditActions(first.id)).toEqual(['asset.create', 'asset.status_change']);

    const next = (await createPurchase(3)).assets;
    const tags = next.map((a) => a.assetTag);
    expect(tags).not.toContain(first.assetTag);
    expect(new Set([first.assetTag, ...tags]).size).toBe(4);
    // The retired asset keeps its tag.
    expect((await owner.query(`SELECT asset_tag FROM assets WHERE id = $1`, [first.id])).rows[0].asset_tag).toBe(
      first.assetTag,
    );
  });
});
