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
 * Feature: it-asset-management-system, Property 5: Return closes, never deletes
 * **Validates: Requirements 5.1, 5.2, 5.3**
 *
 * No truncation: each run creates its own category, asset and employee.
 */
const owner = ownerPool();
const storageDir = mkdtempSync(path.join(tmpdir(), 'itam-rc-'));
process.env.STORAGE_LOCAL_DIR = storageDir;
let app: Awaited<ReturnType<typeof createTestApp>>;
let admin: Awaited<ReturnType<typeof authenticatedClient>>;
let adminId: string;
let deptId: string;

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const randomCode = (): string => Array.from({ length: 5 }, () => LETTERS[Math.floor(Math.random() * 26)]).join('');
const text = fc.stringMatching(/^[A-Za-z0-9]{1,40}$/);

type Scenario =
  | { kind: 'new' | 'good' | 'fair' }
  | { kind: 'damaged'; details: string }
  | { kind: 'lost'; reason: string };

const scenarioArb: fc.Arbitrary<Scenario> = fc.oneof(
  fc.constantFrom('new', 'good', 'fair').map((kind) => ({ kind }) as Scenario),
  text.map((details) => ({ kind: 'damaged', details }) as Scenario),
  text.map((reason) => ({ kind: 'lost', reason }) as Scenario),
);

const bodyFor = (assignmentId: string, s: Scenario): Record<string, unknown> => {
  if (s.kind === 'damaged') return { assignmentId, conditionAtReturn: 'damaged', damageDetails: s.details };
  if (s.kind === 'lost') return { assignmentId, conditionAtReturn: 'lost', reason: s.reason };
  return { assignmentId, conditionAtReturn: s.kind };
};

beforeAll(async () => {
  app = await createTestApp();
  const u = await createUser(owner, { roleKey: 'it_admin' });
  adminId = u.id;
  admin = await authenticatedClient(app, u);
  deptId = (await owner.query<{ id: string }>(`INSERT INTO departments (name) VALUES ($1) RETURNING id`, [`RC-${randomUUID()}`])).rows[0]!.id;
});

afterAll(async () => {
  await owner.end();
  rmSync(storageDir, { recursive: true, force: true });
});

describe('Property 5: Return closes, never deletes', () => {
  it('a return keeps the assignment row (closed), creates one return row, and a second return is rejected', async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async (scenario) => {
        let categoryId: string | undefined;
        for (let i = 0; i < 5 && !categoryId; i++) {
          const code = randomCode();
          const r = await owner.query<{ id: string }>(
            `INSERT INTO asset_categories (name, code) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id`,
            [`RC-${code}`, code],
          );
          categoryId = r.rows[0]?.id;
        }
        expect(categoryId).toBeDefined();
        const employeeId = (
          await owner.query<{ id: string }>(
            `INSERT INTO employees (employee_code, full_name, work_email, department_id, status)
             VALUES ($1, 'Emp', $2, $3, 'active') RETURNING id`,
            [`E-${randomUUID()}`, `${randomUUID()}@example.test`, deptId],
          )
        ).rows[0]!.id;
        const { assignmentId } = await createAssignedAsset(owner, { categoryId: categoryId!, employeeId, assignedBy: adminId });

        const snapshot = async () =>
          (
            await owner.query(
              `SELECT to_jsonb(a) - 'returned_at' - 'updated_at' AS rest, returned_at FROM asset_assignments a WHERE id = $1`,
              [assignmentId],
            )
          ).rows;
        const retCount = async () =>
          Number((await owner.query(`SELECT count(*) AS n FROM asset_returns WHERE assignment_id = $1`, [assignmentId])).rows[0].n);

        const before = await snapshot();
        expect(before).toHaveLength(1);
        expect(before[0].returned_at).toBeNull();

        const first = await admin.post('/api/returns').send(bodyFor(assignmentId, scenario));
        expect(first.status).toBe(201);

        const after = await snapshot();
        expect(after).toHaveLength(1);
        expect(after[0].returned_at).not.toBeNull();
        expect(after[0].rest).toEqual(before[0].rest);
        expect(await retCount()).toBe(1);

        const second = await admin.post('/api/returns').send(bodyFor(assignmentId, { kind: 'good' }));
        expect(second.status).toBe(409);
        expect(second.body.error.code).toBe('ALREADY_RETURNED');

        const final = await snapshot();
        expect(final).toEqual(after);
        expect(await retCount()).toBe(1);
      }),
      { numRuns: 25 },
    );
  }, 120_000);
});
