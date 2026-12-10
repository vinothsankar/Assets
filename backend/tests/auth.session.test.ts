import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { sha256Hex } from '../src/middleware/session.js';
import { authenticatedClient, createUser, TEST_ORIGIN } from './helpers/auth.js';
import { createTestApp, testEnv } from './helpers/appFactory.js';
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

describe('login', () => {
  it('sets an httpOnly SameSite=Lax cookie and stores only the SHA-256 of the token', async () => {
    const u = await createUser(owner);
    const res = await request(app).post('/api/auth/login').set('Origin', TEST_ORIGIN).send(u);
    expect(res.status).toBe(200);
    expect(res.body.csrfToken).toBeTruthy();
    const cookie = (res.headers['set-cookie'] as unknown as string[])[0]!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    const token = /itam_sid=([^;]+)/.exec(cookie)![1]!;
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    const { rows } = await owner.query('SELECT token_hash FROM sessions');
    expect(rows).toEqual([{ token_hash: sha256Hex(token) }]);
  });

  it('returns the same failure for unknown email, wrong password and inactive account', async () => {
    const active = await createUser(owner);
    const inactive = await createUser(owner, { isActive: false });
    const bodies = [];
    for (const creds of [
      { email: 'nobody@example.test', password: 'whatever-password' },
      { email: active.email, password: 'wrong-password-123' },
      inactive,
    ]) {
      const res = await request(app).post('/api/auth/login').send(creds);
      expect(res.status).toBe(401);
      bodies.push(res.body.error.code + res.body.error.message);
    }
    expect(new Set(bodies).size).toBe(1);
  });

  it('locks after 5 failures, even for the correct password', async () => {
    const u = await createUser(owner);
    for (let i = 0; i < 5; i++) {
      const r = await request(app).post('/api/auth/login').send({ ...u, password: 'wrong-password-123' });
      expect(r.status).toBe(401);
    }
    const locked = await request(app).post('/api/auth/login').send(u);
    expect(locked.status).toBe(423);
    expect(locked.body.error.code).toBe('ACCOUNT_LOCKED');
    await owner.query(`UPDATE users SET locked_until = now() - interval '1 second', updated_at = now() - interval '20 minutes'`);
    expect((await request(app).post('/api/auth/login').send(u)).status).toBe(200);
  });
});

describe('session, csrf and origin', () => {
  it('GET /auth/me returns permissions and csrf token; unauthenticated is 401', async () => {
    const u = await createUser(owner, { roleKey: 'super_admin' });
    expect((await request(app).get('/api/auth/me')).status).toBe(401);
    const agent = await authenticatedClient(app, u);
    const me = await agent.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.permissions).toContain('users.manage');
    expect(me.body.csrfToken).toBeTruthy();
  });

  it('rejects unsafe requests with a missing CSRF token or a foreign Origin', async () => {
    const u = await createUser(owner);
    const agent = await authenticatedClient(app, u);
    const bad = await agent.post('/api/auth/logout').set('Origin', 'http://evil.test');
    expect(bad.status).toBe(403);
    expect(bad.body.error.code).toBe('ORIGIN_NOT_ALLOWED');
    const badCsrf = await agent.post('/api/auth/logout').set('X-CSRF-Token', 'nope');
    expect(badCsrf.status).toBe(403);
    expect(badCsrf.body.error.code).toBe('CSRF_INVALID');
  });

  it('logout revokes the session', async () => {
    const agent = await authenticatedClient(app, await createUser(owner));
    expect((await agent.post('/api/auth/logout')).status).toBe(204);
    const after = await agent.get('/api/auth/me');
    expect(after.status).toBe(401);
  });

  it('expires on idle and absolute limits with SESSION_EXPIRED', async () => {
    const u = await createUser(owner);
    const idle = await authenticatedClient(app, u);
    await owner.query(`UPDATE sessions SET last_seen_at = now() - interval '31 minutes'`);
    const r1 = await idle.get('/api/auth/me');
    expect(r1.status).toBe(401);
    expect(r1.body.error.code).toBe('SESSION_EXPIRED');
    const abs = await authenticatedClient(app, u);
    await owner.query(`UPDATE sessions SET expires_at = now() - interval '1 second' WHERE revoked_at IS NULL`);
    expect((await abs.get('/api/auth/me')).body.error.code).toBe('SESSION_EXPIRED');
  });

  it('evaluates the role on every request', async () => {
    const u = await createUser(owner, { roleKey: 'super_admin' });
    // The database refuses to demote the last active Super Admin, so keep another one.
    await createUser(owner, { roleKey: 'super_admin' });
    const local = await createApp({
      env: testEnv(),
      modulesDir: path.resolve(import.meta.dirname, 'fixtures', 'authModules'),
    });
    const agent = await authenticatedClient(local, u);
    expect((await agent.get('/api/probe/ping')).status).toBe(200);
    await owner.query(`UPDATE users SET role_id = (SELECT id FROM roles WHERE key = 'viewer') WHERE id = $1`, [u.id]);
    const res = await agent.get('/api/probe/ping');
    expect(res.status).toBe(403);
    expect(res.body.error.details.required).toBe('users.manage');
  });
});

describe('rate limits', () => {
  it('limits auth routes to N/min per IP with 429 and Retry-After', async () => {
    const limited = await createTestApp({ env: { RATE_LIMIT_AUTH_PER_MIN: '3' } });
    for (let i = 0; i < 3; i++) {
      expect((await request(limited).post('/api/auth/login').send({ email: 'a@b.test', password: 'x' })).status).toBe(401);
    }
    const res = await request(limited).post('/api/auth/login').send({ email: 'a@b.test', password: 'x' });
    expect(res.status).toBe(429);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('applies the global limit', async () => {
    const limited = await createTestApp({ env: { RATE_LIMIT_GLOBAL_PER_MIN: '2' } });
    await request(limited).get('/api/health');
    await request(limited).get('/api/health');
    const res = await request(limited).get('/api/health');
    expect(res.status).toBe(429);
    expect(res.headers['retry-after']).toBeDefined();
  });
});
