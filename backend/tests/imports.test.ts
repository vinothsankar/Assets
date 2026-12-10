import ExcelJS from 'exceljs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { COLUMNS, type ImportKind } from '../src/modules/imports/template.js';
import { createTestApp } from './helpers/appFactory.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { ownerPool, truncateAndReseed } from './helpers/db.js';

// Task 14.1 (Requirements 9.7-9.14, 2.16).
const owner = ownerPool();
let app: Awaited<ReturnType<typeof createTestApp>>;
let admin: Awaited<ReturnType<typeof authenticatedClient>>;
let viewer: Awaited<ReturnType<typeof authenticatedClient>>;
let adminId: string;

type Row = Record<string, string>;

async function xlsx(kind: ImportKind, rows: Row[], opts: { headers?: string[] } = {}): Promise<Buffer> {
  const cols = COLUMNS[kind];
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(kind === 'assets' ? 'Assets' : 'Employees');
  ws.addRow(opts.headers ?? cols.map((c) => c.header));
  for (const r of rows) ws.addRow(cols.map((c) => r[c.key] ?? ''));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

const upload = (client: typeof admin, kind: ImportKind, buf: Buffer, name = 'data.xlsx') =>
  client.post(`/api/imports/${kind}/preview`).attach('file', buf, name);

const asset = (over: Row = {}): Row => ({ categoryCode: 'LAP', name: 'ThinkPad', ...over });
const count = async (t: string) => Number((await owner.query(`SELECT count(*) FROM ${t}`)).rows[0].count);
const counter = async (code: string) =>
  Number(
    (await owner.query(
      `SELECT c.last_value FROM asset_id_counters c JOIN asset_categories k ON k.id = c.category_id WHERE k.code = $1`,
      [code],
    )).rows[0].last_value,
  );

beforeAll(async () => {
  app = await createTestApp();
});
beforeEach(async () => {
  await truncateAndReseed(owner);
  const a = await createUser(owner, { roleKey: 'it_admin' });
  adminId = a.id;
  admin = await authenticatedClient(app, a);
  viewer = await authenticatedClient(app, await createUser(owner, { roleKey: 'viewer' }));
});
afterAll(async () => {
  await owner.end();
});

describe('template', () => {
  it('serves an xlsx with dropdowns, a sample row and an instructions sheet', async () => {
    const res = await admin.get('/api/imports/assets/template').buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('spreadsheetml');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.body as any);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Assets', 'Instructions', 'Lists']);
    const ws = wb.getWorksheet('Assets')!;
    expect(ws.getRow(1).getCell(1).value).toBe('Category Code');
    expect(ws.getRow(2).getCell(1).value).toBe('LAP');
    const cond = COLUMNS.assets.findIndex((c) => c.key === 'condition') + 1;
    expect(ws.getCell(2, cond).dataValidation).toMatchObject({ type: 'list', formulae: ['"new,good,fair,damaged"'] });
    expect(ws.getCell(2, 1).dataValidation.type).toBe('list');
  });

  it('rejects unknown kinds and users without the import permission', async () => {
    expect((await admin.get('/api/imports/vendors/template')).status).toBe(400);
    expect((await viewer.get('/api/imports/assets/template')).status).toBe(403);
    expect((await viewer.get('/api/imports/employees/template')).status).toBe(403);
  });
});

describe('preview', () => {
  it('stores only a batch row with a 1 hour expiry and changes nothing else', async () => {
    const before = { assets: await count('assets'), lap: await counter('LAP') };
    const res = await upload(admin, 'assets', await xlsx('assets', [asset({ serialNumber: 'A1' }), asset({ name: '' })]));
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ totalRows: 2, validRows: 1, errorRows: 1 });
    expect(res.body.errors).toEqual([{ row: 3, column: 'Name', reason: 'Name is required' }]);
    expect(await count('assets')).toBe(before.assets);
    expect(await counter('LAP')).toBe(before.lap);
    const b = (await owner.query(`SELECT status, expires_at - created_at AS ttl FROM import_batches`)).rows;
    expect(b).toHaveLength(1);
    expect(b[0].status).toBe('previewed');
    expect(b[0].ttl.hours).toBe(1);
  });

  it('flags duplicate serials in the file (later row) and against the database, case-insensitively', async () => {
    await owner.query(
      `INSERT INTO assets (asset_tag, category_id, name, serial_number, condition)
       SELECT 'LAP-9000', id, 'x', 'DB-1', 'new' FROM asset_categories WHERE code = 'LAP'`,
    );
    const res = await upload(
      admin,
      'assets',
      await xlsx('assets', [
        asset({ serialNumber: 'Abc' }),
        asset({ serialNumber: 'ABC' }),
        asset({ serialNumber: 'db-1' }),
      ]),
    );
    expect(res.body.errors).toEqual([
      { row: 3, column: 'Serial Number', reason: 'Duplicate serial number: also used on row 2' },
      { row: 4, column: 'Serial Number', reason: 'An asset with this serial number already exists' },
    ]);
  });

  it('reports row, column and reason for unknown references and bad values', async () => {
    const res = await upload(
      admin,
      'assets',
      await xlsx('assets', [
        asset({ categoryCode: 'ZZZ', condition: 'broken' }),
        asset({ officeLocation: 'Nowhere', warrantyStart: '2024-13-45' }),
        asset({ warrantyStart: '2024-05-01', warrantyExpiry: '2024-01-01' }),
      ]),
    );
    const cols = res.body.errors.map((e: { row: number; column: string }) => `${e.row}:${e.column}`);
    expect(cols).toEqual(
      expect.arrayContaining(['2:Category Code', '2:Condition', '3:Office Location', '3:Warranty Start', '4:Warranty Expiry']),
    );
    expect(res.body.validRows).toBe(0);
  });

  it('rejects non-xlsx files, wrong headers, oversize files and too many rows with specific messages', async () => {
    const csv = await upload(admin, 'assets', Buffer.from('a,b\n1,2'), 'data.csv');
    expect(csv.status).toBe(422);
    expect(csv.body.error).toMatchObject({ code: 'INVALID_FILE_TYPE', message: 'Only .xlsx files are accepted' });
    const fake = await upload(admin, 'assets', Buffer.from('not a zip'), 'data.xlsx');
    expect(fake.body.error.code).toBe('INVALID_FILE_TYPE');

    const wrong = await upload(admin, 'assets', await xlsx('assets', [], { headers: ['Foo', 'Bar'] }));
    expect(wrong.status).toBe(422);
    expect(wrong.body.error.code).toBe('INVALID_TEMPLATE');

    const big = await upload(admin, 'assets', Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(5 * 1024 * 1024 + 10)]));
    expect(big.status).toBe(413);
    expect(big.body.error).toMatchObject({ code: 'FILE_TOO_LARGE', message: 'The file exceeds the 5 MB limit' });

    const many = await upload(admin, 'assets', await xlsx('assets', Array.from({ length: 5001 }, () => asset())));
    expect(many.status).toBe(422);
    expect(many.body.error.code).toBe('TOO_MANY_ROWS');
    expect(many.body.error.message).toContain('5000');
    const ok = await upload(admin, 'assets', await xlsx('assets', Array.from({ length: 5000 }, () => asset())));
    expect(ok.status).toBe(201);
  }, 120_000);

  it('requires the import permission', async () => {
    expect((await upload(viewer, 'assets', await xlsx('assets', [asset()]))).status).toBe(403);
  });
});

describe('commit assets', () => {
  const preview = async (rows: Row[]) => (await upload(admin, 'assets', await xlsx('assets', rows))).body.batchId as string;

  it('all_or_nothing saves everything with tags, imported history and audit', async () => {
    const id = await preview([
      asset({ serialNumber: 'S1', condition: 'good' }),
      asset({ categoryCode: 'MOU', name: 'Mouse' }),
      asset({ serialNumber: 'S2' }),
    ]);
    const res = await admin.post(`/api/imports/${id}/commit`).send({ mode: 'all_or_nothing' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ savedCount: 3, skippedCount: 0, skipped: [] });
    const tags = (await owner.query(`SELECT asset_tag FROM assets ORDER BY asset_tag`)).rows.map((r) => r.asset_tag);
    expect(tags).toEqual(['LAP-0001', 'LAP-0002', 'MOU-0001']);
    expect((await owner.query(`SELECT status, created_by FROM assets WHERE asset_tag = 'LAP-0001'`)).rows[0]).toEqual({
      status: 'available',
      created_by: adminId,
    });
    expect((await owner.query(`SELECT 1 FROM asset_history WHERE event_type = 'imported'`)).rowCount).toBe(3);
    expect((await owner.query(`SELECT 1 FROM audit_logs WHERE action = 'asset.create'`)).rowCount).toBe(3);
    expect((await owner.query(`SELECT 1 FROM audit_logs WHERE action = 'asset.import'`)).rowCount).toBe(1);
  });

  it('rejects a second commit with 409 ALREADY_COMMITTED', async () => {
    const id = await preview([asset()]);
    expect((await admin.post(`/api/imports/${id}/commit`).send({ mode: 'valid_only' })).status).toBe(200);
    const again = await admin.post(`/api/imports/${id}/commit`).send({ mode: 'valid_only' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('ALREADY_COMMITTED');
    expect(await count('assets')).toBe(1);
  });

  it('returns 410 BATCH_EXPIRED after the hour has passed', async () => {
    const id = await preview([asset()]);
    await owner.query(`UPDATE import_batches SET expires_at = now() - interval '1 second'`);
    const res = await admin.post(`/api/imports/${id}/commit`).send({ mode: 'valid_only' });
    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('BATCH_EXPIRED');
    expect(await count('assets')).toBe(0);
  });

  it('all_or_nothing rejects when any row has errors and leaves the batch available', async () => {
    const id = await preview([asset(), asset({ name: '' })]);
    const res = await admin.post(`/api/imports/${id}/commit`).send({ mode: 'all_or_nothing' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('IMPORT_HAS_ERRORS');
    expect(await count('assets')).toBe(0);
    expect(await counter('LAP')).toBe(0);
    expect((await owner.query(`SELECT status FROM import_batches`)).rows[0].status).toBe('previewed');
    const ok = await admin.post(`/api/imports/${id}/commit`).send({ mode: 'valid_only' });
    expect(ok.status).toBe(200);
    expect(ok.body.savedCount).toBe(1);
  });

  it('valid_only saves error-free rows and reports skipped rows with their reasons', async () => {
    const id = await preview([
      asset({ serialNumber: 'X' }),
      asset({ serialNumber: 'x' }),
      asset({ name: 'Ok' }),
      asset({ categoryCode: 'NOPE' }),
    ]);
    const res = await admin.post(`/api/imports/${id}/commit`).send({ mode: 'valid_only' });
    expect(res.status).toBe(200);
    expect(res.body.savedCount).toBe(2);
    expect(res.body.skippedCount).toBe(2);
    expect(res.body.skipped.map((s: { row: number }) => s.row)).toEqual([3, 5]);
    expect(res.body.skipped[0].reason).toContain('Duplicate serial number');
    expect(await count('assets')).toBe(2);
    expect(await counter('LAP')).toBe(2);
  });

  it('revalidates at commit time: a serial taken after the preview is skipped', async () => {
    const id = await preview([asset({ serialNumber: 'RACE' }), asset()]);
    await owner.query(
      `INSERT INTO assets (asset_tag, category_id, name, serial_number, condition)
       SELECT 'LAP-9000', id, 'x', 'race', 'new' FROM asset_categories WHERE code = 'LAP'`,
    );
    const strict = await admin.post(`/api/imports/${id}/commit`).send({ mode: 'all_or_nothing' });
    expect(strict.status).toBe(422);
    const res = await admin.post(`/api/imports/${id}/commit`).send({ mode: 'valid_only' });
    expect(res.body).toMatchObject({ savedCount: 1, skippedCount: 1 });
  });

  it('validates the mode, the id and ownership', async () => {
    const id = await preview([asset()]);
    expect((await admin.post(`/api/imports/${id}/commit`).send({ mode: 'x' })).status).toBe(422);
    expect((await admin.post(`/api/imports/not-a-uuid/commit`).send({ mode: 'valid_only' })).status).toBe(400);
    expect((await admin.post(`/api/imports/${'0'.repeat(8)}-0000-4000-8000-000000000000/commit`).send({ mode: 'valid_only' })).status).toBe(404);
    const other = await authenticatedClient(app, await createUser(owner, { roleKey: 'it_admin' }));
    expect((await other.post(`/api/imports/${id}/commit`).send({ mode: 'valid_only' })).status).toBe(404);
  });
});

describe('employees import', () => {
  let dept: string;
  let loc: string;
  const emp = (over: Row = {}): Row => ({
    employeeCode: 'E-1', fullName: 'Asha Rao', workEmail: 'asha@example.com', department: dept,
    designation: 'Engineer', location: loc, joiningDate: '2024-02-01', ...over,
  });

  beforeEach(async () => {
    dept = (await owner.query(`INSERT INTO departments (name) VALUES ('Import Dept') RETURNING name`)).rows[0].name;
    loc = (await owner.query(`INSERT INTO asset_locations (name, type) VALUES ('Import HQ', 'office') RETURNING name`)).rows[0].name;
  });

  it('applies the employee rules, flags duplicates and commits valid rows', async () => {
    const res = await upload(
      admin,
      'employees',
      await xlsx('employees', [
        emp(),
        emp({ employeeCode: 'e-1', workEmail: 'other@example.com' }),
        emp({ employeeCode: 'E-3', workEmail: 'ASHA@example.com' }),
        emp({ employeeCode: 'E-4', workEmail: 'bad-email', department: 'Nope', joiningDate: '2024-02-30' }),
      ]),
    );
    expect(res.status).toBe(201);
    expect(res.body.errors).toEqual([
      { row: 3, column: 'Employee Code', reason: 'Duplicate employee code: also used on row 2' },
      { row: 4, column: 'Work Email', reason: 'Duplicate work email: also used on row 2' },
      { row: 5, column: 'Department', reason: 'Department "Nope" does not exist' },
      { row: 5, column: 'Work Email', reason: 'Work email must be a valid email address' },
      { row: 5, column: 'Joining Date', reason: 'Joining date must be a valid date (YYYY-MM-DD)' },
    ]);
    expect(await count('employees')).toBe(0);

    const commit = await admin.post(`/api/imports/${res.body.batchId}/commit`).send({ mode: 'valid_only' });
    expect(commit.body).toMatchObject({ savedCount: 1, skippedCount: 3 });
    const saved = (await owner.query(`SELECT employee_code, status FROM employees`)).rows;
    expect(saved).toEqual([{ employee_code: 'E-1', status: 'active' }]);
    expect((await owner.query(`SELECT 1 FROM audit_logs WHERE action = 'employee.create'`)).rowCount).toBe(1);
  });

  it('flags an employee code that already exists in the database', async () => {
    await owner.query(
      `INSERT INTO employees (employee_code, full_name, work_email, department_id)
       SELECT 'E-1', 'Existing', 'e@example.com', id FROM departments LIMIT 1`,
    );
    const res = await upload(admin, 'employees', await xlsx('employees', [emp()]));
    expect(res.body.errors[0]).toMatchObject({ row: 2, column: 'Employee Code' });
  });
});
