import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers/appFactory.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { ownerPool } from './helpers/db.js';

/**
 * Feature: it-asset-management-system, Property 12: Serial uniqueness
 * **Validates: Requirements 1.9, 9.9**
 *
 * Uses fresh categories per run (no truncation) so it can share the test database
 * with other test files running in parallel.
 */
const owner = ownerPool();
let app: Awaited<ReturnType<typeof createTestApp>>;
let admin: Awaited<ReturnType<typeof authenticatedClient>>;

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const randomCode = (): string =>
  Array.from({ length: 5 }, () => LETTERS[Math.floor(Math.random() * 26)]).join('');

async function newCategory(): Promise<{ id: string }> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = randomCode();
    const r = await owner.query<{ id: string }>(
      `INSERT INTO asset_categories (name, code) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id`,
      [`SU-${code}`, code],
    );
    if (r.rows[0]) return { id: r.rows[0].id };
  }
  throw new Error('could not create a unique category');
}

const counter = async (id: string): Promise<number> =>
  (await owner.query<{ last_value: number }>('SELECT last_value FROM asset_id_counters WHERE category_id = $1', [id]))
    .rows[0]!.last_value;

const snapshot = async (categoryId: string) =>
  (await owner.query('SELECT * FROM assets WHERE category_id = $1 ORDER BY asset_tag', [categoryId])).rows;

beforeAll(async () => {
  app = await createTestApp();
  admin = await authenticatedClient(app, await createUser(owner, { roleKey: 'it_admin' }));
});
afterAll(async () => {
  await owner.end();
});

const baseArb = fc.stringMatching(/^[A-Za-z0-9-]{1,20}$/);
const spaceArb = fc.stringMatching(/^[ \t]{0,3}$/);
const variantArb = fc.record({
  flips: fc.array(fc.boolean(), { minLength: 40, maxLength: 40 }),
  pre: spaceArb,
  post: spaceArb,
});

describe('Property 12: Serial uniqueness', () => {
  it('a case/whitespace variant of an existing serial is rejected with 409, consumes no tag and changes nothing', async () => {
    await fc.assert(
      fc.asyncProperty(baseArb, variantArb, fc.boolean(), async (base, v, sameCategory) => {
        const cat = await newCategory();
        const other = sameCategory ? cat : await newCategory();
        // Unique per run so serials never collide with other tests' data.
        const serial = `${randomUUID().slice(0, 8)}-${base}`;
        const variant =
          v.pre + [...serial].map((c, i) => (v.flips[i % v.flips.length] ? c.toUpperCase() : c.toLowerCase())).join('') + v.post;

        const first = await admin.post('/api/assets').send({ categoryId: cat.id, name: 'First', serialNumber: serial });
        expect(first.status).toBe(201);

        const before = [await snapshot(cat.id), await snapshot(other.id)];
        const countersBefore = [await counter(cat.id), await counter(other.id)];

        const second = await admin.post('/api/assets').send({ categoryId: other.id, name: 'Second', serialNumber: variant });

        expect(second.status).toBe(409);
        expect(second.body.error.code).toBe('DUPLICATE_SERIAL');
        expect([await counter(cat.id), await counter(other.id)]).toEqual(countersBefore);
        expect([await snapshot(cat.id), await snapshot(other.id)]).toEqual(before);
      }),
      { numRuns: 20 },
    );
  }, 120_000);
});
