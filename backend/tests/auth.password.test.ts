import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createMailer, type Mailer } from '../src/core/mailer.js';
import { sha256Hex } from '../src/middleware/session.js';
import { authenticatedClient, createUser, TEST_ORIGIN } from './helpers/auth.js';
import { createTestApp, testEnv } from './helpers/appFactory.js';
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

const NEW_PW = 'a-brand-new-password-1';
const tokenOf = (link: string) => new URL(link).searchParams.get('token')!;
const forgot = (email: string) =>
  request(app).post('/api/auth/forgot-password').set('Origin', TEST_ORIGIN).send({ email });
const reset = (token: string, newPassword = NEW_PW) =>
  request(app).post('/api/auth/reset-password').set('Origin', TEST_ORIGIN).send({ token, newPassword });
const activeSessions = async (userId: string) =>
  Number(
    (await owner.query('SELECT count(*)::int AS n FROM sessions WHERE user_id = $1 AND revoked_at IS NULL', [userId]))
      .rows[0].n,
  );

describe('change password (16.7, 16.8)', () => {
  it('changes the password and revokes other sessions but keeps the current one', async () => {
    const u = await createUser(owner);
    const a = await authenticatedClient(app, u);
    const b = await authenticatedClient(app, u);
    const res = await a.post('/api/auth/change-password').send({ currentPassword: u.password, newPassword: NEW_PW });
    expect(res.status).toBe(204);
    expect((await a.get('/api/auth/me')).status).toBe(200);
    expect((await b.get('/api/auth/me')).status).toBe(401);
    expect((await request(app).post('/api/auth/login').send({ email: u.email, password: NEW_PW })).status).toBe(200);
    expect((await request(app).post('/api/auth/login').send(u)).status).toBe(401);
  });

  it('rejects passwords shorter than 12 or longer than 128 and leaves everything unchanged', async () => {
    const u = await createUser(owner);
    const a = await authenticatedClient(app, u);
    const b = await authenticatedClient(app, u);
    for (const newPassword of ['x'.repeat(11), 'x'.repeat(129)]) {
      const res = await a.post('/api/auth/change-password').send({ currentPassword: u.password, newPassword });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
    expect((await b.get('/api/auth/me')).status).toBe(200);
    expect((await request(app).post('/api/auth/login').send(u)).status).toBe(200);
    const boundary = await a
      .post('/api/auth/change-password')
      .send({ currentPassword: u.password, newPassword: 'y'.repeat(128) });
    expect(boundary.status).toBe(204);
  });

  it('rejects a wrong current password', async () => {
    const u = await createUser(owner);
    const a = await authenticatedClient(app, u);
    const res = await a.post('/api/auth/change-password').send({ currentPassword: 'nope-nope-nope', newPassword: NEW_PW });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_CURRENT_PASSWORD');
  });
});

describe('forgot and reset password (16.9-16.12)', () => {
  it('gives the same generic response for known and unknown emails', async () => {
    const u = await createUser(owner);
    const known = await forgot(u.email);
    const unknown = await forgot('nobody@example.test');
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect(known.body).toEqual(unknown.body);
    expect(sent.map((s) => s.to)).toEqual([u.email]);
  });

  it('stores only the token hash with a 60 minute expiry', async () => {
    const u = await createUser(owner);
    await forgot(u.email);
    const token = tokenOf(sent[0]!.link);
    const { rows } = await owner.query(
      `SELECT token_hash, (expires_at - created_at) AS ttl FROM password_reset_tokens`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).toBe(sha256Hex(token));
    expect(rows[0].token_hash).not.toBe(token);
    expect(rows[0].ttl.hours ?? 0).toBe(1);
  });

  it('resets once, revokes all sessions, and rejects reuse', async () => {
    const u = await createUser(owner);
    const a = await authenticatedClient(app, u);
    await forgot(u.email);
    const token = tokenOf(sent[0]!.link);
    expect((await reset(token)).status).toBe(204);
    expect((await a.get('/api/auth/me')).status).toBe(401);
    expect(await activeSessions(u.id)).toBe(0);
    expect((await request(app).post('/api/auth/login').send({ email: u.email, password: NEW_PW })).status).toBe(200);
    const again = await reset(token, 'another-new-password-2');
    expect(again.status).toBe(400);
    expect(again.body.error.code).toBe('INVALID_OR_EXPIRED_TOKEN');
    expect((await request(app).post('/api/auth/login').send({ email: u.email, password: NEW_PW })).status).toBe(200);
  });

  it('rejects expired and unrecognized tokens without changing the password', async () => {
    const u = await createUser(owner);
    await forgot(u.email);
    const token = tokenOf(sent[0]!.link);
    await owner.query(`UPDATE password_reset_tokens SET expires_at = now() - interval '1 second'`);
    for (const t of [token, 'unknown-token']) {
      const res = await reset(t);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_OR_EXPIRED_TOKEN');
    }
    expect((await request(app).post('/api/auth/login').send(u)).status).toBe(200);
  });

  it('does not consume the token when the new password is invalid', async () => {
    const u = await createUser(owner);
    await forgot(u.email);
    const token = tokenOf(sent[0]!.link);
    expect((await reset(token, 'short')).status).toBe(400);
    expect((await reset(token)).status).toBe(204);
  });
});

describe('mailer without SMTP (16.10)', () => {
  it('writes the reset link to the log', async () => {
    const lines: string[] = [];
    const logger = pino({ level: 'info' }, { write: (s: string) => void lines.push(s) });
    await createMailer(testEnv(), logger).sendPasswordReset('a@b.test', 'http://x.test/reset-password?token=abc');
    expect(lines.join('')).toContain('http://x.test/reset-password?token=abc');
  });
});
