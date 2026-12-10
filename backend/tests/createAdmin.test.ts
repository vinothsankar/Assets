import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { verifyPassword } from '../src/core/password.js';
import { createFirstSuperAdmin } from '../src/modules/users/createAdmin.js';
import { appPool, ownerPool, truncateAndReseed } from './helpers/db.js';

const owner = ownerPool();
const app = appPool();

beforeEach(async () => {
  await truncateAndReseed(owner);
});
afterAll(async () => {
  await app.end();
  await owner.end();
});

describe('createFirstSuperAdmin', () => {
  it('creates one active super_admin with an argon2 hash, never storing the password', async () => {
    const password = 'a-long-first-password';
    const res = await createFirstSuperAdmin(app, { email: 'Root@Example.test', password });
    expect(res.created).toBe(true);
    const { rows } = await owner.query(
      `SELECT u.password_hash, u.is_active, r.key FROM users u JOIN roles r ON r.id = u.role_id`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].key).toBe('super_admin');
    expect(rows[0].is_active).toBe(true);
    expect(rows[0].password_hash).not.toContain(password);
    expect(await verifyPassword(rows[0].password_hash, password)).toBe(true);
  });

  it('does nothing when a super_admin already exists, including concurrent runs', async () => {
    const results = await Promise.all([
      createFirstSuperAdmin(app, { email: 'a@example.test', password: 'a-long-first-password' }),
      createFirstSuperAdmin(app, { email: 'b@example.test', password: 'another-long-password' }),
    ]);
    expect(results.filter((r) => r.created)).toHaveLength(1);
    const again = await createFirstSuperAdmin(app, { email: 'c@example.test', password: 'yet-another-password' });
    expect(again).toEqual({ created: false, reason: 'exists' });
    const { rows } = await owner.query('SELECT count(*)::int AS n FROM users');
    expect(rows[0].n).toBe(1);
  });

  it('rejects short passwords and invalid emails', async () => {
    await expect(createFirstSuperAdmin(app, { email: 'a@example.test', password: 'short' })).rejects.toThrow();
    await expect(createFirstSuperAdmin(app, { email: 'nope', password: 'a-long-first-password' })).rejects.toThrow();
  });
});
