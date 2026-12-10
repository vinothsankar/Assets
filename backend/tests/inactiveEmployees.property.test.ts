import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers/appFactory.js';
import { createAssignedAsset } from './helpers/assignments.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { ownerPool } from './helpers/db.js';

/**
 * Feature: it-asset-management-system, Property 9: Inactive employees
 * **Validates: Requirements 2.10, 2.11, 2.12, 4.10**
 *
 * No truncation: other test files share the database in parallel. Each run creates its own
 * category, assets and employee.
 */
const owner = ownerPool();
const storageDir = mkdtempSync(path.join(tmpdir(), 'itam-ie-'));
process.env.STORAGE_LOCAL_DIR = storageDir;
let app: Awaited<ReturnType<typeof createTestApp>>;
let admin: Awaited<ReturnType<typeof authenticatedClient>>;
let adminId: string;
let deptId: string;

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const randomCode = (): string => Array.from({ length: 5 }, () => LETTERS[Math.floor(Math.random() * 26)]).join('');

beforeAll(async () => {
  app = await createTestApp();
  const user = await createUser(owner, { roleKey: 'it_admin' });
  admin = await authenticatedClient(app, user);
  adminId = (await owner.query<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [user.email])).rows[0]!.id;
  deptId = (await owner.query<{ id: string }>(`INSERT INTO departments (name) VALUES ($1) RETURNING id`, [`IE-${randomUUID()}`])).rows[0]!.id;
});

afterAll(async () => {
  await owner.end();
  rmSync(storageDir, { recursive: true, force: true });
});

const newEmployee = async (status: string): Promise<string> =>
  (
    await owner.query<{ id: string }>(
      `INSERT INTO employees (employee_code, full_name, work_email, department_id, status, exit_date)
       VALUES ($1, 'Emp', $2, $3, $4, CASE WHEN $4 = 'active' THEN NULL ELSE current_date END) RETURNING id`,
      [`E-${randomUUID()}`, `${randomUUID()}@example.test`, deptId, status],
    )
  ).rows[0]!.id;

const newCategory = async (): Promise<string> => {
  for (let i = 0; i < 10; i++) {
    const code = randomCode();
    const r = await owner.query<{ id: string }>(
      `INSERT INTO asset_categories (name, code) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id`,
      [`IE-${code}`, code],
    );
    if (r.rows[0]) return r.rows[0].id;
  }
  throw new Error('could not create category');
};

const employeeState = async (id: string) =>
  (await owner.query(`SELECT status, exit_date, status_reason, version FROM employees WHERE id = $1`, [id])).rows[0];
const assignmentRows = async (employeeId: string) =>
  (await owner.query(`SELECT * FROM asset_assignments WHERE employee_id = $1 ORDER BY id`, [employeeId])).rows;

describe('Property 9: Inactive employees', () => {
  it('(a) no assignment is created for Inactive or Resigned employees', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom('inactive', 'resigned'), fc.integer({ min: 1, max: 3 }), async (status, n) => {
        const categoryId = await newCategory();
        const emp = await newEmployee(status);
        const assetIds: string[] = [];
        const tags: string[] = [];
        for (let i = 0; i < n; i++) {
          const tag = `IE-${randomUUID()}`;
          tags.push(tag);
          assetIds.push(
            (
              await owner.query<{ id: string }>(
                `INSERT INTO assets (asset_tag, category_id, name, condition) VALUES ($1, $2, 'A', 'good') RETURNING id`,
                [tag, categoryId],
              )
            ).rows[0]!.id,
          );
        }
        const res = await admin.post('/api/assignments').send({ employeeId: emp, assetTags: tags });
        expect(res.status).toBe(422);
        expect(res.body.error.code).toBe('EMPLOYEE_NOT_ACTIVE');
        const assets = await owner.query<{ status: string }>(`SELECT status FROM assets WHERE id = ANY($1)`, [assetIds]);
        expect(assets.rows.map((r) => r.status)).toEqual(assetIds.map(() => 'available'));
        const rows = await owner.query(`SELECT 1 FROM asset_assignments WHERE asset_id = ANY($1)`, [assetIds]);
        expect(rows.rowCount).toBe(0);
        expect(await assignmentRows(emp)).toHaveLength(0);
      }),
      { numRuns: 20 },
    );
  }, 120_000);

  it('(b) status change to Inactive/Resigned with unresolved open assignments is rejected and changes nothing', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom('inactive', 'resigned'),
        fc.array(fc.boolean(), { minLength: 1, maxLength: 4 }),
        fc.nat(),
        async (status, resolvedMask, skipSeed) => {
          // at least one assignment stays unresolved
          const unresolvedIdx = skipSeed % resolvedMask.length;
          const mask = resolvedMask.map((r, i) => (i === unresolvedIdx ? false : r));
          const categoryId = await newCategory();
          const emp = await newEmployee('active');
          const ids: string[] = [];
          for (let i = 0; i < mask.length; i++) {
            ids.push(
              (await createAssignedAsset(owner, { categoryId, employeeId: emp, assignedBy: adminId, assetTag: `IE-${randomUUID()}` }))
                .assignmentId,
            );
          }
          const beforeEmp = await employeeState(emp);
          const beforeAsg = await assignmentRows(emp);
          const resolutions = ids
            .filter((_, i) => mask[i])
            .map((assignmentId) => ({ assignmentId, action: 'return_pending' as const }));
          const res = await admin
            .post(`/api/employees/${emp}/status`)
            .send({ status, version: beforeEmp.version, reason: 'leaving', resolutions });
          expect(res.status).toBe(422);
          expect(res.body.error.code).toBe('ASSETS_UNRESOLVED');
          expect(await employeeState(emp)).toEqual(beforeEmp);
          expect(await assignmentRows(emp)).toEqual(beforeAsg);
        },
      ),
      { numRuns: 20 },
    );
  }, 180_000);
});
