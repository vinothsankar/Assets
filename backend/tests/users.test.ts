import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers/appFactory.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { ownerPool, truncateAndReseed } from './helpers/db.js';

const owner = ownerPool();
let app: Awaited<ReturnType<typeof createTestApp>>;

beforeAll(async () => {
  app = await createTestApp();
});
beforeEach(async () => {
  await truncateAndReseed(owner);
});
afterAll(async () => {
  await owner.end();
});

const as = (roleKey: string) => createUser(owner, { roleKey }).then((u) => authenticatedClient(app, u));

describe('/api/users', () => {
  it('denies user management to every role except super_admin', async () => {
    for (const role of ['it_admin', 'it_manager', 'viewer']) {
      const c = await as(role);
      expect((await c.get('/api/users')).status).toBe(403);
      expect((await c.post('/api/users').send({})).status).toBe(403);
    }
  });

  it('creates, edits, changes role, resets password and deactivates with audit entries lacking passwords', async () => {
    const admin = await createUser(owner, { roleKey: 'super_admin' });
    const c = await authenticatedClient(app, admin);
    const created = await c
      .post('/api/users')
      .send({ email: 'New.Person@example.test', fullName: 'New Person', roleKey: 'viewer', password: 'a-long-secret-pass1' });
    expect(created.status).toBe(201);
    expect(created.body.email).toBe('new.person@example.test');
    const id = created.body.id as string;

    expect((await c.patch(`/api/users/${id}`).send({ fullName: 'Renamed' })).status).toBe(200);
    expect((await c.put(`/api/users/${id}/role`).send({ roleKey: 'it_admin' })).body.roleKey).toBe('it_admin');
    expect((await c.post(`/api/users/${id}/reset-password`).send({ newPassword: 'another-long-secret-2' })).status).toBe(204);
    expect((await c.post(`/api/users/${id}/deactivate`)).body.isActive).toBe(false);

    const { rows } = await owner.query(
      `SELECT action, new_value, previous_value, user_email FROM audit_logs WHERE record_type = 'user' AND record_id = $1 ORDER BY id`,
      [id],
    );
    expect(rows.map((r) => r.action)).toEqual([
      'user_create', 'user_update', 'user_role_change', 'user_password_reset', 'user_deactivate',
    ]);
    expect(rows.every((r) => r.user_email === admin.email)).toBe(true);
    expect(JSON.stringify(rows)).not.toMatch(/secret|password_hash|\$argon/);
  });

  it('rejects removing the last active super_admin and applies role changes to existing sessions', async () => {
    const admin = await createUser(owner, { roleKey: 'super_admin' });
    const c = await authenticatedClient(app, admin);
    for (const res of [
      await c.post(`/api/users/${admin.id}/deactivate`),
      await c.put(`/api/users/${admin.id}/role`).send({ roleKey: 'viewer' }),
    ]) {
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('LAST_SUPER_ADMIN');
    }

    const other = await createUser(owner, { roleKey: 'super_admin' });
    const oc = await authenticatedClient(app, other);
    expect((await c.put(`/api/users/${other.id}/role`).send({ roleKey: 'viewer' })).status).toBe(200);
    expect((await oc.get('/api/users')).status).toBe(403);
  });

  it('exposes no role editing endpoints', async () => {
    const c = await as('super_admin');
    for (const res of [await c.post('/api/roles').send({}), await c.put('/api/users/roles').send({})]) {
      expect(res.status).toBeGreaterThanOrEqual(400);
    }
    expect((await c.get('/api/users/roles')).body.data).toHaveLength(4);
  });
});
