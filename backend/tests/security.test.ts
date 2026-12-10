import path from 'node:path';
import { Writable } from 'node:stream';
import type pg from 'pg';
import { pino } from 'pino';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { loadEnv, parseEnv } from '../src/config/env.js';
import { AppError } from '../src/core/errors.js';
import { REDACT_PATHS } from '../src/core/logger.js';
import { parseSort } from '../src/core/pagination.js';
import { withTx } from '../src/db/tx.js';

const base = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgres://x',
  CORS_ORIGINS: 'http://allowed.test',
  LOG_LEVEL: 'silent',
};
const modulesDir = path.resolve(import.meta.dirname, 'fixtures', 'securityModules');

function expectSecurityHeaders(headers: Record<string, unknown>) {
  expect(headers['content-security-policy']).toContain("default-src 'none'");
  expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers['x-frame-options']).toBe('DENY');
}

describe('security headers (17.3)', () => {
  it('are present on 200, 404 and 500 responses', async () => {
    const app = await createApp({ env: parseEnv(base), modulesDir });
    const ok = await request(app).get('/api/health');
    const notFound = await request(app).get('/api/nope');
    const boom = await request(app).get('/api/boom/fail');
    expect([ok.status, notFound.status, boom.status]).toEqual([200, 404, 500]);
    for (const r of [ok, notFound, boom]) expectSecurityHeaders(r.headers);
  });

  it('production 500 body hides stack, path and SQL (17.10)', async () => {
    const app = await createApp({ env: parseEnv(base), modulesDir });
    const res = await request(app).get('/api/boom/fail');
    expect(res.body.error.code).toBe('INTERNAL');
    expect(JSON.stringify(res.body)).not.toMatch(/kaboom|secret|SELECT|stack/);
  });
});

describe('rate limiting (17.4, 17.5)', () => {
  it('returns 429 with Retry-After after the global limit', async () => {
    const env = parseEnv({ ...base, RATE_LIMIT_GLOBAL_PER_MIN: '2' });
    const app = await createApp({ env });
    await request(app).get('/api/health');
    await request(app).get('/api/health');
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expectSecurityHeaders(res.headers);
  });

  it('limits unsafe auth requests separately', async () => {
    const env = parseEnv({ ...base, RATE_LIMIT_AUTH_PER_MIN: '1' });
    const app = await createApp({ env });
    await request(app).post('/api/auth/login').send({});
    const res = await request(app).post('/api/auth/login').send({});
    expect(res.status).toBe(429);
    expect(Number(res.headers['retry-after'])).toBeGreaterThanOrEqual(1);
  });
});

describe('startup env validation (17.8)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('exits non-zero naming variables but not values', () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('exit called');
    }) as never);
    const errs: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void errs.push(a.join(' ')));
    expect(() => loadEnv({ PORT: 'secret-value' })).toThrow('exit called');
    expect(exit).toHaveBeenCalledWith(1);
    expect(errs.join('\n')).toContain('PORT');
    expect(errs.join('\n')).toContain('DATABASE_URL');
    expect(errs.join('\n')).not.toContain('secret-value');
  });
});

describe('log redaction (17.9)', () => {
  it('never writes cookies, passwords, tokens or auth headers', () => {
    const lines: string[] = [];
    const sink = new Writable({
      write(chunk, _e, cb) {
        lines.push(String(chunk));
        cb();
      },
    });
    const log = pino({ redact: { paths: REDACT_PATHS, censor: '[REDACTED]' } }, sink);
    log.info({
      req: {
        headers: { cookie: 'itam_sid=cookieval', authorization: 'Bearer authval', 'x-csrf-token': 'csrfval' },
        body: { password: 'pwval', newPassword: 'newpwval', currentPassword: 'curpwval', token: 'tokval' },
      },
      user: { passwordHash: 'hashval' },
    });
    expect(lines.join('')).not.toMatch(/cookieval|authval|csrfval|pwval|tokval|hashval/);
  });
});

describe('sort whitelist (17.2)', () => {
  const wl = { name: 'a.name', created: 'a.created_at' };
  it('falls back to the default for non-whitelisted input and never echoes it into SQL', () => {
    for (const bad of ['id:asc', 'name; DROP TABLE x', 'name:asc;--', '__proto__:asc', 'constructor:desc']) {
      const s = parseSort(bad, wl, { field: 'created', direction: 'desc' }, 'a.id');
      expect(s.orderBy).toBe('a.created_at DESC, a.id DESC');
    }
  });
  it('rejects with 400 in strict mode', () => {
    expect(() => parseSort('id:asc', wl, { field: 'created' }, undefined, true)).toThrow(AppError);
  });
});

describe('deadlock retry (17.11)', () => {
  it('returns 503 RETRY_LATER after 3 attempts', async () => {
    const client = {
      query: vi.fn(async () => ({ rows: [] })),
      release: vi.fn(),
    };
    const pool = { connect: vi.fn(async () => client) } as unknown as pg.Pool;
    let calls = 0;
    const err = await withTx(
      pool,
      async () => {
        calls++;
        throw Object.assign(new Error('deadlock detected'), { code: '40P01' });
      },
      { sleep: async () => {} },
    ).catch((e: unknown) => e);
    expect(calls).toBe(3);
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ status: 503, code: 'RETRY_LATER' });
  });
});
