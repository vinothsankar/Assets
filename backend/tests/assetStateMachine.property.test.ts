import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ALLOWED_TRANSITIONS,
  ASSET_STATUSES,
  assertTransition,
  canTransition,
  type AssetStatus,
} from '../src/domain/assetStateMachine.js';
import { ownerPool, truncateAndReseed } from './helpers/db.js';

/** Expected table, written independently of the implementation. */
const EXPECTED: ReadonlyArray<readonly [AssetStatus, AssetStatus]> = [
  ['available', 'assigned'],
  ['available', 'reserved'],
  ['available', 'under_repair'],
  ['available', 'lost'],
  ['available', 'retired'],
  ['assigned', 'available'],
  ['assigned', 'under_repair'],
  ['assigned', 'lost'],
  ['assigned', 'retired'],
  ['reserved', 'available'],
  ['under_repair', 'available'],
  ['under_repair', 'lost'],
  ['under_repair', 'retired'],
  ['lost', 'available'],
  ['lost', 'retired'],
];
const key = (f: string, t: string) => `${f}->${t}`;
const expectedSet = new Set(EXPECTED.map(([f, t]) => key(f, t)));
const status = fc.constantFrom(...ASSET_STATUSES);

const owner = ownerPool();
let dbPairs: Set<string>;

beforeAll(async () => {
  await truncateAndReseed(owner);
  const r = await owner.query<{ from_status: string; to_status: string }>(
    'SELECT from_status, to_status FROM asset_status_transitions',
  );
  dbPairs = new Set(r.rows.map((x) => key(x.from_status, x.to_status)));
});
afterAll(async () => {
  await owner.end();
});

/** Feature: it-asset-management-system, Property 7: State machine closure. Validates: Requirements 11.1, 11.2, 11.3 */
describe('Property 7: State machine closure', () => {
  it('has six statuses and a 6x6 grid matching the expected table', () => {
    expect(ASSET_STATUSES).toHaveLength(6);
    let allowed = 0;
    for (const f of ASSET_STATUSES) {
      for (const t of ASSET_STATUSES) {
        expect(canTransition(f, t), key(f, t)).toBe(expectedSet.has(key(f, t)));
        if (canTransition(f, t)) allowed++;
      }
    }
    expect(allowed).toBe(EXPECTED.length);
  });

  it('assertTransition throws iff the pair is not allowed (any pair)', () => {
    fc.assert(
      fc.property(status, status, (f, t) => {
        const ok = expectedSet.has(key(f, t));
        if (ok) {
          expect(() => assertTransition(f, t)).not.toThrow();
        } else {
          expect(() => assertTransition(f, t)).toThrow();
        }
      }),
    );
  });

  it('matches the asset_status_transitions table in the database exactly', () => {
    const code = new Set<string>();
    for (const f of ASSET_STATUSES) for (const t of ALLOWED_TRANSITIONS[f]) code.add(key(f, t));
    expect(dbPairs).toEqual(code);
    fc.assert(
      fc.property(status, status, (f, t) => {
        expect(canTransition(f, t)).toBe(dbPairs.has(key(f, t)));
      }),
    );
  });

  it('retired has no outgoing transition in code or database', () => {
    expect(ALLOWED_TRANSITIONS.retired).toHaveLength(0);
    fc.assert(
      fc.property(status, (t) => {
        expect(canTransition('retired', t)).toBe(false);
        expect(dbPairs.has(key('retired', t))).toBe(false);
        expect(() => assertTransition('retired', t)).toThrow();
      }),
    );
  });
});
