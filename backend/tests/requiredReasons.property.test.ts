import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers/appFactory.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { ownerPool } from './helpers/db.js';

/**
 * Feature: it-asset-management-system, Property 8: Reason required
 * **Validates: Requirements 11.4, 11.5**
 *
 * No truncation: each run creates its own category and assets, and only inspects those.
 */
const owner = ownerPool();
let app: Awaited<ReturnType<typeof createTestApp>>;
let admin: Awaited<ReturnType<typeof authenticatedClient>>;

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const randomCode = (): string => Array.from({ length: 5 }, () => LETTERS[Math.floor(Math.random() * 26)]).join('');

beforeAll(async () => {
  app = await createTestApp();
  admin = await authenticatedClient(app, await createUser(owner, { roleKey: 'it_admin' }));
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
async function newAsset(categoryId: string): Promise<string> {
  return (
    await owner.query<{ id: string }>(
      `INSERT INTO assets (asset_tag, category_id, name, condition) VALUES ($1, $2, 'PT asset', 'good') RETURNING id`,
      [`T-${randomUUID()}`, categoryId],
    )
  ).rows[0]!.id;
}
interface Snap {
  status: string;
  status_reason: string | null;
  version: number;
}
async function snap(id: string): Promise<Snap> {
  return (await owner.query<Snap>(`SELECT status, status_reason, version FROM assets WHERE id = $1`, [id])).rows[0]!;
}

// Characters removed by String.prototype.trim (tabs, newlines, unicode spaces).
const WS = ['\t', '\n', '\r', '\v', '\f', ' ', '\u00a0', '\u1680', '\u2000', '\u2003', '\u2009', '\u200a', '\u2028', '\u2029', '\u202f', '\u205f', '\u3000', '\ufeff'];
const wsString = fc.array(fc.constantFrom(...WS), { maxLength: 12 }).map((a) => a.join(''));
const blankReason = fc.oneof(
  wsString.map((v) => ({ present: true as const, v })),
  fc.constant({ present: false as const, v: '' }),
  fc.constant({ present: true as const, v: null as unknown as string }),
);
const goodReason = fc
  .tuple(wsString, fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9 ,.-]{0,40}[A-Za-z0-9]$/), wsString)
  .map(([a, m, b]) => ({ raw: `${a}${m}${b}`, trimmed: m }));
const targetArb = fc.constantFrom('lost' as const, 'retired' as const);

describe('Property 8: Reason required', () => {
  it('blank/missing reasons are rejected with 422 and leave the asset unchanged (status endpoint)', async () => {
    const cat = await newCategory();
    await fc.assert(
      fc.asyncProperty(targetArb, blankReason, async (target, reason) => {
        const id = await newAsset(cat);
        const before = await snap(id);
        const body: Record<string, unknown> = { status: target };
        if (reason.present) body.reason = reason.v;
        const res = await admin.post(`/api/assets/${id}/status`).send(body);
        expect(res.status).toBe(422);
        expect(await snap(id)).toEqual(before);
      }),
      { numRuns: 30 },
    );
  }, 180_000);

  it('blank/missing reasons are rejected with 422 and leave the assets unchanged (bulk update)', async () => {
    const cat = await newCategory();
    await fc.assert(
      fc.asyncProperty(targetArb, blankReason, async (target, reason) => {
        const ids = [await newAsset(cat), await newAsset(cat)];
        const before = await Promise.all(ids.map(snap));
        const body: Record<string, unknown> = { assetIds: ids, status: target };
        if (reason.present) body.reason = reason.v;
        const res = await admin.post('/api/assets/bulk-update').send(body);
        expect(res.status).toBe(422);
        expect(await Promise.all(ids.map(snap))).toEqual(before);
      }),
      { numRuns: 20 },
    );
  }, 180_000);

  it('assets reaching lost/retired always hold the non-empty trimmed reason', async () => {
    const cat = await newCategory();
    await fc.assert(
      fc.asyncProperty(targetArb, goodReason, fc.boolean(), async (target, reason, bulk) => {
        const id = await newAsset(cat);
        const res = bulk
          ? await admin.post('/api/assets/bulk-update').send({ assetIds: [id], status: target, reason: reason.raw })
          : await admin.post(`/api/assets/${id}/status`).send({ status: target, reason: reason.raw });
        expect(res.status).toBe(200);
        const after = await snap(id);
        expect(after.status).toBe(target);
        expect(after.status_reason).toBe(reason.trimmed);
        expect(after.status_reason!.length).toBeGreaterThan(0);
        expect(after.status_reason).toBe(after.status_reason!.trim());
        expect(after.version).toBe(2);
      }),
      { numRuns: 30 },
    );
  }, 180_000);
});
