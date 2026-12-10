import { createUser } from './helpers/auth.js';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { getDashboard } from '../src/modules/dashboard/service.js';
import { appPool, ownerPool, truncateAndReseed } from './helpers/db.js';

// Task 12.1 (Requirements 9.8, 10.1, 10.5, 11.9): Phase 3 tables.
const owner = ownerPool();
const app = appPool();
let userA: string;
let userB: string;

const makeUser = async (): Promise<string> => (await createUser(owner, { roleKey: 'it_admin' })).id;
const notify = (key: string, extra = '') =>
  owner.query(
    `INSERT INTO notifications (type, severity, dedupe_key, title, message${extra ? ', resolved_at' : ''})
     VALUES ('low_stock', 'info', $1, 't', 'm'${extra ? ', now()' : ''}) RETURNING id`,
    [key],
  );

beforeEach(async () => {
  await truncateAndReseed(owner);
  userA = await makeUser();
  userB = await makeUser();
});
afterAll(async () => {
  await app.end();
  await owner.end();
});

describe('Phase 3 schema', () => {
  it('exposes the columns the dashboard reads', async () => {
    const cols = async (t: string) =>
      (await owner.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_name = $1`, [t],
      )).rows.map((r) => r.column_name);
    expect(await cols('notifications')).toEqual(
      expect.arrayContaining(['id', 'type', 'severity', 'title', 'message', 'ref_type', 'ref_id', 'created_at', 'resolved_at', 'dedupe_key']),
    );
    expect(await cols('notification_states')).toEqual(
      expect.arrayContaining(['notification_id', 'user_id', 'read_at', 'dismissed_at']),
    );
  });

  it('dedupe_key is unique only among unresolved notifications', async () => {
    await notify('k1');
    await expect(notify('k1')).rejects.toMatchObject({ code: '23505' });
    await owner.query(`UPDATE notifications SET resolved_at = now() WHERE dedupe_key = 'k1'`);
    await notify('k1');
    await notify('k1', 'resolved');
  });

  it('dashboard reads notifications with per-user state', async () => {
    const id = (await notify('k2')).rows[0].id;
    await owner.query(`INSERT INTO notification_states (notification_id, user_id, read_at) VALUES ($1, $2, now())`, [id, userA]);
    const a = await getDashboard(app, userA);
    const b = await getDashboard(app, userB);
    expect(a.notifications.unreadCount).toBe(0);
    expect(b.notifications.unreadCount).toBe(1);
  });

  it('rejects self-approval and unknown values', async () => {
    const ins = (by: string, decider: string | null, status = 'pending') =>
      owner.query(
        `INSERT INTO approval_requests (action, payload, status, requested_by, decided_by) VALUES ('retire', '{}', $3, $1, $2)`,
        [by, decider, status],
      );
    await expect(ins(userA, userA, 'approved')).rejects.toMatchObject({ code: '23514' });
    await ins(userA, userB, 'approved');
    await expect(ins(userA, null, 'bogus')).rejects.toMatchObject({ code: '23514' });
    await expect(
      owner.query(
        `INSERT INTO import_batches (kind, uploaded_by, original_name, rows, errors, summary, expires_at)
         VALUES ('bogus', $1, 'f.csv', '[]', '[]', '{}', now())`, [userA],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('app role can use the new tables; truncateAndReseed empties them', async () => {
    await app.query(
      `INSERT INTO import_batches (kind, uploaded_by, original_name, rows, errors, summary, expires_at)
       VALUES ('assets', $1, 'f.csv', '[]', '[]', '{}', now() + interval '1 hour')`, [userA],
    );
    await truncateAndReseed(owner);
    for (const t of ['notifications', 'notification_states', 'import_batches', 'approval_requests']) {
      expect((await owner.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n).toBe(0);
    }
  });
});
