import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers/appFactory.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { ownerPool } from './helpers/db.js';

/**
 * Feature: it-asset-management-system, Property 14: Dashboard fidelity
 * **Validates: Requirements 14.8, 18.9**
 *
 * No truncation: other test files share the database in parallel. Each check reads the direct SQL
 * counts before and after the API call and only compares when both reads agree (a stable window),
 * retrying otherwise. Sections backed by tables owned by later tasks (purchases, assignments) are
 * not exercised; "assigned" is driven through assets.status / assigned_employee_id only.
 */
const owner = ownerPool();
let app: Awaited<ReturnType<typeof createTestApp>>;
let viewer: Awaited<ReturnType<typeof authenticatedClient>>;
let deptId: string;
let adminId: string;

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const randomCode = (): string => Array.from({ length: 5 }, () => LETTERS[Math.floor(Math.random() * 26)]).join('');

async function sqlKpis() {
  const a = await owner.query<Record<string, string>>(
    `SELECT (SELECT count(*) FROM assets) AS total_assets,
            (SELECT count(*) FROM assets WHERE status = 'assigned') AS assigned,
            (SELECT count(*) FROM assets WHERE status = 'available') AS available,
            (SELECT count(*) FROM assets WHERE status = 'under_repair') AS under_repair,
            (SELECT count(*) FROM assets WHERE condition = 'damaged' AND status NOT IN ('retired','lost')) AS damaged,
            (SELECT count(*) FROM assets WHERE status = 'retired') AS retired,
            (SELECT count(*) FROM employees WHERE status = 'active') AS employees`,
  );
  const r = a.rows[0]!;
  return {
    totalAssets: Number(r.total_assets),
    assigned: Number(r.assigned),
    available: Number(r.available),
    underRepair: Number(r.under_repair),
    damaged: Number(r.damaged),
    retired: Number(r.retired),
    totalEmployees: Number(r.employees),
  };
}

/** Compares API KPIs with SQL counts taken immediately before and after the request. */
async function expectFidelity(): Promise<void> {
  let last: unknown;
  for (let attempt = 0; attempt < 30; attempt++) {
    const before = await sqlKpis();
    const res = await viewer.get('/api/dashboard');
    expect(res.status).toBe(200);
    const after = await sqlKpis();
    if (JSON.stringify(before) === JSON.stringify(after)) {
      const { purchasedThisMonth, ...k } = res.body.kpis;
      expect(typeof purchasedThisMonth).toBe('number');
      if (JSON.stringify(k) === JSON.stringify(before)) return;
      last = { api: k, sql: before };
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`dashboard KPIs never matched a stable SQL window: ${JSON.stringify(last)}`);
}

beforeAll(async () => {
  app = await createTestApp();
  const viewerUser = await createUser(owner, { roleKey: 'viewer' });
  adminId = viewerUser.id;
  viewer = await authenticatedClient(app, viewerUser);
  deptId = (await owner.query<{ id: string }>(`INSERT INTO departments (name) VALUES ($1) RETURNING id`, [`DF-${randomUUID()}`])).rows[0]!.id;
});

afterAll(async () => {
  // Assets are never deleted (a trigger forbids it); the test database is disposable.
  await owner.end();
});

const statusArb = fc.constantFrom('available', 'assigned', 'reserved', 'under_repair', 'lost', 'retired');
const conditionArb = fc.constantFrom('new', 'good', 'fair', 'damaged');
const employeeStatusArb = fc.constantFrom('active', 'inactive', 'resigned');

describe('Property 14: Dashboard fidelity', () => {
  it('every KPI equals a direct SQL count after seeding random assets and employees', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(employeeStatusArb, { minLength: 1, maxLength: 6 }),
        fc.array(fc.record({ status: statusArb, condition: conditionArb, holder: fc.nat() }), { maxLength: 15 }),
        async (employeeStatuses, assetSpecs) => {
          let categoryId: string | undefined;
          for (let i = 0; i < 5 && !categoryId; i++) {
            const code = randomCode();
            const r = await owner.query<{ id: string }>(
              `INSERT INTO asset_categories (name, code) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id`,
              [`DF-${code}`, code],
            );
            categoryId = r.rows[0]?.id;
          }
          expect(categoryId).toBeDefined();

          const employeeIds: string[] = [];
          for (const status of employeeStatuses) {
            const r = await owner.query<{ id: string }>(
              `INSERT INTO employees (employee_code, full_name, work_email, department_id, status)
               VALUES ($1, 'Emp', $2, $3, $4) RETURNING id`,
              [`E-${randomUUID()}`, `${randomUUID()}@example.test`, deptId, status],
            );
            employeeIds.push(r.rows[0]!.id);
          }

          for (const spec of assetSpecs) {
            const holder = spec.status === 'assigned' ? employeeIds[spec.holder % employeeIds.length]! : null;
            const reason = spec.status === 'lost' || spec.status === 'retired' ? 'seeded' : null;
            const client = await owner.connect();
            try {
              await client.query('BEGIN');
              const ins = await client.query<{ id: string }>(
                `INSERT INTO assets (asset_tag, category_id, name, condition, status, assigned_employee_id, status_reason)
                 VALUES ($1, $2, 'Asset', $3, $4, $5, $6) RETURNING id`,
                [`T-${randomUUID()}`, categoryId, spec.condition, spec.status, holder, reason],
              );
              // Once the assignment table exists, a deferred trigger requires an open assignment
              // matching assigned_employee_id. KPIs are still checked against assets only.
              if (holder && (await client.query(`SELECT to_regclass('public.asset_assignments') AS t`)).rows[0].t) {
                await client.query(
                  `INSERT INTO asset_assignments (batch_id, asset_id, employee_id, assignment_date, assigned_by, condition_at_assignment)
                   VALUES ($1, $2, $3, current_date, $4, $5)`,
                  [randomUUID(), ins.rows[0]!.id, holder, adminId, spec.condition],
                );
              }
              await client.query('COMMIT');
            } catch (err) {
              await client.query('ROLLBACK');
              throw err;
            } finally {
              client.release();
            }
          }

          await expectFidelity();
        },
      ),
      { numRuns: 20 },
    );
  }, 120_000);
});
