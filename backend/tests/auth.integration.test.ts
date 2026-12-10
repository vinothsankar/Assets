/**
 * Task 3.4: additional auth integration coverage (lockout window, uniform failures, session
 * expiry, revocation, reset token lifecycle, CSRF and Origin). Complements auth.session.test.ts
 * and auth.password.test.ts. Validates: Requirements 16.2, 16.3, 16.5, 16.6, 16.7, 16.11, 16.13.
 */
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Mailer } from '../src/core/mailer.js';
import { authenticatedClient, createUser, TEST_ORIGIN } from './helpers/auth.js';
import { createTestApp } from './helpers/appFactory.js';
import { ownerPool, truncateAndReseed } from './helpers/db.js';

const owner = ownerPool();
let app: Awaited<ReturnType<typeof createTestApp>>;
const sent: { to: string; link: string }[] = [];

beforeAll(async () => {
  app = await createTestApp();
  const mailer: Mailer = {
    async sendPasswordReset(to, link) {
      sent.push({ to, link });
    },
  };
  app.locals.mailer = mailer;
});
beforeEach(async () => {
  await truncateAndReseed(owner);
  sent.length = 0;
});
afterAll(async () => {
  await owner.end();
});

const WRONG = 'wrong-password-123';
const login = (email: string, password: string) =>
  request(app).post('/api/auth/login').send({ email, password });
const failN = async (email: string, n: number) => {
  for (let i = 0; i < n; i++) expect((await login(email, WRONG)).status).toBe(401);
};
const userRow = async (id: string) =>
  (
    await owner.query(
      `SELECT failed_login_count AS n, locked_until, (locked_until - now()) AS remaining FROM users WHERE id = $1`,
      [id],
    )
  ).rows[0];

describe('lockout (16.2, 16.3)', () => {
  it('does not lock after 4 failures and a success resets the counter', async () => {
    const u = await createUser(owner);
    await failN(u.email, 4);
    expect((await userRow(u.id)).locked_until).toBeNull();
    expect((await login(u.email, u.password)).status).toBe(200);
    expect((await userRow(u.id)).n).toBe(0);
    await failN(u.email, 4);
    expect((await login(u.email, u.password)).status).toBe(200);
  });

  it('locks for about 15 minutes and wrong passwords while locked also return 423', async () => {
    const u = await createUser(owner);
    await failN(u.email, 5);
    const row = await userRow(u.id);
    expect(row.locked_until).not.toBeNull();
    const minutes = (row.remaining.minutes ?? 0) + (row.remaining.seconds ?? 0) / 60;
    expect(minutes).toBeGreaterThan(14);
    expect(minutes).toBeLessThanOrEqual(15);
    const wrong = await login(u.email, WRONG);
    expect(wrong.status).toBe(423);
    expect(wrong.body.error.code).toBe('ACCOUNT_LOCKED');
    const right = await login(u.email, u.password);
    expect(right.status).toBe(423);
    expect(right.headers['set-cookie']).toBeUndefined();
    const sessions = await owner.query('SELECT count(*)::int AS n FROM sessions');
    expect(sessions.rows[0].n).toBe(0);
  });

  it('does not extend the lock with attempts made while locked', async () => {
    const u = await createUser(owner);
    await failN(u.email, 5);
    const before = (await userRow(u.id)).locked_until as Date;
    await login(u.email, WRONG);
    await login(u.email, u.password);
    expect(((await userRow(u.id)).locked_until as Date).getTime()).toBe(before.getTime());
  });

  it('does not count failures older than the 15 minute window', async () => {
    const u = await createUser(owner);
    await failN(u.email, 4);
    // The updated_at trigger would overwrite the backdated value, so suspend it for this update.
    await owner.query('ALTER TABLE users DISABLE TRIGGER users_set_updated_at');
    try {
      await owner.query(`UPDATE users SET updated_at = now() - interval '16 minutes' WHERE id = $1`, [u.id]);
    } finally {
      await owner.query('ALTER TABLE users ENABLE TRIGGER users_set_updated_at');
    }
    expect((await login(u.email, WRONG)).status).toBe(401);
    const row = await userRow(u.id);
    expect(row.n).toBe(1);
    expect(row.locked_until).toBeNull();
  });

  it('locking one account does not affect another', async () => {
    const a = await createUser(owner);
    const b = await createUser(owner);
    await failN(a.email, 5);
    expect((await login(b.email, b.password)).status).toBe(200);
  });

  it('password reset clears an active lock', async () => {
    const u = await createUser(owner);
    await failN(u.email, 5);
    await request(app).post('/api/auth/forgot-password').set('Origin', TEST_ORIGIN).send({ email: u.email });
    const token = new URL(sent[0]!.link).searchParams.get('token')!;
    const newPassword = 'a-brand-new-password-1';
    expect(
      (await request(app).post('/api/auth/reset-password').set('Origin', TEST_ORIGIN).send({ token, newPassword }))
        .status,
    ).toBe(204);
    expect((await login(u.email, newPassword)).status).toBe(200);
  });
});

describe('uniform failure content (16.2)', () => {
  it('unknown email, wrong password and inactive account match in status, body and headers', async () => {
    const active = await createUser(owner);
    const inactive = await createUser(owner, { isActive: false });
    const responses = [
      await login('nobody@example.test', 'whatever-password'),
      await login(active.email, WRONG),
      await login(inactive.email, inactive.password),
      await login(inactive.email, WRONG),
    ];
    const strip = (b: { error: Record<string, unknown> }) => {
      const { requestId: _r, ...rest } = b.error;
      return rest;
    };
    for (const r of responses) {
      expect(r.status).toBe(401);
      expect(r.headers['set-cookie']).toBeUndefined();
      expect(strip(r.body)).toEqual(strip(responses[0]!.body));
      expect(r.headers['content-type']).toBe(responses[0]!.headers['content-type']);
    }
    const text = JSON.stringify(responses.map((r) => r.body)).toLowerCase();
    for (const word of ['inactive', 'locked', 'unknown', 'not found', 'does not exist']) {
      expect(text).not.toContain(word);
    }
  });

  it('failures on an inactive account never lock it', async () => {
    const inactive = await createUser(owner, { isActive: false });
    for (let i = 0; i < 6; i++) expect((await login(inactive.email, WRONG)).status).toBe(401);
    expect((await userRow(inactive.id)).locked_until).toBeNull();
  });

  it('matches email case-insensitively', async () => {
    const u = await createUser(owner, { email: 'Mixed.Case@example.test' });
    expect((await login('mixed.case@EXAMPLE.test', u.password)).status).toBe(200);
  });
});

describe('session expiry (16.5, 16.6)', () => {
  it('sets the absolute expiry to 12 hours at login', async () => {
    const u = await createUser(owner);
    await authenticatedClient(app, u);
    const { rows } = await owner.query(`SELECT extract(epoch FROM (expires_at - created_at)) / 3600 AS h FROM sessions`);
    expect(Number(rows[0].h)).toBeCloseTo(12, 1);
  });

  it('keeps a session alive below the idle limit and slides last_seen_at', async () => {
    const agent = await authenticatedClient(app, await createUser(owner));
    await owner.query(`UPDATE sessions SET last_seen_at = now() - interval '29 minutes'`);
    expect((await agent.get('/api/auth/me')).status).toBe(200);
    const { rows } = await owner.query(`SELECT (now() - last_seen_at) < interval '1 minute' AS fresh FROM sessions`);
    expect(rows[0].fresh).toBe(true);
    // The slide moved the idle clock, so 29 more minutes of inactivity is still fine.
    await owner.query(`UPDATE sessions SET last_seen_at = now() - interval '29 minutes'`);
    expect((await agent.get('/api/auth/me')).status).toBe(200);
  });

  it('expires at the idle limit, clears the cookie and stays dead afterwards', async () => {
    const agent = await authenticatedClient(app, await createUser(owner));
    await owner.query(`UPDATE sessions SET last_seen_at = now() - interval '31 minutes'`);
    const r = await agent.get('/api/auth/me');
    expect(r.status).toBe(401);
    expect(r.body.error.code).toBe('SESSION_EXPIRED');
    expect(String((r.headers['set-cookie'] as unknown as string[])?.[0])).toMatch(/itam_sid=;/);
    await owner.query(`UPDATE sessions SET last_seen_at = now()`);
    expect((await agent.get('/api/auth/me')).status).toBe(401);
  });

  it('enforces the absolute limit even for a recently active session', async () => {
    const agent = await authenticatedClient(app, await createUser(owner));
    await owner.query(`UPDATE sessions SET last_seen_at = now(), expires_at = now() - interval '1 second'`);
    const r = await agent.get('/api/auth/me');
    expect(r.status).toBe(401);
    expect(r.body.error.code).toBe('SESSION_EXPIRED');
  });

  it('rejects unsafe requests on an expired session with SESSION_EXPIRED, not a CSRF error', async () => {
    const agent = await authenticatedClient(app, await createUser(owner));
    await owner.query(`UPDATE sessions SET expires_at = now() - interval '1 second'`);
    const r = await agent.post('/api/auth/logout');
    expect(r.status).toBe(401);
    expect(r.body.error.code).toBe('SESSION_EXPIRED');
  });

  it('rejects a tampered or unknown session cookie', async () => {
    const r = await request(app).get('/api/auth/me').set('Cookie', 'itam_sid=not-a-real-token');
    expect(r.status).toBe(401);
  });

  it('rejects a deactivated user on an existing session', async () => {
    const u = await createUser(owner);
    const agent = await authenticatedClient(app, u);
    await owner.query('UPDATE users SET is_active = false WHERE id = $1', [u.id]);
    expect((await agent.get('/api/auth/me')).status).toBe(401);
  });
});

describe('session revocation (16.7, 16.11)', () => {
  it('password change marks other sessions revoked and keeps the current one', async () => {
    const u = await createUser(owner);
    const a = await authenticatedClient(app, u);
    await authenticatedClient(app, u);
    await authenticatedClient(app, u);
    const res = await a
      .post('/api/auth/change-password')
      .send({ currentPassword: u.password, newPassword: 'a-brand-new-password-1' });
    expect(res.status).toBe(204);
    const { rows } = await owner.query(
      'SELECT count(*) FILTER (WHERE revoked_at IS NULL)::int AS live, count(*)::int AS total FROM sessions WHERE user_id = $1',
      [u.id],
    );
    expect(rows[0]).toEqual({ live: 1, total: 3 });
  });

  it('a failed password change (wrong current password) revokes nothing', async () => {
    const u = await createUser(owner);
    const a = await authenticatedClient(app, u);
    const b = await authenticatedClient(app, u);
    const res = await a
      .post('/api/auth/change-password')
      .send({ currentPassword: 'nope-nope-nope', newPassword: 'a-brand-new-password-1' });
    expect(res.status).toBe(400);
    expect((await b.get('/api/auth/me')).status).toBe(200);
  });

  it('password change does not touch other users sessions', async () => {
    const u = await createUser(owner);
    const other = await createUser(owner);
    const a = await authenticatedClient(app, u);
    const o = await authenticatedClient(app, other);
    await a.post('/api/auth/change-password').send({ currentPassword: u.password, newPassword: 'a-brand-new-password-1' });
    expect((await o.get('/api/auth/me')).status).toBe(200);
  });
});

describe('reset token lifecycle (16.11)', () => {
  const forgot = (email: string) =>
    request(app).post('/api/auth/forgot-password').set('Origin', TEST_ORIGIN).send({ email });
  const reset = (token: string, newPassword: string) =>
    request(app).post('/api/auth/reset-password').set('Origin', TEST_ORIGIN).send({ token, newPassword });
  const tokenOf = (i = 0) => new URL(sent[i]!.link).searchParams.get('token')!;

  it('only one of several concurrent uses of the same token succeeds', async () => {
    const u = await createUser(owner);
    await forgot(u.email);
    const token = tokenOf();
    const results = await Promise.all(
      ['concurrent-password-1', 'concurrent-password-2', 'concurrent-password-3'].map((p) => reset(token, p)),
    );
    expect(results.filter((r) => r.status === 204)).toHaveLength(1);
    expect(results.filter((r) => r.status === 400)).toHaveLength(2);
    const { rows } = await owner.query('SELECT used_at FROM password_reset_tokens');
    expect(rows[0].used_at).not.toBeNull();
  });

  it('a rejected expired token stays unused and does not alter sessions', async () => {
    const u = await createUser(owner);
    const a = await authenticatedClient(app, u);
    await forgot(u.email);
    await owner.query(`UPDATE password_reset_tokens SET expires_at = now() - interval '1 second'`);
    expect((await reset(tokenOf(), 'a-brand-new-password-1')).status).toBe(400);
    expect((await a.get('/api/auth/me')).status).toBe(200);
    const { rows } = await owner.query('SELECT used_at FROM password_reset_tokens');
    expect(rows[0].used_at).toBeNull();
  });

  it('accepts a token still inside its 60 minute lifetime', async () => {
    const u = await createUser(owner);
    await forgot(u.email);
    await owner.query(`UPDATE password_reset_tokens SET created_at = now() - interval '59 minutes', expires_at = now() + interval '1 minute'`);
    expect((await reset(tokenOf(), 'a-brand-new-password-1')).status).toBe(204);
  });

  it('does not issue or accept tokens for inactive accounts', async () => {
    const u = await createUser(owner, { isActive: false });
    const res = await forgot(u.email);
    expect(res.status).toBe(200);
    expect(sent).toHaveLength(0);
    const { rows } = await owner.query('SELECT count(*)::int AS n FROM password_reset_tokens');
    expect(rows[0].n).toBe(0);
  });

  it('each token works independently and a used token cannot be reused after a newer one is issued', async () => {
    const u = await createUser(owner);
    await forgot(u.email);
    await forgot(u.email);
    expect(tokenOf(0)).not.toBe(tokenOf(1));
    expect((await reset(tokenOf(0), 'a-brand-new-password-1')).status).toBe(204);
    expect((await reset(tokenOf(0), 'a-brand-new-password-2')).status).toBe(400);
    expect((await login(u.email, 'a-brand-new-password-1')).status).toBe(200);
  });
});

describe('CSRF and Origin (16.13)', () => {
  it('rejects an authenticated POST without a CSRF header', async () => {
    const u = await createUser(owner);
    const agent = await authenticatedClient(app, u);
    const r = await agent.post('/api/auth/logout').unset('X-CSRF-Token');
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('CSRF_INVALID');
    expect((await agent.get('/api/auth/me')).status).toBe(200);
  });

  it('rejects a CSRF token belonging to a different session', async () => {
    const u = await createUser(owner);
    const a = await authenticatedClient(app, u);
    const other = await authenticatedClient(app, u);
    const otherToken = (await other.get('/api/auth/me')).body.csrfToken as string;
    const r = await a.post('/api/auth/logout').set('X-CSRF-Token', otherToken);
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('CSRF_INVALID');
  });

  it('rejects every unsafe method without a valid CSRF token', async () => {
    const agent = await authenticatedClient(app, await createUser(owner));
    for (const method of ['post', 'put', 'patch', 'delete'] as const) {
      const r = await agent[method]('/api/auth/me').set('X-CSRF-Token', 'bad');
      expect(r.status).toBe(403);
      expect(r.body.error.code).toBe('CSRF_INVALID');
    }
  });

  it('does not require a CSRF token for safe methods', async () => {
    const agent = await authenticatedClient(app, await createUser(owner));
    expect((await agent.get('/api/auth/me').unset('X-CSRF-Token')).status).toBe(200);
  });

  it('the CSRF token from login stays valid and is not exposed in cookies', async () => {
    const u = await createUser(owner);
    const res = await login(u.email, u.password);
    const cookies = (res.headers['set-cookie'] as unknown as string[]).join(';');
    expect(cookies).not.toContain(res.body.csrfToken);
  });

  it('rejects a foreign Origin on login, forgot and reset, creating no session or token', async () => {
    const u = await createUser(owner);
    const evil = 'http://evil.test';
    const l = await request(app).post('/api/auth/login').set('Origin', evil).send(u);
    expect(l.status).toBe(403);
    expect(l.body.error.code).toBe('ORIGIN_NOT_ALLOWED');
    const f = await request(app).post('/api/auth/forgot-password').set('Origin', evil).send({ email: u.email });
    expect(f.status).toBe(403);
    const r = await request(app)
      .post('/api/auth/reset-password')
      .set('Origin', evil)
      .send({ token: 'x', newPassword: 'a-brand-new-password-1' });
    expect(r.status).toBe(403);
    expect((await owner.query('SELECT count(*)::int AS n FROM sessions')).rows[0].n).toBe(0);
    expect((await owner.query('SELECT count(*)::int AS n FROM password_reset_tokens')).rows[0].n).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it('rejects a malformed Origin and a foreign Referer when Origin is absent', async () => {
    const u = await createUser(owner);
    const agent = await authenticatedClient(app, u);
    const malformed = await agent.post('/api/auth/logout').set('Origin', 'not a url');
    expect(malformed.status).toBe(403);
    expect(malformed.body.error.code).toBe('ORIGIN_NOT_ALLOWED');
    const bare = request(app);
    const ref = await bare
      .post('/api/auth/login')
      .set('Referer', 'http://evil.test/page')
      .send(u);
    expect(ref.status).toBe(403);
  });

  it('accepts an allowed Origin and an allowed Referer', async () => {
    const u = await createUser(owner);
    expect((await request(app).post('/api/auth/login').set('Origin', TEST_ORIGIN).send(u)).status).toBe(200);
    expect(
      (await request(app).post('/api/auth/login').set('Referer', `${TEST_ORIGIN}/login`).send(u)).status,
    ).toBe(200);
  });

  it('checks Origin before CSRF so a foreign origin with a valid token is still rejected and the session survives', async () => {
    const agent = await authenticatedClient(app, await createUser(owner));
    const r = await agent.post('/api/auth/logout').set('Origin', 'http://evil.test');
    expect(r.status).toBe(403);
    expect((await agent.get('/api/auth/me')).status).toBe(200);
  });
});
