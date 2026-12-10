import path from 'node:path';
import { Writable } from 'node:stream';
import { pino } from 'pino';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { parseEnv, EnvValidationError } from '../src/config/env.js';
import { REDACT_PATHS } from '../src/core/logger.js';

const env = parseEnv({
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://x',
  CORS_ORIGINS: 'http://allowed.test',
  LOG_LEVEL: 'silent',
});

describe('env loader', () => {
  it('names failing variables without echoing values', () => {
    try {
      parseEnv({ PORT: 'secret-not-a-port' });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(EnvValidationError);
      const msg = (e as Error).message;
      expect(msg).toContain('PORT');
      expect(msg).toContain('DATABASE_URL');
      expect(msg).not.toContain('secret-not-a-port');
    }
  });
});

describe('app', () => {
  it('serves /api/health with request id and security headers', async () => {
    const app = await createApp({ env });
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
    expect(res.headers['x-request-id']).toBeTruthy();
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
  });

  it('returns JSON 404 for unknown routes', async () => {
    const app = await createApp({ env });
    const res = await request(app).get('/api/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('allows only listed CORS origins', async () => {
    const app = await createApp({ env });
    const ok = await request(app).get('/api/health').set('Origin', 'http://allowed.test');
    const bad = await request(app).get('/api/health').set('Origin', 'http://evil.test');
    expect(ok.headers['access-control-allow-origin']).toBe('http://allowed.test');
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('rejects JSON bodies over 1mb', async () => {
    const app = await createApp({ env });
    const res = await request(app)
      .post('/api/health')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ a: 'x'.repeat(1024 * 1024 + 10) }));
    expect(res.status).toBe(413);
  });

  it('auto-registers modules/*/routes', async () => {
    const dir = path.resolve(import.meta.dirname, 'fixtures', 'modules');
    const app = await createApp({ env, modulesDir: dir });
    const res = await request(app).get('/api/audit-logs/ping');
    expect(res.body).toEqual({ pong: true });
  });

  it('redacts cookie and password values in logs', () => {
    const lines: string[] = [];
    const sink = new Writable({
      write(chunk, _enc, cb) {
        lines.push(String(chunk));
        cb();
      },
    });
    const log = pino({ redact: { paths: REDACT_PATHS, censor: '[REDACTED]' } }, sink);
    log.info({
      req: { headers: { cookie: 'itam_sid=abc123' } },
      body: { password: 'hunter2', token: 'tok123' },
    });
    const out = lines.join('');
    expect(out).not.toMatch(/abc123|hunter2|tok123/);
  });
});
