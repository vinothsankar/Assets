import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers/appFactory.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { createAssignedAsset, returnAsset } from './helpers/assignments.js';
import { ownerPool, truncateAndReseed } from './helpers/db.js';

// Task 7.1 (Requirements 14.1, 14.2, 14.3, 14.8, 14.10): each number is compared with independent SQL.
const owner = ownerPool();
let app: Awaited<ReturnType<typeof createTestApp>>;
let viewer: Awaited<ReturnType<typeof authenticatedClient>>;
let viewerId: string;
let deptId: string;
let catA: string;
let catB: string;

async function scalar(sql: string, params: unknown[] = []): Promise<number> {
  const r = await owner.query<{ n: string }>(sql, params);
  return Number(r.rows[0]!.n);
}

async function makeEmployee(status = 'active'): Promise<string> {
  const r = await owner.query<{ id: string }>(
    `INSERT INTO employees (employee_code, full_name, work_email, department_id, status)
     VALUES ($1, 'Emp', $2, $3, $4) RETURNING id`,
    [`E-${randomUUID()}`, `${randomUUID()}@example.test`, deptId, status],
  );
  return r.rows[0]!.id;
}

async function makeAsset(categoryId: string, extra: Record<string, unknown> = {}): Promise<string> {
  const cols = { asset_tag: `T-${randomUUID()}`, category_id: categoryId, name: 'Asset', condition: 'good', ...extra };
  const keys = Object.keys(cols);
  const r = await owner.query<{ id: string }>(
    `INSERT INTO assets (${keys.join(',')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(',')}) RETURNING id`,
    Object.values(cols),
  );
  return r.rows[0]!.id;
}

const get = async () => {
  const res = await viewer.get('/api/dashboard');
  expect(res.status).toBe(200);
  return res.body;
};

beforeAll(async () => {
  app = await createTestApp();
});
beforeEach(async () => {
  await truncateAndReseed(owner);
  deptId = (await owner.query<{ id: string }>(`INSERT INTO departments (name) VALUES ('Eng') RETURNING id`)).rows[0]!.id;
  catA = (await owner.query<{ id: string }>(`INSERT INTO asset_categories (name, code) VALUES ('DashCat A', 'ZZA') RETURNING id`)).rows[0]!.id;
  catB = (await owner.query<{ id: string }>(`INSERT INTO asset_categories (name, code) VALUES ('DashCat B', 'ZZB') RETURNING id`)).rows[0]!.id;
  const viewerUser = await createUser(owner, { roleKey: 'viewer' });
  viewerId = viewerUser.id;
  viewer = await authenticatedClient(app, viewerUser);
});
afterAll(async () => {
  await owner.end();
});

describe('GET /api/dashboard', () => {
  it('requires authentication', async () => {
    const { default: request } = await import('supertest');
    expect((await request(app).get('/api/dashboard')).status).toBe(401);
  });

  it('returns zeros and empty lists on an empty database', async () => {
    await owner.query('DELETE FROM employees');
    const body = await get();
    expect(body.kpis).toEqual({
      totalAssets: 0, assigned: 0, available: 0, underRepair: 0,
      damaged: 0, retired: 0, totalEmployees: 0, purchasedThisMonth: 0,
    });
    expect(body.charts.assetsByCategory).toEqual([]);
    expect(body.charts.assetsByDepartment).toEqual([]);
    expect(Object.values(body.charts.assignedVsAvailable)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(body.charts.conditionBreakdown).toEqual([
      { condition: 'new', count: 0 }, { condition: 'good', count: 0 },
      { condition: 'fair', count: 0 }, { condition: 'damaged', count: 0 },
    ]);
    expect(body.charts.monthlyPurchases).toHaveLength(12);
    expect(body.charts.monthlyPurchases.every((m: { count: number; amounts: unknown[] }) => m.count === 0 && m.amounts.length === 0)).toBe(true);
    expect(body.charts.assignmentTrends).toHaveLength(12);
    expect(body.charts.assignmentTrends.every((m: { assigned: number; returned: number }) => m.assigned === 0 && m.returned === 0)).toBe(true);
    expect(body.recent).toEqual({ assets: [], assignments: [], returns: [], employees: [] });
    expect(body.notifications).toEqual({ unreadCount: 0, items: [] });
  });

  it('matches independent SQL for KPIs and charts', async () => {
    const e1 = await makeEmployee();
    const e2 = await makeEmployee();
    await makeEmployee('resigned');
    await makeAsset(catA);
    await makeAsset(catA, { condition: 'damaged' });
    await createAssignedAsset(owner, { categoryId: catA, employeeId: e1, assignedBy: viewerId });
    await createAssignedAsset(owner, { categoryId: catB, employeeId: e2, assignedBy: viewerId, condition: 'new' });
    await makeAsset(catB, { status: 'under_repair', condition: 'damaged' });
    await makeAsset(catB, { status: 'retired', status_reason: 'old', condition: 'damaged' });
    await makeAsset(catB, { status: 'lost', status_reason: 'gone', condition: 'fair' });
    await makeAsset(catB, { status: 'reserved' });

    const body = await get();
    expect(body.kpis).toEqual({
      totalAssets: await scalar('SELECT count(*) AS n FROM assets'),
      assigned: await scalar(`SELECT count(*) AS n FROM assets WHERE status = 'assigned'`),
      available: await scalar(`SELECT count(*) AS n FROM assets WHERE status = 'available'`),
      underRepair: await scalar(`SELECT count(*) AS n FROM assets WHERE status = 'under_repair'`),
      damaged: await scalar(`SELECT count(*) AS n FROM assets WHERE condition = 'damaged' AND status NOT IN ('retired','lost')`),
      retired: await scalar(`SELECT count(*) AS n FROM assets WHERE status = 'retired'`),
      totalEmployees: await scalar(`SELECT count(*) AS n FROM employees WHERE status = 'active'`),
      purchasedThisMonth: 0,
    });
    expect(body.kpis).toMatchObject({ totalAssets: 8, assigned: 2, available: 2, underRepair: 1, damaged: 2, retired: 1, totalEmployees: 2 });

    const { charts } = body;
    expect(charts.assignedVsAvailable).toEqual({ assigned: 2, available: 2, reserved: 1, underRepair: 1, lost: 1, retired: 1 });
    expect(charts.assetsByDepartment).toEqual([{ departmentId: deptId, department: 'Eng', count: 2 }]);
    const phone = charts.assetsByCategory.find((c: { category: string }) => c.category === 'DashCat B');
    expect(phone).toMatchObject({ total: 5, byStatus: { assigned: 1, under_repair: 1, retired: 1, lost: 1, reserved: 1, available: 0 } });
    // non-retired, non-lost: new 2 (1 laptop... ) computed independently
    for (const c of charts.conditionBreakdown as { condition: string; count: number }[]) {
      expect(c.count).toBe(
        await scalar(`SELECT count(*) AS n FROM assets WHERE condition = $1 AND status NOT IN ('retired','lost')`, [c.condition]),
      );
    }
  });

  it('limits each recent list to 10, newest first, without sensitive employee fields', async () => {
    for (let i = 0; i < 12; i++) {
      await makeAsset(catA, { created_at: new Date(Date.UTC(2024, 0, 1 + i)).toISOString() });
      const id = await makeEmployee();
      await owner.query(`UPDATE employees SET contact_number = '999', remarks = 'secret' WHERE id = $1`, [id]);
    }
    const body = await get();
    expect(body.recent.assets).toHaveLength(10);
    const times = body.recent.assets.map((a: { createdAt: string }) => Date.parse(a.createdAt));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    expect(body.recent.employees).toHaveLength(10);
    expect(JSON.stringify(body.recent.employees)).not.toMatch(/secret|999|contactNumber|remarks/);
  });

  it('uses the app timezone setting and falls back when it is invalid', async () => {
    expect((await get()).timezone).toBe('Asia/Kolkata');
    await owner.query(`UPDATE application_settings SET value = '"Pacific/Auckland"' WHERE key = 'app_timezone'`);
    expect((await get()).timezone).toBe('Pacific/Auckland');
    await owner.query(`UPDATE application_settings SET value = '"Not/AZone"' WHERE key = 'app_timezone'`);
    expect((await get()).timezone).toBe('Asia/Kolkata');
  });

  it('aggregates purchases, assignments and returns once their tables exist', async () => {
    const monthStart = `date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata')::date`;
    const vendor = (await owner.query<{ id: string }>(`INSERT INTO vendors (name) VALUES ('Acme') RETURNING id`)).rows[0]!.id;
    const purchase = async (dateSql: string, currency: string, prices: number[]) => {
      const p = await owner.query<{ id: string }>(
        `INSERT INTO purchases (vendor_id, purchase_date, currency, total_amount)
         VALUES ($1, ${dateSql}, $2, $3) RETURNING id`,
        [vendor, currency, prices.reduce((a, b) => a + b, 0)],
      );
      for (const [i, price] of prices.entries()) {
        await owner.query(
          `INSERT INTO purchase_items (purchase_id, asset_id, unit_price, line_no) VALUES ($1, $2, $3, $4)`,
          [p.rows[0]!.id, await makeAsset(catA), price, i + 1],
        );
      }
    };
    await purchase(monthStart, 'INR', [100, 200.5]);
    await purchase(monthStart, 'USD', [50]);
    await purchase(`(${monthStart} - interval '2 months')::date`, 'INR', [10]);

    const emp = await makeEmployee();
    const first = await createAssignedAsset(owner, { categoryId: catA, employeeId: emp, assignedBy: viewerId, name: 'Kept' });
    const second = await createAssignedAsset(owner, { categoryId: catA, employeeId: emp, assignedBy: viewerId, name: 'Back' });
    await returnAsset(owner, { assignmentId: second.assignmentId, receivedBy: viewerId, condition: 'fair' });

    const body = await get();
    expect(body.kpis.purchasedThisMonth).toBe(3);
    const months = body.charts.monthlyPurchases as { count: number; amounts: { currency: string; amount: string }[] }[];
    expect(months[11]).toMatchObject({
      count: 3,
      amounts: [{ currency: 'INR', amount: '300.50' }, { currency: 'USD', amount: '50.00' }],
    });
    expect(months[9]).toMatchObject({ count: 1, amounts: [{ currency: 'INR', amount: '10.00' }] });
    expect(months.reduce((n, m) => n + m.count, 0)).toBe(4);

    const trends = body.charts.assignmentTrends as { assigned: number; returned: number }[];
    expect(trends[11]).toEqual(expect.objectContaining({ assigned: 2, returned: 1 }));
    expect(body.recent.assignments).toHaveLength(2);
    expect(body.recent.assignments.map((a: { assetId: string }) => a.assetId).sort()).toEqual(
      [first.assetId, second.assetId].sort(),
    );
    expect(body.recent.assignments[0]).toMatchObject({ employeeId: emp, employeeName: 'Emp' });
    expect(body.recent.returns).toHaveLength(1);
    expect(body.recent.returns[0]).toMatchObject({ assetId: second.assetId, employeeId: emp, conditionAtReturn: 'fair' });
  });

  it('builds 12 consecutive month buckets ending in the current month', async () => {
    const body = await get();
    const months: string[] = body.charts.monthlyPurchases.map((m: { month: string }) => m.month);
    expect(months).toHaveLength(12);
    const expected = await owner.query<{ m: string }>(
      `SELECT to_char(date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata') - (g || ' months')::interval, 'YYYY-MM') AS m
         FROM generate_series(11, 0, -1) g`,
    );
    expect(months).toEqual(expected.rows.map((r) => r.m));
  });
});
