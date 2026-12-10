import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { commitBatch, createPreview } from '../src/modules/imports/service.js';
import type { RawRow } from '../src/modules/imports/validate.js';
import { createUser } from './helpers/auth.js';
import { ownerPool } from './helpers/db.js';

/**
 * Feature: it-asset-management-system, Property 13: Import preview is side-effect free
 * **Validates: Requirements 9.8, 9.9, 9.11, 18.5**
 *
 * Uses fresh categories per run (no truncation) so it can share the test database
 * with other test files running in parallel.
 */
const owner = ownerPool();
let userId: string;
let email: string;

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const randomCode = (): string =>
  Array.from({ length: 5 }, () => LETTERS[Math.floor(Math.random() * 26)]).join('');

async function newCategory(): Promise<{ id: string; code: string }> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = randomCode();
    const r = await owner.query<{ id: string }>(
      `INSERT INTO asset_categories (name, code) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id`,
      [`IP-${code}`, code],
    );
    if (r.rows[0]) return { id: r.rows[0].id, code };
  }
  throw new Error('could not create a unique category');
}

const counter = async (id: string): Promise<number> =>
  (await owner.query<{ last_value: number }>('SELECT last_value FROM asset_id_counters WHERE category_id = $1', [id]))
    .rows[0]!.last_value;

const snapshot = async (categoryId: string) =>
  (await owner.query('SELECT * FROM assets WHERE category_id = $1 ORDER BY asset_tag', [categoryId])).rows;

beforeAll(async () => {
  const u = await createUser(owner, { roleKey: 'it_admin' });
  userId = u.id;
  email = u.email;
});
afterAll(async () => {
  await owner.end();
});

// Each row picks a serial slot (or none) and a letter-case pattern.
const rowSpecArb = fc.record({
  slot: fc.option(fc.integer({ min: 0, max: 3 }), { nil: undefined }),
  upper: fc.boolean(),
});

const makeRows = (code: string, specs: { slot: number | undefined; upper: boolean }[], tag: string): RawRow[] =>
  specs.map((s, i) => {
    const serial = s.slot === undefined ? '' : `${tag}-sn${s.slot}`;
    return {
      row: i + 2,
      values: {
        categoryCode: code,
        name: `Item ${i}`,
        brand: '',
        model: '',
        serialNumber: s.upper ? serial.toUpperCase() : serial.toLowerCase(),
        condition: '',
        officeLocation: '',
        storageLocation: '',
        warrantyStart: '',
        warrantyExpiry: '',
        specifications: '',
        remarks: '',
      },
    };
  });

describe('Property 13: Import preview is side-effect free', () => {
  it('preview changes nothing, flags later duplicate serials, and valid-only commit saves exactly the clean rows', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(rowSpecArb, { minLength: 1, maxLength: 8 }), async (specs) => {
        const cat = await newCategory();
        const rows = makeRows(cat.code, specs, randomUUID().slice(0, 8));

        // Expected: a row is clean unless an earlier row used the same serial (case-insensitive).
        const seen = new Set<string>();
        const expectedErrorRows: number[] = [];
        const expectedValidRows: number[] = [];
        for (const r of rows) {
          const s = r.values.serialNumber!.toLowerCase();
          if (s && seen.has(s)) expectedErrorRows.push(r.row);
          else {
            if (s) seen.add(s);
            expectedValidRows.push(r.row);
          }
        }

        const assetsBefore = await snapshot(cat.id);
        const counterBefore = await counter(cat.id);

        const preview = await createPreview(owner, 'assets', userId, 'test.xlsx', rows);

        expect(await snapshot(cat.id)).toEqual(assetsBefore);
        expect(await counter(cat.id)).toBe(counterBefore);
        expect(preview.errors.filter((e) => e.column === 'Serial Number').map((e) => e.row)).toEqual(expectedErrorRows);
        expect(preview.errors.map((e) => e.row)).toEqual(expectedErrorRows);
        expect(preview.validRows).toBe(expectedValidRows.length);

        const result = await commitBatch(
          owner,
          preview.batchId,
          'valid_only',
          { id: userId, email, permissions: new Set(['assets.import']) },
          { ip: null, userAgent: null, requestId: randomUUID() },
        );

        expect(result.savedCount).toBe(expectedValidRows.length);
        expect(result.skipped.map((s) => s.row)).toEqual(expectedErrorRows);
        const saved = await snapshot(cat.id);
        expect(saved.map((a: any) => a.name).sort()).toEqual(
          expectedValidRows.map((n) => `Item ${n - 2}`).sort(),
        );
        expect(await counter(cat.id)).toBe(counterBefore + expectedValidRows.length);
      }),
      { numRuns: 20 },
    );
  }, 180_000);
});
