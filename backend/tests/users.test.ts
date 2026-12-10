import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers/appFactory.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { ownerPool, truncateAndReseed } from './helpers/db.js';

const owner = ownerPool();
let app: Awaited<ReturnType<typeof createTestApp>>;
type Client = Awaited<ReturnType<typeof authenticatedClient>>;

beforeAll(async () => {
  app = await createTestApp();
});
beforeEach(async () => {
  await truncateAndReseed(owner);
});
afterAll(async () => {
  await owner.end();
});

/** Creates a user with `roleKey` and a logged-in client for it. */
async function actor(roleKey: string): Promise<{ id: string; email: string; client: Client }> {
  const creds = await createUser(owner, { roleKey });
  return { id: creds.id, email: creds.email, client: await authenticatedClient(app, creds) };
}
const target = async (roleKey: string) => (await createUser(owner, { roleKey })).id;
const roleOf = async (id: string) =>
  (await owner.query(`SELECT r.key, u.is_active FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = $1`, [id])).rows[0] as
    | { key: string; is_active: boolean }
    | undefined;
const body = (roleKey: string, n = Math.random().toString(36).slice(2, 8)) => ({
  email: `new-${n}@example.test`,
  fullName: 'New Person',
  roleKey,
  password: 'a-long-secret-pass1',
});

describe('who can open user management', () => {
  it('denies it_manager and viewer on every endpoint', async () => {
    const victim = await target('viewer');
    for (const role of ['it_manager', 'viewer']) {
      const { client } = await actor(role);
      expect((await client.get('/api/users')).status).toBe(403);
      expect((await client.post('/api/users').send(body('viewer'))).status).toBe(403);
      expect((await client.patch(`/api/users/${victim}`).send({ fullName: 'X' })).status).toBe(403);
      expect((await client.put(`/api/users/${victim}/role`).send({ roleKey: 'it_manager' })).status).toBe(403);
      expect((await client.post(`/api/users/${victim}/deactivate`)).status).toBe(403);
      expect((await client.delete(`/api/users/${victim}`)).status).toBe(403);
    }
    expect((await roleOf(victim))?.key).toBe('viewer');
  });

  it('tells the browser what each role may do (assignable roles and per-user capabilities)', async () => {
    const sa = await createUser(owner, { roleKey: 'super_admin' });
    const ia = await actor('it_admin');
    const v = await target('viewer');
    const list = await ia.client.get('/api/users');
    expect(list.status).toBe(200);
    expect(list.body.policy.canCreate).toBe(true);
    expect(list.body.policy.assignableRoles.map((r: { key: string }) => r.key)).toEqual(['it_manager', 'viewer']);
    const row = (id: string) => list.body.data.find((u: { id: string }) => u.id === id);
    expect(row(v).capabilities).toEqual({ edit: true, changeRole: true, changeStatus: true, resetPassword: true, delete: false });
    expect(Object.values(row(sa.id).capabilities)).toEqual([false, false, false, false, false]);
    expect(Object.values(row(ia.id).capabilities)).toEqual([false, false, false, false, false]);
    expect(row(ia.id).isSelf).toBe(true);

    const sup = await actor('super_admin');
    const all = await sup.client.get('/api/users');
    expect(all.body.policy.assignableRoles.map((r: { key: string }) => r.key)).toEqual(['super_admin', 'it_admin', 'it_manager', 'viewer']);
    const other = all.body.data.find((u: { id: string }) => u.id === ia.id);
    expect(other.capabilities).toEqual({ edit: true, changeRole: true, changeStatus: true, resetPassword: true, delete: true });
    const me = all.body.data.find((u: { id: string }) => u.id === sup.id);
    expect(me.capabilities).toEqual({ edit: true, changeRole: false, changeStatus: false, resetPassword: false, delete: false });
  });

  it('searches and filters', async () => {
    const sup = await actor('super_admin');
    await createUser(owner, { email: 'alice.search@example.test', roleKey: 'viewer' });
    await createUser(owner, { email: 'bob.other@example.test', roleKey: 'it_manager', isActive: false });
    expect((await sup.client.get('/api/users?q=alice')).body.total).toBe(1);
    expect((await sup.client.get('/api/users?roleKey=it_manager')).body.total).toBe(1);
    expect((await sup.client.get('/api/users?isActive=false')).body.total).toBe(1);
    expect((await sup.client.get('/api/users?roleKey=boss')).status).toBe(400);
  });
});

describe('IT Admin: regular users only', () => {
  it('creates and manages it_manager and viewer accounts', async () => {
    const { client } = await actor('it_admin');
    const created = await client.post('/api/users').send(body('viewer'));
    expect(created.status).toBe(201);
    expect(created.body.mustChangePassword).toBe(true);
    const id = created.body.id as string;
    expect((await client.patch(`/api/users/${id}`).send({ fullName: 'Renamed' })).body.fullName).toBe('Renamed');
    expect((await client.put(`/api/users/${id}/role`).send({ roleKey: 'it_manager' })).body.roleKey).toBe('it_manager');
    expect((await client.post(`/api/users/${id}/deactivate`)).body.isActive).toBe(false);
    expect((await client.post(`/api/users/${id}/activate`)).body.isActive).toBe(true);
    expect((await client.post(`/api/users/${id}/reset-password`).send({ newPassword: 'another-long-secret-2' })).status).toBe(204);
  });

  it('cannot create or promote anyone to it_admin or super_admin (privilege escalation)', async () => {
    const { client } = await actor('it_admin');
    for (const role of ['super_admin', 'it_admin']) {
      const res = await client.post('/api/users').send(body(role));
      expect(res.status, role).toBe(403);
      expect(res.body.error.code).toBe('ROLE_NOT_ASSIGNABLE');
    }
    const v = await target('viewer');
    for (const role of ['super_admin', 'it_admin']) {
      const res = await client.put(`/api/users/${v}/role`).send({ roleKey: role });
      expect(res.status, role).toBe(403);
    }
    expect((await roleOf(v))?.key).toBe('viewer');
    expect((await owner.query(`SELECT 1 FROM users u JOIN roles r ON r.id = u.role_id WHERE r.key = 'super_admin'`)).rowCount).toBe(0);
  });

  it('cannot touch super admins, other it_admins or itself', async () => {
    const ia = await actor('it_admin');
    const victims = [await target('super_admin'), await target('it_admin'), ia.id];
    for (const id of victims) {
      expect((await ia.client.patch(`/api/users/${id}`).send({ fullName: 'Hacked' })).status).toBe(403);
      expect((await ia.client.put(`/api/users/${id}/role`).send({ roleKey: 'viewer' })).status).toBe(403);
      expect((await ia.client.post(`/api/users/${id}/deactivate`)).status).toBe(403);
      expect((await ia.client.post(`/api/users/${id}/reset-password`).send({ newPassword: 'another-long-secret-2' })).status).toBe(403);
      expect((await ia.client.delete(`/api/users/${id}`)).status).toBe(403);
    }
    const names = await owner.query(`SELECT full_name FROM users WHERE id = ANY($1::uuid[])`, [victims]);
    expect(names.rows.every((r) => r.full_name === 'Test User')).toBe(true);
    expect((await roleOf(victims[0]!))?.key).toBe('super_admin');
  });

  it('cannot delete users', async () => {
    const { client } = await actor('it_admin');
    const v = await target('viewer');
    expect((await client.delete(`/api/users/${v}`)).status).toBe(403);
    expect(await roleOf(v)).toBeDefined();
  });
});

describe('Super Admin', () => {
  it('creates every role, changes roles, and audits each action with who and when', async () => {
    const sup = await actor('super_admin');
    const made: string[] = [];
    for (const role of ['super_admin', 'it_admin', 'it_manager', 'viewer']) {
      const res = await sup.client.post('/api/users').send(body(role));
      expect(res.status, role).toBe(201);
      made.push(res.body.id);
    }
    const id = made[3]!;
    expect((await sup.client.put(`/api/users/${id}/role`).send({ roleKey: 'it_admin' })).body.roleKey).toBe('it_admin');
    expect((await sup.client.patch(`/api/users/${id}`).send({ email: 'Moved@Example.Test' })).body.email).toBe('moved@example.test');
    expect((await sup.client.post(`/api/users/${id}/reset-password`).send({ newPassword: 'another-long-secret-2' })).status).toBe(204);
    expect((await sup.client.post(`/api/users/${id}/deactivate`)).body.isActive).toBe(false);

    const { rows } = await owner.query(
      `SELECT action, user_email, occurred_at, new_value, previous_value FROM audit_logs
        WHERE record_type = 'user' AND record_id = $1 ORDER BY id`,
      [id],
    );
    expect(rows.map((r) => r.action)).toEqual([
      'user_create', 'user_role_change', 'user_update', 'user_password_reset', 'user_deactivate',
    ]);
    expect(rows.every((r) => r.user_email === sup.email && r.occurred_at instanceof Date)).toBe(true);
    expect(JSON.stringify(rows)).not.toMatch(/secret|password_hash|\$argon/);
  });

  it('deletes an account with no history and records it; keeps accounts that have activity', async () => {
    const sup = await actor('super_admin');
    const fresh = await target('viewer');
    expect((await sup.client.delete(`/api/users/${fresh}`)).status).toBe(204);
    expect(await roleOf(fresh)).toBeUndefined();
    const del = await owner.query(`SELECT user_email FROM audit_logs WHERE action = 'user_delete' AND record_id = $1`, [fresh]);
    expect(del.rows[0]?.user_email).toBe(sup.email);

    const busy = await target('it_admin');
    const cat = (await owner.query(`SELECT id FROM asset_categories LIMIT 1`)).rows[0].id;
    await owner.query(
      `INSERT INTO assets (asset_tag, category_id, name, condition, created_by) VALUES ('T-1', $1, 'x', 'good', $2)`,
      [cat, busy],
    );
    const res = await sup.client.delete(`/api/users/${busy}`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('USER_HAS_ACTIVITY');
    expect(await roleOf(busy)).toBeDefined();
  });

  it('cannot change their own role, status or password, or delete themselves; can rename themselves', async () => {
    const me = await actor('super_admin');
    await createUser(owner, { roleKey: 'super_admin' });
    const url = `/api/users/${me.id}`;
    for (const res of [
      await me.client.put(`${url}/role`).send({ roleKey: 'viewer' }),
      await me.client.post(`${url}/deactivate`),
      await me.client.post(`${url}/reset-password`).send({ newPassword: 'another-long-secret-2' }),
      await me.client.delete(url),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('SELF_CHANGE_FORBIDDEN');
    }
    expect((await me.client.patch(url).send({ fullName: 'Me Renamed' })).status).toBe(200);
    expect((await roleOf(me.id))?.key).toBe('super_admin');
  });
});

describe('last active Super Admin', () => {
  it('two Super Admins cannot remove each other at the same time', async () => {
    const a = await actor('super_admin');
    const b = await actor('super_admin');
    const [r1, r2] = await Promise.all([
      a.client.post(`/api/users/${b.id}/deactivate`),
      b.client.post(`/api/users/${a.id}/deactivate`),
    ]);
    expect([r1.status, r2.status].filter((s) => s === 200)).toHaveLength(1);
    const active = await owner.query(
      `SELECT 1 FROM users u JOIN roles r ON r.id = u.role_id WHERE r.key = 'super_admin' AND u.is_active`,
    );
    expect(active.rowCount).toBe(1);
  });

  it('is enforced by the database itself, whatever tries to remove the last one', async () => {
    const only = await createUser(owner, { roleKey: 'super_admin' });
    const attempts = [
      `UPDATE users SET is_active = false WHERE id = $1`,
      `UPDATE users SET role_id = (SELECT id FROM roles WHERE key = 'viewer') WHERE id = $1`,
      `DELETE FROM users WHERE id = $1`,
    ];
    for (const sql of attempts) {
      await expect(owner.query(sql, [only.id])).rejects.toThrow(/LAST_SUPER_ADMIN/);
    }
    await createUser(owner, { roleKey: 'super_admin' });
    await owner.query(`UPDATE users SET is_active = false WHERE id = $1`, [only.id]);
    expect((await roleOf(only.id))?.is_active).toBe(false);
  });
});

describe('input validation', () => {
  it('rejects bad emails, short passwords, unknown roles, extra fields and duplicates', async () => {
    const { client } = await actor('super_admin');
    const ok = body('viewer', 'valid');
    expect((await client.post('/api/users').send({ ...ok, email: 'not-an-email' })).status).toBe(400);
    expect((await client.post('/api/users').send({ ...ok, password: 'short' })).status).toBe(400);
    expect((await client.post('/api/users').send({ ...ok, fullName: '   ' })).status).toBe(400);
    expect((await client.post('/api/users').send({ ...ok, roleKey: 'boss' })).status).toBe(400);
    expect((await client.post('/api/users').send({ ...ok, isActive: false })).status).toBe(400);
    expect((await client.post('/api/users').send(ok)).status).toBe(201);
    const dup = await client.post('/api/users').send({ ...ok, email: ok.email.toUpperCase() });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('EMAIL_IN_USE');
    expect((await client.get('/api/users/not-a-uuid')).status).toBe(400);
    expect((await client.get('/api/users/00000000-0000-4000-8000-000000000000')).status).toBe(404);
  });

  it('exposes no role editing endpoints', async () => {
    const { client } = await actor('super_admin');
    for (const res of [await client.post('/api/roles').send({}), await client.put('/api/users/roles').send({})]) {
      expect(res.status).toBeGreaterThanOrEqual(400);
    }
    expect((await client.get('/api/users/roles')).body.data).toHaveLength(4);
  });
});