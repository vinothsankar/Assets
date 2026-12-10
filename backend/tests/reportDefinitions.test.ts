import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BUILT_IN_REPORTS } from '../src/reports/index.js';
import type { ReportDefinition, ReportRow } from '../src/reports/types.js';
import { createUser } from './helpers/auth.js';
import { createAssignedAsset, returnAsset } from './helpers/assignments.js';
import { ownerPool, truncateAndReseed } from './helpers/db.js';

// Task 13.2 (Requirements 9.1, 11.8, 2.13).
const owner = ownerPool();
const def = (key: string): ReportDefinition<any> => {
  const d = BUILT_IN_REPORTS.find((r) => r.key === key);
  if (!d) throw new Error(`no report ${key}`);
  return d;
};
async function run(key: string, filters: Record<string, unknown> = {}): Promise<ReportRow[]> {
  const d = def(key);
  const f = d.filterSchema.parse(filters);
  const rows: ReportRow[] = [];
  for await (const r of d.query(owner, f, {})) rows.push(r);
  return rows;
}
const tags = (rows: ReportRow[]) => rows.map((r) => r.asset_tag as string).sort();

const ids: Record<string, string> = {};

async function addAsset(tag: string, cat: string, extra: { status?: string; reason?: string; condition?: string; warranty?: string } = {}) {
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO assets (asset_tag, category_id, name, condition, status, status_reason, warranty_expiry)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [tag, cat, `Name ${tag}`, extra.condition ?? 'good', extra.status ?? 'available', extra.reason ?? null, extra.warranty ?? null],
  );
  return rows[0]!.id;
}

beforeAll(async () => {
  await truncateAndReseed(owner);
  const q = async (sql: string, p: unknown[] = []) => (await owner.query<{ id: string }>(sql, p)).rows[0]!.id;
  const user = (await createUser(owner, { roleKey: 'it_admin' })).id;
  const laptop = await q(`SELECT id FROM asset_categories WHERE code = 'LAP'`);
  const mouse = await q(`SELECT id FROM asset_categories WHERE code = 'MOU'`);
  const it = await q(`SELECT id FROM departments WHERE name = 'IT'`);
  const hr = await q(`SELECT id FROM departments WHERE name = 'HR'`);
  Object.assign(ids, { laptop, mouse, it, hr });

  const emp = (code: string, name: string, dept: string, status = 'active', exit: string | null = null) =>
    q(
      `INSERT INTO employees (employee_code, full_name, work_email, department_id, status, exit_date)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [code, name, `${code}@example.test`, dept, status, exit],
    );
  const alice = await emp('E1', 'Alice', it);
  const bob = await emp('E2', 'Bob', hr, 'resigned', '2024-03-01');
  Object.assign(ids, { alice, bob });

  await createAssignedAsset(owner, { categoryId: laptop, employeeId: alice, assignedBy: user, assetTag: 'LAP-A1' });
  await createAssignedAsset(owner, { categoryId: laptop, employeeId: bob, assignedBy: user, assetTag: 'LAP-B1' });

  const ret = await createAssignedAsset(owner, { categoryId: mouse, employeeId: alice, assignedBy: user, assetTag: 'MOU-R1' });
  await returnAsset(owner, { assignmentId: ret.assignmentId, receivedBy: user });

  // Reassignment alice -> bob.
  const re = await createAssignedAsset(owner, { categoryId: mouse, employeeId: alice, assignedBy: user, assetTag: 'MOU-X1' });
  const client = await owner.connect();
  try {
    await client.query('BEGIN');
    await client.query(`UPDATE asset_assignments SET returned_at = greatest(now(), assigned_at) WHERE id = $1`, [re.assignmentId]);
    await client.query(
      `INSERT INTO asset_assignments
         (batch_id, asset_id, employee_id, assignment_date, assigned_by, condition_at_assignment,
          reassigned_from_assignment_id, reassignment_group_id)
       VALUES ($1, $2, $3, current_date, $4, 'good', $5, $1)`,
      [randomUUID(), re.assetId, bob, user, re.assignmentId],
    );
    await client.query(`UPDATE assets SET assigned_employee_id = $2 WHERE id = $1`, [re.assetId, bob]);
    await client.query('COMMIT');
  } finally {
    client.release();
  }

  const future = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const av = await addAsset('LAP-V1', laptop, { warranty: future });
  const rep = await addAsset('LAP-D1', laptop, { status: 'under_repair', condition: 'damaged', warranty: '2020-01-01' });
  await addAsset('MOU-L1', mouse, { status: 'lost', reason: 'misplaced' });
  await addAsset('MOU-T1', mouse, { status: 'retired', reason: 'end of life' });
  await owner.query(`INSERT INTO asset_maintenance (asset_id, source, issue, opened_by) VALUES ($1, 'manual', 'Cracked screen', $2)`, [rep, user]);

  const v1 = await q(`INSERT INTO vendors (name) VALUES ('Vendor One') RETURNING id`);
  const v2 = await q(`INSERT INTO vendors (name) VALUES ('Vendor Two') RETURNING id`);
  Object.assign(ids, { v1, v2 });
  const buy = async (vendor: string, inv: string, date: string, total: number, asset: string, price: number) => {
    const pid = await q(
      `INSERT INTO purchases (vendor_id, invoice_number, purchase_date, currency, total_amount)
       VALUES ($1, $2, $3, 'INR', $4) RETURNING id`,
      [vendor, inv, date, total],
    );
    await owner.query(`INSERT INTO purchase_items (purchase_id, asset_id, unit_price, line_no) VALUES ($1, $2, $3, 1)`, [pid, asset, price]);
  };
  await buy(v1, 'INV-1', '2024-01-15', 1000, av, 900);
  await buy(v2, 'INV-2', '2024-01-20', 500, rep, 450);
  await buy(v1, 'INV-3', '2024-02-10', 700, (await owner.query<{ id: string }>(`SELECT id FROM assets WHERE asset_tag='MOU-T1'`)).rows[0]!.id, 650);
});

afterAll(async () => {
  await owner.end();
});

describe('built-in report definitions', () => {
  it('registers the 16 reports with kebab-case keys and the right permissions', () => {
    expect(BUILT_IN_REPORTS).toHaveLength(16);
    expect(new Set(BUILT_IN_REPORTS.map((r) => r.key)).size).toBe(16);
    for (const r of BUILT_IN_REPORTS) expect(r.key).toMatch(/^[a-z]+(-[a-z]+)*$/);
    const financial = BUILT_IN_REPORTS.filter((r) => r.permission === 'reports.financial').map((r) => r.key).sort();
    expect(financial).toEqual(['monthly-asset-purchases', 'purchase-history', 'vendor-wise-purchases']);
  });

  it('complete inventory includes retired unless a status filter is given', async () => {
    const all = await run('complete-asset-inventory');
    expect(all).toHaveLength(8);
    expect(tags(all)).toContain('MOU-T1');
    expect(tags(await run('complete-asset-inventory', { status: 'available' }))).toEqual(['LAP-V1', 'MOU-R1']);
  });

  it('available stock lists only available assets', async () => {
    expect(tags(await run('available-stock'))).toEqual(['LAP-V1', 'MOU-R1']);
  });

  it('assigned assets and employee-wise assets list open assignments', async () => {
    expect(tags(await run('assigned-assets'))).toEqual(['LAP-A1', 'LAP-B1', 'MOU-X1']);
    expect(tags(await run('assigned-assets', { departmentId: ids.hr }))).toEqual(['LAP-B1', 'MOU-X1']);
    const rows = await run('employee-wise-assets', { employeeId: ids.alice });
    expect(rows.map((r) => r.employee)).toEqual(['Alice']);
    expect(tags(await run('employee-wise-assets', { employeeStatus: 'resigned' }))).toEqual(['LAP-B1', 'MOU-X1']);
  });

  it('assignment history covers open and closed assignments', async () => {
    const rows = await run('asset-assignment-history');
    expect(rows).toHaveLength(5);
    expect(rows.filter((r) => r.state === 'Open')).toHaveLength(3);
    expect(await run('asset-assignment-history', { to: '2000-01-01' })).toHaveLength(0);
  });

  it('return history lists recorded returns', async () => {
    const rows = await run('asset-return-history');
    expect(tags(rows)).toEqual(['MOU-R1']);
    expect(rows[0]).toMatchObject({ employee: 'Alice', condition: 'good', resulting_status: 'available' });
    expect(await run('asset-return-history', { condition: 'damaged' })).toHaveLength(0);
  });

  it('reassignment history shows from and to employee', async () => {
    const rows = await run('asset-reassignment-history');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ asset_tag: 'MOU-X1', from_employee: 'Alice', to_employee: 'Bob' });
    expect(await run('asset-reassignment-history', { employeeId: ids.bob })).toHaveLength(1);
  });

  it('category-wise counts every status per category, including retired', async () => {
    const rows = await run('category-wise-assets');
    const mouse = rows.find((r) => r.category === 'Mouse')!;
    expect(mouse).toMatchObject({ total: 4, available: 1, assigned: 1, lost: 1, retired: 1 });
    const retiredOnly = await run('category-wise-assets', { status: 'retired', categoryId: ids.mouse });
    expect(retiredOnly).toHaveLength(1);
    expect(retiredOnly[0]).toMatchObject({ total: 1, retired: 1, available: 0 });
  });

  it('vendor-wise purchases totals per vendor', async () => {
    const rows = await run('vendor-wise-purchases');
    const one = rows.find((r) => r.vendor === 'Vendor One')!;
    expect(one).toMatchObject({ purchases: 2, assets: 2 });
    expect(Number(one.total)).toBe(1700);
    expect(await run('vendor-wise-purchases', { vendorId: ids.v2 })).toHaveLength(1);
  });

  it('purchase history has one row per purchased asset, with date filters', async () => {
    const rows = await run('purchase-history');
    expect(tags(rows)).toEqual(['LAP-D1', 'LAP-V1', 'MOU-T1']);
    expect(Number(rows.find((r) => r.asset_tag === 'LAP-V1')!.unit_price)).toBe(900);
    expect(tags(await run('purchase-history', { from: '2024-02-01' }))).toEqual(['MOU-T1']);
  });

  it('warranty expiry flags expired and filters by window', async () => {
    const rows = await run('warranty-expiry');
    expect(rows.map((r) => r.asset_tag)).toEqual(['LAP-D1', 'LAP-V1']);
    expect(rows[0]!.warranty_state).toBe('Expired');
    expect(tags(await run('warranty-expiry', { expiringWithinDays: '60' }))).toEqual(['LAP-V1']);
  });

  it('damaged and repair assets', async () => {
    const rows = await run('damaged-repair-assets');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ asset_tag: 'LAP-D1', status: 'under_repair', issue: 'Cracked screen' });
  });

  it('lost and retired assets', async () => {
    expect(tags(await run('lost-retired-assets'))).toEqual(['MOU-L1', 'MOU-T1']);
    expect(tags(await run('lost-retired-assets', { status: 'lost' }))).toEqual(['MOU-L1']);
  });

  it('department-wise assets counts assigned assets by holder department', async () => {
    const rows = await run('department-wise-assets');
    expect(rows.find((r) => r.department === 'IT')).toMatchObject({ employees: 1, assets: 1 });
    expect(rows.find((r) => r.department === 'HR')).toMatchObject({ employees: 0, assets: 2 });
    expect(await run('department-wise-assets', { departmentId: ids.it })).toHaveLength(1);
  });

  it('monthly asset purchase groups by month', async () => {
    const rows = await run('monthly-asset-purchases');
    expect(rows.map((r) => r.month)).toEqual(['2024-01', '2024-02']);
    expect(rows[0]).toMatchObject({ purchases: 2, assets: 2 });
    expect(Number(rows[0]!.total)).toBe(1500);
    expect(await run('monthly-asset-purchases', { year: '2023' })).toHaveLength(0);
  });

  it('employee exit report lists open assets of exited employees', async () => {
    const rows = await run('employee-exit-pending-returns');
    expect(tags(rows)).toEqual(['LAP-B1', 'MOU-X1']);
    expect(rows[0]).toMatchObject({ employee: 'Bob', employee_status: 'resigned', exit_date: '2024-03-01' });
    expect(Number(rows[0]!.days_since_exit)).toBeGreaterThan(0);
  });

  it('rejects malformed filters', () => {
    expect(() => def('purchase-history').filterSchema.parse({ from: '01/02/2024' })).toThrow();
    expect(() => def('assigned-assets').filterSchema.parse({ employeeId: 'x' })).toThrow();
  });
});
