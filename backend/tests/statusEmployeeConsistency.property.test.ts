import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers/appFactory.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { ownerPool } from './helpers/db.js';

/**
 * Feature: it-asset-management-system, Property 3: Status/employee consistency
 * **Validates: Requirements 4.5, 5.10**
 *
 * No truncation: each run creates its own category, assets and employees, and only inspects those.
 * Operations are limited to POST /api/assignments and POST /api/returns.
 */
const owner = ownerPool();
let app: Awaited<ReturnType<typeof createTestApp>>;
let admin: Awaited<ReturnType<typeof authenticatedClient>>;
let deptId: string;

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const randomCode = (): string => Array.from({ length: 5 }, () => LETTERS[Math.floor(Math.random() * 26)]).join('');

beforeAll(async () => {
  app = await createTestApp();
  admin = await authenticatedClient(app, await createUser(owner, { roleKey: 'it_admin' }));
  deptId = (await owner.query<{ id: string }>(`INSERT INTO departments (name) VALUES ($1) RETURNING id`, [`PT-${randomUUID()}`]))
    .rows[0]!.id;
}, 60_000);
afterAll(async () => {
  await owner.end();
});

async function newCategory(): Promise<string> {
  for (let i = 0; i < 5; i++) {
    const code = randomCode();
    const r = await owner.query<{ id: string }>(
      `INSERT INTO asset_categories (name, code) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id`,
      [`PT-${code}`, code],
    );
    if (r.rows[0]) return r.rows[0].id;
  }
  throw new Error('could not create a unique category');
}
async function newEmployee(): Promise<string> {
  return (
    await owner.query<{ id: string }>(
      `INSERT INTO employees (employee_code, full_name, work_email, department_id, status)
       VALUES ($1, 'PT Emp', $2, $3, 'active') RETURNING id`,
      [`E-${randomUUID()}`, `${randomUUID()}@example.test`, deptId],
    )
  ).rows[0]!.id;
}
async function newAsset(categoryId: string): Promise<string> {
  return (
    await owner.query<{ id: string }>(
      `INSERT INTO assets (asset_tag, category_id, name, condition) VALUES ($1, $2, 'PT asset', 'good') RETURNING id`,
      [`T-${randomUUID()}`, categoryId],
    )
  ).rows[0]!.id;
}

const opArb = fc.oneof(
  fc.record({ kind: fc.constant('assign' as const), asset: fc.nat(5), emp: fc.nat(2) }),
  fc.record({ kind: fc.constant('return' as const), asset: fc.nat(5), emp: fc.constant(0) }),
);

describe('Property 3: Status/employee consistency', () => {
  it('status=assigned iff assigned_employee_id set iff exactly one open assignment for that employee', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 15 }), async (ops) => {
        const cat = await newCategory();
        const assets = await Promise.all(Array.from({ length: 6 }, () => newAsset(cat)));
        const emps = await Promise.all(Array.from({ length: 3 }, newEmployee));

        for (const op of ops) {
          const assetId = assets[op.asset]!;
          if (op.kind === 'assign') {
            const res = await admin.post('/api/assignments').send({ employeeId: emps[op.emp], assetIds: [assetId] });
            expect([201, 409]).toContain(res.status);
          } else {
            const open = await owner.query<{ id: string }>(
              `SELECT id FROM asset_assignments WHERE asset_id = $1 ORDER BY assigned_at DESC LIMIT 1`,
              [assetId],
            );
            if (!open.rows[0]) continue;
            const res = await admin
              .post('/api/returns')
              .send({ assignmentId: open.rows[0].id, conditionAtReturn: 'good' });
            expect([201, 409]).toContain(res.status);
          }

          // Check the invariant after every operation.
          const rows = await owner.query<{
            id: string;
            status: string;
            assigned_employee_id: string | null;
            open_count: number;
            open_employees: string[];
          }>(
            `SELECT a.id, a.status, a.assigned_employee_id,
                    (SELECT count(*)::int FROM asset_assignments x WHERE x.asset_id = a.id AND x.returned_at IS NULL) AS open_count,
                    COALESCE((SELECT array_agg(x.employee_id) FROM asset_assignments x
                               WHERE x.asset_id = a.id AND x.returned_at IS NULL), '{}') AS open_employees
               FROM assets a WHERE a.id = ANY($1::uuid[])`,
            [assets],
          );
          for (const r of rows.rows) {
            const isAssigned = r.status === 'assigned';
            const hasEmp = r.assigned_employee_id !== null;
            expect(isAssigned).toBe(hasEmp);
            expect(r.open_count).toBe(isAssigned ? 1 : 0);
            if (isAssigned) expect(r.open_employees).toEqual([r.assigned_employee_id]);
          }
        }
      }),
      { numRuns: 15 },
    );
  }, 180_000);
});
