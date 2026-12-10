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
 * Feature: it-asset-management-system, Property 6: Reassignment preserves history
 * **Validates: Requirements 6.1, 6.5, 6.6, 6.7, 6.9**
 *
 * No truncation: each run creates its own category, asset and employees.
 */
const owner = ownerPool();
const storageDir = mkdtempSync(path.join(tmpdir(), 'itam-ra-'));
process.env.STORAGE_LOCAL_DIR = storageDir;
let app: Awaited<ReturnType<typeof createTestApp>>;
let admin: Awaited<ReturnType<typeof authenticatedClient>>;
let adminId: string;
let deptId: string;

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const randomCode = (): string => Array.from({ length: 5 }, () => LETTERS[Math.floor(Math.random() * 26)]).join('');
const text = fc.stringMatching(/^[A-Za-z0-9]{1,40}$/);

const conditionArb = fc.oneof(
  fc.constantFrom('new', 'good', 'fair').map((c) => ({ conditionAtReturn: c }) as Record<string, unknown>),
  text.map((d) => ({ conditionAtReturn: 'damaged', damageDetails: d }) as Record<string, unknown>),
);

async function newCategory(): Promise<string> {
  for (let i = 0; i < 5; i++) {
    const code = randomCode();
    const r = await owner.query<{ id: string }>(
      `INSERT INTO asset_categories (name, code) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id`,
      [`RA-${code}`, code],
    );
    if (r.rows[0]) return r.rows[0].id;
  }
  throw new Error('could not create category');
}

async function newEmployee(): Promise<string> {
  return (
    await owner.query<{ id: string }>(
      `INSERT INTO employees (employee_code, full_name, work_email, department_id, status)
       VALUES ($1, 'Emp', $2, $3, 'active') RETURNING id`,
      [`E-${randomUUID()}`, `${randomUUID()}@example.test`, deptId],
    )
  ).rows[0]!.id;
}

const num = (v: unknown): number => Number(v);

beforeAll(async () => {
  app = await createTestApp();
  const u = await createUser(owner, { roleKey: 'it_admin' });
  adminId = u.id;
  admin = await authenticatedClient(app, u);
  deptId = (await owner.query<{ id: string }>(`INSERT INTO departments (name) VALUES ($1) RETURNING id`, [`RA-${randomUUID()}`])).rows[0]!.id;
});

afterAll(async () => {
  await owner.end();
  rmSync(storageDir, { recursive: true, force: true });
});

describe('Property 6: Reassignment preserves history', () => {
  it('counts grow by one, the old assignment only gains returned_at, and history has return before assignment', async () => {
    await fc.assert(
      fc.asyncProperty(conditionArb, async (cond) => {
        const categoryId = await newCategory();
        const from = await newEmployee();
        const to = await newEmployee();
        const { assetId, assignmentId } = await createAssignedAsset(owner, { categoryId, employeeId: from, assignedBy: adminId });

        const counts = async () => ({
          asg: num((await owner.query(`SELECT count(*) n FROM asset_assignments WHERE asset_id = $1`, [assetId])).rows[0].n),
          ret: num((await owner.query(`SELECT count(*) n FROM asset_returns WHERE asset_id = $1`, [assetId])).rows[0].n),
        });
        const snapshot = async () =>
          (
            await owner.query(
              `SELECT to_jsonb(a) - 'returned_at' - 'updated_at' AS rest, returned_at FROM asset_assignments a WHERE id = $1`,
              [assignmentId],
            )
          ).rows[0];

        const c0 = await counts();
        const s0 = await snapshot();
        expect(s0.returned_at).toBeNull();

        const res = await admin.post('/api/reassignments').send({ assetId, newEmployeeId: to, ...cond });
        expect(res.status).toBe(201);

        const c1 = await counts();
        expect(c1.asg).toBe(c0.asg + 1);
        expect(c1.ret).toBe(c0.ret + 1);

        const s1 = await snapshot();
        expect(s1.returned_at).not.toBeNull();
        expect(s1.rest).toEqual(s0.rest);

        const hist = (
          await owner.query<{ event_type: string; ref_id: string; occurred_at: Date }>(
            `SELECT event_type, ref_id, occurred_at FROM asset_history
              WHERE asset_id = $1 AND event_type IN ('returned', 'reassigned')
              ORDER BY occurred_at ASC, id ASC`,
            [assetId],
          )
        ).rows;
        expect(hist.map((h) => h.event_type)).toEqual(['returned', 'reassigned']);
        expect(hist[0]!.ref_id).toBe(res.body.returnId);
        expect(hist[1]!.ref_id).toBe(res.body.assignmentId);
        expect(hist[0]!.occurred_at.getTime()).toBeLessThan(hist[1]!.occurred_at.getTime());
      }),
      { numRuns: 20 },
    );
  }, 120_000);

  it('concurrent reassignments carrying the seen assignmentId allow exactly one; the rest get 409 ASSET_NOT_ASSIGNED', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 2, max: 4 }), async (n) => {
        const categoryId = await newCategory();
        const from = await newEmployee();
        const targets = await Promise.all(Array.from({ length: n }, () => newEmployee()));
        const { assetId, assignmentId } = await createAssignedAsset(owner, { categoryId, employeeId: from, assignedBy: adminId });

        const results = await Promise.all(
          targets.map((to) =>
            admin.post('/api/reassignments').send({ assetId, newEmployeeId: to, assignmentId, conditionAtReturn: 'good' }),
          ),
        );
        expect(results.filter((r) => r.status === 201)).toHaveLength(1);
        for (const r of results.filter((x) => x.status !== 201)) {
          expect(r.status).toBe(409);
          expect(r.body.error.code).toBe('ASSET_NOT_ASSIGNED');
        }

        const asg = num((await owner.query(`SELECT count(*) n FROM asset_assignments WHERE asset_id = $1`, [assetId])).rows[0].n);
        const ret = num((await owner.query(`SELECT count(*) n FROM asset_returns WHERE asset_id = $1`, [assetId])).rows[0].n);
        const open = num(
          (await owner.query(`SELECT count(*) n FROM asset_assignments WHERE asset_id = $1 AND returned_at IS NULL`, [assetId])).rows[0].n,
        );
        expect(asg).toBe(2);
        expect(ret).toBe(1);
        expect(open).toBe(1);
      }),
      { numRuns: 8 },
    );
  }, 120_000);
});
