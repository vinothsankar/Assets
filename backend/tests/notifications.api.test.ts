import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers/appFactory.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { ownerPool, truncateAndReseed } from './helpers/db.js';

// Task 15.2 (Requirements 10.4, 10.5, 10.9).
const owner = ownerPool();
let app: Awaited<ReturnType<typeof createTestApp>>;
let a: Awaited<ReturnType<typeof authenticatedClient>>;
let b: Awaited<ReturnType<typeof authenticatedClient>>;
let admin: Awaited<ReturnType<typeof authenticatedClient>>;
let n = 0;

async function notif(type = 'low_stock', resolved = false) {
  const i = ++n;
  return (
    await owner.query<{ id: string }>(
      `INSERT INTO notifications (type, dedupe_key, title, message, resolved_at)
       VALUES ($1, $2, 'T', 'M', $3) RETURNING id`,
      [type, `k-${i}`, resolved ? new Date() : null],
    )
  ).rows[0]!.id;
}

beforeAll(async () => {
  app = await createTestApp();
});
beforeEach(async () => {
  await truncateAndReseed(owner);
  a = await authenticatedClient(app, await createUser(owner, { roleKey: 'viewer' }));
  b = await authenticatedClient(app, await createUser(owner, { roleKey: 'viewer' }));
  admin = await authenticatedClient(app, await createUser(owner, { roleKey: 'it_admin' }));
});
afterAll(async () => {
  await owner.end();
});

describe('notifications API', () => {
  it('lists unresolved notifications with unread count, filters and pagination', async () => {
    await notif('low_stock');
    await notif('missing_info');
    await notif('low_stock', true);
    const res = await a.get('/api/notifications');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ total: 2, unreadCount: 2, page: 1 });
    expect(res.body.data[0]).toMatchObject({ isRead: false, isDismissed: false });
    expect((await a.get('/api/notifications?type=missing_info')).body.total).toBe(1);
    const p = await a.get('/api/notifications?pageSize=1&page=2');
    expect(p.body.data).toHaveLength(1);
    expect(p.body.total).toBe(2);
    expect((await a.get('/api/notifications?type=bogus')).status).toBe(400);
  });

  it('keeps read and dismissed state per user and is idempotent', async () => {
    const id = await notif();
    const other = await notif('missing_info');
    const r1 = await a.post(`/api/notifications/${id}/read`);
    expect(r1.status).toBe(200);
    expect(r1.body.isRead).toBe(true);
    const r2 = await a.post(`/api/notifications/${id}/read`);
    expect(r2.body.readAt).toBe(r1.body.readAt);

    const la = await a.get('/api/notifications');
    expect(la.body.unreadCount).toBe(1);
    expect((await a.get('/api/notifications?unread=true')).body.total).toBe(1);
    expect((await a.get('/api/notifications?unread=false')).body.total).toBe(1);
    const lb = await b.get('/api/notifications');
    expect(lb.body.unreadCount).toBe(2);
    expect(lb.body.data.every((d: { isRead: boolean }) => !d.isRead)).toBe(true);

    await a.post(`/api/notifications/${other}/dismiss`).expect(200);
    await a.post(`/api/notifications/${other}/dismiss`).expect(200);
    expect((await a.get('/api/notifications')).body.total).toBe(1);
    const withDismissed = await a.get('/api/notifications?includeDismissed=true');
    expect(withDismissed.body.total).toBe(2);
    expect(withDismissed.body.data.find((d: { id: string }) => d.id === other).isDismissed).toBe(true);
    expect((await b.get('/api/notifications')).body.total).toBe(2);
    const rows = await owner.query(`SELECT 1 FROM notification_states WHERE notification_id = $1`, [other]);
    expect(rows.rowCount).toBe(1);
  });

  it('returns 404 for unknown, malformed and resolved ids', async () => {
    const resolved = await notif('low_stock', true);
    for (const id of ['00000000-0000-4000-8000-000000000000', 'nope', resolved]) {
      expect((await a.post(`/api/notifications/${id}/read`)).status).toBe(404);
      expect((await a.post(`/api/notifications/${id}/dismiss`)).status).toBe(404);
    }
    const st = await owner.query(`SELECT 1 FROM notification_states`);
    expect(st.rowCount).toBe(0);
  });

  it('hides a notification once it resolves', async () => {
    const id = await notif();
    await a.post(`/api/notifications/${id}/read`).expect(200);
    await owner.query(`UPDATE notifications SET resolved_at = now() WHERE id = $1`, [id]);
    expect((await a.get('/api/notifications?includeDismissed=true')).body.total).toBe(0);
  });

  it('enforces permissions and supports refresh for managers', async () => {
    const noPerm = await authenticatedClient(app, await createUser(owner, { roleKey: 'it_manager' }));
    expect((await noPerm.post('/api/notifications/refresh')).status).toBe(403);
    expect((await a.post('/api/notifications/refresh')).status).toBe(403);
    expect((await admin.post('/api/notifications/refresh')).status).toBe(403);
    const sa = await authenticatedClient(app, await createUser(owner, { roleKey: 'super_admin' }));
    const res = await sa.post('/api/notifications/refresh');
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('total');
  });
});
