import type { Express } from 'express';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { parseEnv, type Env } from '../../src/config/env.js';

export function testEnv(overrides: Record<string, string> = {}): Env {
  return parseEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    RATE_LIMIT_AUTH_PER_MIN: '100000',
    RATE_LIMIT_GLOBAL_PER_MIN: '100000',
    CORS_ORIGINS: 'http://localhost:5173',
    DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://unset',
    ...overrides,
  });
}

export async function createTestApp(
  opts: { env?: Record<string, string>; modulesDir?: string } = {},
): Promise<Express> {
  return createApp({ env: testEnv(opts.env), modulesDir: opts.modulesDir });
}

export async function createTestClient(opts: Parameters<typeof createTestApp>[0] = {}) {
  const app = await createTestApp(opts);
  return { app, http: request(app) };
}
