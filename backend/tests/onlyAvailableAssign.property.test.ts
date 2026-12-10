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
 * Feature: it-asset-management-system, Property 4: Only available assets can be assigned
 * **Validates: Requirements 4.3, 7.6, 18.3**
 *
 * No truncation: other test files share the database in parallel. Each run creates its own
 * category, asset and employee.
 */
const owner = ownerPool();
const storageDir = mkdtempSync(path.join(tmpdir(), 'itam-oa-'));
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
  deptId = (await owner.query<{ id: string }>(`INSERT INTO departments (name) VALUES ($1) RETURNING id`, [`OA-${randomUUID()}`])).rows[0]!.id;
});

afterAll(async () => {
  await owner.end();
  rmSync(storageDir, { recursive: true, force: true });
});

const newEmployee = async (): Promise<string> =>
  (
    await owner.query<{ id: string }>(
      `INSERT INTO employees (employee_code, full_name, work_email, department_id, status)
       VALUES ($1, 'Emp', $2, $3, 'active') RETURNING id`,
      [`E-${randomUUID()}`, `${randomUUID()}@example.test`, deptId],
    )
  ).rows[0]!.id;

const newCategory = async (): Promise<string> => {
  for (let i = 0; i < 10; i++) {
    const code = randomCode();
    const r = await owner.query<{ id: string }>(
      `INSERT INTO asset_categories (name, code) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id`,
      [`OA-${code}`, code],
    );
    if (r.rows[0]) return r.rows[0].id;
  }
  throw new Error('could not create category');
};

const snapshot = async (assetId: string) => ({
  asset: (await owner.query(`SELECT * FROM assets WHERE id = $1`, [assetId])).rows[0],
  assignments: (await owner.query(`SELECT * FROM asset_assignments WHERE asset_id = $1 ORDER BY id`, [assetId])).rows,
  history: Number((await owner.query(`SELECT count(*) n FROM asset_history WHERE asset_id = $1`, [assetId])).rows[0].n),
});

describe('Property 4: Only available assets can be assigned', () => {
  it('assigning a non-available asset returns 409 ASSET_NOT_AVAILABLE and changes nothing', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom('assigned', 'reserved', 'under_repair', 'lost', 'retired'),
        async (status) => {
          const categoryId = await newCategory();
          const holder = await newEmployee();
          const target = await newEmployee();
          const tag = `OA-${randomUUID()}`;
          let assetId: string;
          if (status === 'assigned') {
            ({ assetId } = await createAssignedAsset(owner, {
              categoryId,
              employeeId: holder,
              assignedBy: adminId,
              assetTag: tag,
            }));
          } else {
            const reason = status === 'lost' || status === 'retired' ? 'seeded reason' : null;
            assetId = (
              await owner.query<{ id: string }>(
                `INSERT INTO assets (asset_tag, category_id, name, condition, status, status_reason)
                 VALUES ($1, $2, 'A', 'good', $3, $4) RETURNING id`,
                [tag, categoryId, status, reason],
              )
            ).rows[0]!.id;
          }

          const before = await snapshot(assetId);
          const res = await admin.post('/api/assignments').send({ employeeId: target, assetTags: [tag] });
          expect(res.status).toBe(409);
          expect(res.body.error.code).toBe('ASSET_NOT_AVAILABLE');
          expect(await snapshot(assetId)).toEqual(before);
        },
      ),
      { numRuns: 20 },
    );
  }, 120_000);
});
