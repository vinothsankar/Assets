import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers/appFactory.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { ownerPool } from './helpers/db.js';

/**
 * Feature: it-asset-management-system, Property 2: Single active assignment
 * **Validates: Requirements 4.3, 4.4, 18.2**
 *
 * No truncation: other test files share the database in parallel. Each run creates its own
 * category, asset and employees.
 */
const owner = ownerPool();
const storageDir = mkdtempSync(path.join(tmpdir(), 'itam-sa-'));
process.env.STORAGE_LOCAL_DIR = storageDir;
let app: Awaited<ReturnType<typeof createTestApp>>;
let admin: Awaited<ReturnType<typeof authenticatedClient>>;
let deptId: string;

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const randomCode = (): string => Array.from({ length: 5 }, () => LETTERS[Math.floor(Math.random() * 26)]).join('');

beforeAll(async () => {
  app = await createTestApp();
  admin = await authenticatedClient(app, await createUser(owner, { roleKey: 'it_admin' }));
  deptId = (await owner.query<{ id: string }>(`INSERT INTO departments (name) VALUES ($1) RETURNING id`, [`SA-${randomUUID()}`])).rows[0]!.id;
});

afterAll(async () => {
  await owner.end();
  rmSync(storageDir, { recursive: true, force: true });
});

describe('Property 2: Single active assignment', () => {
  it('N parallel assign requests for one asset yield exactly one 201, the rest 409, one open row', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 2, max: 8 }), async (n) => {
        let categoryId: string | undefined;
        for (let i = 0; i < 5 && !categoryId; i++) {
          const code = randomCode();
          const r = await owner.query<{ id: string }>(
            `INSERT INTO asset_categories (name, code) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id`,
            [`SA-${code}`, code],
          );
          categoryId = r.rows[0]?.id;
        }
        expect(categoryId).toBeDefined();

        const tag = `SA-${randomUUID()}`;
        const assetId = (
          await owner.query<{ id: string }>(
            `INSERT INTO assets (asset_tag, category_id, name, condition, status) VALUES ($1, $2, 'A', 'good', 'available') RETURNING id`,
            [tag, categoryId],
          )
        ).rows[0]!.id;

        const employeeIds: string[] = [];
        for (let i = 0; i < n; i++) {
          const r = await owner.query<{ id: string }>(
            `INSERT INTO employees (employee_code, full_name, work_email, department_id, status)
             VALUES ($1, 'Emp', $2, $3, 'active') RETURNING id`,
            [`E-${randomUUID()}`, `${randomUUID()}@example.test`, deptId],
          );
          employeeIds.push(r.rows[0]!.id);
        }

        const results = await Promise.all(
          employeeIds.map((employeeId) => admin.post('/api/assignments').send({ employeeId, assetTags: [tag] })),
        );
        const statuses = results.map((r) => r.status);
        expect(statuses.filter((s) => s === 201)).toHaveLength(1);
        expect(statuses.filter((s) => s === 409)).toHaveLength(n - 1);

        const open = await owner.query<{ employee_id: string }>(
          `SELECT employee_id FROM asset_assignments WHERE asset_id = $1 AND returned_at IS NULL`,
          [assetId],
        );
        expect(open.rowCount).toBe(1);
        const asset = await owner.query(`SELECT status, assigned_employee_id FROM assets WHERE id = $1`, [assetId]);
        expect(asset.rows[0].status).toBe('assigned');
        expect(asset.rows[0].assigned_employee_id).toBe(open.rows[0]!.employee_id);
      }),
      { numRuns: 15 },
    );
  }, 120_000);
});
