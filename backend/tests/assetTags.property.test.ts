import fc from 'fast-check';
import { afterAll, describe, expect, it } from 'vitest';
import { withTx } from '../src/db/tx.js';
import { allocateAssetTags, formatAssetTag } from '../src/domain/tagAllocator.js';
import { appPool, ownerPool } from './helpers/db.js';

/**
 * Feature: it-asset-management-system, Property 1: Unique tag
 * **Validates: Requirements 1.4, 1.5, 1.6, 1.7**
 *
 * Uses fresh, randomly coded categories per run (no truncation) so it can share the
 * test database with other test files running in parallel.
 */
const pool = appPool();
const owner = ownerPool();
afterAll(async () => {
  await pool.end();
  await owner.end();
});

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const randomCode = (): string =>
  Array.from({ length: 5 }, () => LETTERS[Math.floor(Math.random() * 26)]).join('');

async function newCategory(): Promise<{ id: string; code: string }> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = randomCode();
    const r = await owner.query<{ id: string }>(
      `INSERT INTO asset_categories (name, code) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id`,
      [`PT-${code}`, code],
    );
    if (r.rows[0]) return { id: r.rows[0].id, code };
  }
  throw new Error('could not create a unique category');
}

const counter = async (id: string): Promise<number> =>
  (await owner.query<{ last_value: number }>('SELECT last_value FROM asset_id_counters WHERE category_id = $1', [id]))
    .rows[0]!.last_value;

const batchArb = fc.record({
  cat: fc.nat(2),
  n: fc.integer({ min: 1, max: 15 }),
  fail: fc.boolean(),
});

describe('Property 1: Unique tag', () => {
  it('parallel batches give unique consecutive tags; failures roll back; retired assets keep tags', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 3 }),
        fc.array(batchArb, { minLength: 1, maxLength: 12 }),
        fc.array(fc.nat(1000), { maxLength: 20 }),
        async (catCount, batches, retirePicks) => {
          const cats = await Promise.all(Array.from({ length: catCount }, newCategory));
          const planned = batches.map((b) => ({ ...b, category: cats[b.cat % catCount]! }));

          const results = await Promise.all(
            planned.map(async (b) => {
              try {
                const tags = await withTx(pool, async (tx) => {
                  const t = await allocateAssetTags(tx, b.category.id, b.n);
                  for (const tag of t) {
                    await tx.query(
                      `INSERT INTO assets (asset_tag, category_id, name, condition) VALUES ($1, $2, 'PT asset', 'new')`,
                      [tag, b.category.id],
                    );
                  }
                  if (b.fail) throw new Error('injected failure');
                  return t;
                });
                return { b, tags };
              } catch (e) {
                expect((e as Error).message).toBe('injected failure');
                return { b, tags: null };
              }
            }),
          );

          const succeeded = results.filter((r) => r.tags !== null);
          for (const cat of cats) {
            const mine = succeeded.filter((r) => r.b.category.id === cat.id);
            const issued = mine.flatMap((r) => r.tags!);
            const total = mine.reduce((s, r) => s + r.b.n, 0);

            // Unique, and exactly 1..total with no gaps (failed batches left no hole).
            expect(new Set(issued).size).toBe(issued.length);
            expect([...issued].sort()).toEqual(Array.from({ length: total }, (_, i) => formatAssetTag(cat.code, i + 1)));
            // Each batch is itself consecutive.
            for (const r of mine) {
              const nums = r.tags!.map((t) => Number(t.slice(-4)));
              expect(nums).toEqual(Array.from({ length: r.b.n }, (_, i) => nums[0]! + i));
            }
            expect(await counter(cat.id)).toBe(total);
            const stored = await owner.query<{ n: number }>(
              'SELECT count(*)::int AS n FROM assets WHERE category_id = $1',
              [cat.id],
            );
            expect(stored.rows[0]!.n).toBe(total);
          }

          // Retire some assets; their tags stay and are never reissued.
          const all = succeeded.flatMap((r) => r.tags!);
          const retired = [...new Set(retirePicks.filter(() => all.length > 0).map((p) => all[p % all.length]!))];
          for (const tag of retired) {
            await owner.query(`UPDATE assets SET status = 'retired', status_reason = 'end of life' WHERE asset_tag = $1`, [tag]);
          }
          if (retired.length > 0) {
            const r = await owner.query<{ asset_tag: string }>(
              `SELECT asset_tag FROM assets WHERE status = 'retired' AND asset_tag = ANY($1::text[])`,
              [retired],
            );
            expect(r.rows.map((x) => x.asset_tag).sort()).toEqual([...retired].sort());
          }

          // The next allocation continues after the highest issued number.
          for (const cat of cats) {
            const total = succeeded.filter((r) => r.b.category.id === cat.id).reduce((s, r) => s + r.b.n, 0);
            const next = await withTx(pool, (tx) => allocateAssetTags(tx, cat.id, 2));
            expect(next).toEqual([formatAssetTag(cat.code, total + 1), formatAssetTag(cat.code, total + 2)]);
            expect(all).not.toContain(next[0]);
          }
        },
      ),
      { numRuns: 15 },
    );
  }, 120_000);
});
