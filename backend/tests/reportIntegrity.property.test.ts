import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BUILT_IN_REPORTS } from '../src/reports/index.js';
import { exportReport, previewReport } from '../src/reports/service.js';
import { createUser } from './helpers/auth.js';
import { createAssignedAsset, returnAsset } from './helpers/assignments.js';
import { ownerPool } from './helpers/db.js';

// Task 13.3, Property 17: Report integrity. Validates: Requirements 9.3, 9.5, 18.4.
// Seeds fresh uniquely-tagged rows (no truncation) so it can run beside other test files;
// preview and export are compared on the same data.
const owner = ownerPool();
const pools: Record<string, string[]> = {
  categoryId: [],
  departmentId: [],
  employeeId: [],
  vendorId: [],
  assetId: [],
  locationId: [randomUUID(), randomUUID()],
};
const STATUSES = ['available', 'assigned', 'reserved', 'under_repair', 'lost', 'retired'];
const isoDate = fc
  .integer({ min: 0, max: 1095 })
  .map((d) => new Date(Date.UTC(2023, 0, 1) + d * 86400000).toISOString().slice(0, 10));

function arbFor(key: string, reportKey: string): fc.Arbitrary<unknown> | undefined {
  if (key === 'status' && reportKey === 'lost-retired-assets') return fc.constantFrom('lost', 'retired');
  switch (key) {
    case 'categoryId':
    case 'departmentId':
    case 'employeeId':
    case 'vendorId':
    case 'assetId':
    case 'locationId':
      return fc.oneof(fc.constantFrom(...pools[key]!), fc.uuid());
    case 'status':
      return fc.constantFrom(...STATUSES);
    case 'employeeStatus':
      return fc.constantFrom('active', 'inactive', 'resigned');
    case 'condition':
      return fc.constantFrom('new', 'good', 'fair', 'damaged', 'lost');
    case 'from':
    case 'to':
      return isoDate;
    case 'year':
      return fc.integer({ min: 2023, max: 2026 });
    case 'expiringWithinDays':
      return fc.integer({ min: 0, max: 400 });
    default:
      return undefined;
  }
}

function filtersArb(shapeKeys: string[], reportKey: string): fc.Arbitrary<Record<string, unknown>> {
  const model: Record<string, fc.Arbitrary<unknown>> = {};
  for (const k of shapeKeys) {
    const a = arbFor(k, reportKey);
    if (a) model[k] = a;
  }
  const partial: Record<string, fc.Arbitrary<unknown>> = {};
  for (const [k, a] of Object.entries(model)) partial[k] = fc.option(a, { nil: undefined, freq: 3 });
  return fc.record(partial).map((r) => {
    const o: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(r)) if (v !== undefined) o[k] = v;
    return o;
  });
}

beforeAll(async () => {
  const sfx = randomUUID().slice(0, 8);
  const col = async (sql: string) => (await owner.query<{ id: string }>(sql)).rows.map((r) => r.id);
  pools.categoryId = await col(`SELECT id FROM asset_categories`);
  pools.departmentId = await col(`SELECT id FROM departments`);
  const q = async (sql: string, p: unknown[] = []) => (await owner.query<{ id: string }>(sql, p)).rows[0]!.id;
  const user = (await createUser(owner, { roleKey: 'it_admin' })).id;
  const cat = pools.categoryId[0]!;
  const dept = pools.departmentId[0] ?? null;

  const emp = (n: number, status = 'active', exit: string | null = null) =>
    q(
      `INSERT INTO employees (employee_code, full_name, work_email, department_id, status, exit_date)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [`PI${sfx}${n}`, `PI Emp ${sfx} ${n}`, `pi${sfx}${n}@example.test`, dept, status, exit],
    );
  const e1 = await emp(1);
  const e2 = await emp(2, 'resigned', '2024-03-01');
  pools.employeeId = [e1, e2];

  const a1 = await createAssignedAsset(owner, { categoryId: cat, employeeId: e1, assignedBy: user, assetTag: `PI-${sfx}-A1` });
  const a2 = await createAssignedAsset(owner, { categoryId: cat, employeeId: e2, assignedBy: user, assetTag: `PI-${sfx}-A2` });
  const a3 = await createAssignedAsset(owner, { categoryId: cat, employeeId: e1, assignedBy: user, assetTag: `PI-${sfx}-R1` });
  await returnAsset(owner, { assignmentId: a3.assignmentId, receivedBy: user });
  const add = async (tag: string, status: string, reason: string | null, warranty: string | null) =>
    q(
      `INSERT INTO assets (asset_tag, category_id, name, condition, status, status_reason, warranty_expiry)
       VALUES ($1, $2, $3, 'good', $4, $5, $6) RETURNING id`,
      [`PI-${sfx}-${tag}`, cat, `Name ${tag}`, status, reason, warranty],
    );
  const future = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const av = await add('V1', 'available', null, future);
  const lost = await add('L1', 'lost', 'misplaced', '2020-01-01');
  const ret = await add('T1', 'retired', 'end of life', null);
  pools.assetId = [a1.assetId, a2.assetId, a3.assetId, av, lost, ret];

  const v1 = await q(`INSERT INTO vendors (name) VALUES ($1) RETURNING id`, [`PI Vendor ${sfx} 1`]);
  const v2 = await q(`INSERT INTO vendors (name) VALUES ($1) RETURNING id`, [`PI Vendor ${sfx} 2`]);
  pools.vendorId = [v1, v2];
  const buy = async (vendor: string, inv: string, date: string, asset: string, price: number) => {
    const pid = await q(
      `INSERT INTO purchases (vendor_id, invoice_number, purchase_date, currency, total_amount)
       VALUES ($1, $2, $3, 'INR', $4) RETURNING id`,
      [vendor, `${inv}-${sfx}`, date, price],
    );
    await owner.query(`INSERT INTO purchase_items (purchase_id, asset_id, unit_price, line_no) VALUES ($1, $2, $3, 1)`, [pid, asset, price]);
  };
  await buy(v1, 'INV-1', '2024-01-15', av, 900);
  await buy(v2, 'INV-2', '2024-06-20', lost, 450);
  await buy(v1, 'INV-3', '2025-02-10', ret, 650);
});

afterAll(async () => {
  await owner.end();
});

describe('Property 17: report integrity', () => {
  it('registers all 16 reports', () => {
    expect(BUILT_IN_REPORTS).toHaveLength(16);
  });

  for (const def of BUILT_IN_REPORTS) {
    it(`${def.key}: export is a valid xlsx with declared headers and row count equal to preview total`, async () => {
      const keys = Object.keys((def.filterSchema as unknown as { shape: Record<string, unknown> }).shape ?? {});
      await fc.assert(
        fc.asyncProperty(filtersArb(keys, def.key), async (raw) => {
          const filters = def.filterSchema.parse(raw);
          const preview = await previewReport(owner, def, filters, 1, 50);
          const buf = await exportReport(owner, def, filters, 'tester@example.test');

          const wb = new ExcelJS.Workbook();
          await wb.xlsx.load(buf as unknown as ExcelJS.Buffer);
          const ws = wb.getWorksheet('Detail');
          expect(ws).toBeDefined();
          expect(ws!.getCell('A1').value).toBe(def.title);
          expect(String(ws!.getCell('A2').value)).toMatch(/^Filters: /);
          expect(String(ws!.getCell('A3').value)).toMatch(/^Generated: /);
          const headers = def.columns.map((_c, i) => ws!.getRow(5).getCell(i + 1).value);
          expect(headers).toEqual(def.columns.map((c) => c.header));
          expect(ws!.rowCount - 5).toBe(preview.total);
        }),
        { numRuns: 15 },
      );
    }, 120_000);
  }
});
