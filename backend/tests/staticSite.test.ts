import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';

const dir = mkdtempSync(path.join(os.tmpdir(), 'itam-web-'));
mkdirSync(path.join(dir, 'assets'));
writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>itam</title>');
writeFileSync(path.join(dir, 'assets', 'app-abc123.js'), 'console.log(1)');

const env = (extra: Record<string, string> = {}) =>
  parseEnv({
    NODE_ENV: 'production',
    DATABASE_URL: 'postgres://x',
    CORS_ORIGINS: 'http://allowed.test',
    LOG_LEVEL: 'silent',
    ...extra,
  });
const modulesDir = path.resolve(import.meta.dirname, 'fixtures', 'securityModules');

describe('single-container web app serving (STATIC_DIR)', () => {
  it('serves index.html at / and for client-side routes, uncached', async () => {
    const app = await createApp({ env: env({ STATIC_DIR: dir }), modulesDir });
    for (const url of ['/', '/assets/3f0c2a52-1111-4222-8333-444455556666', '/employees/new']) {
      const res = await request(app).get(url);
      expect(res.status, url).toBe(200);
      expect(res.text).toContain('<title>itam</title>');
      expect(res.headers['cache-control']).toBe('no-cache');
      expect(res.headers['content-security-policy']).toContain("script-src 'self'");
      expect(res.headers['x-frame-options']).toBe('DENY');
    }
  });

  it('caches built files and keeps missing files and API paths as 404', async () => {
    const app = await createApp({ env: env({ STATIC_DIR: dir }), modulesDir });
    const js = await request(app).get('/assets/app-abc123.js');
    expect(js.status).toBe(200);
    expect(js.headers['cache-control']).toContain('immutable');
    expect((await request(app).get('/assets/missing.js')).status).toBe(404);
    const api = await request(app).get('/api/nope');
    expect(api.status).toBe(404);
    expect(api.body.error.code).toBe('NOT_FOUND');
    expect(api.headers['content-security-policy']).toContain("default-src 'none'");
    expect((await request(app).get('/api/health')).body).toEqual({ status: 'ok' });
  });

  it('does not serve the web app when STATIC_DIR is unset', async () => {
    const app = await createApp({ env: env(), modulesDir });
    expect((await request(app).get('/')).status).toBe(404);
  });

  it('fails fast when STATIC_DIR has no index.html', async () => {
    await expect(createApp({ env: env({ STATIC_DIR: os.tmpdir() + '/does-not-exist-itam' }), modulesDir })).rejects.toThrow(
      /index\.html/,
    );
  });
});