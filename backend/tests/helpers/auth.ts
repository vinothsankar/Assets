import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import type pg from 'pg';
import request from 'supertest';
import { hashPassword } from '../../src/core/password.js';

export interface Credentials {
  email: string;
  password: string;
}

export const TEST_ORIGIN = 'http://localhost:5173';

/**
 * Inserts an active user with the given role (default `viewer`) through the owner pool.
 * Requires the role seeds (truncateAndReseed) to be present.
 */
export async function createUser(
  pool: pg.Pool,
  opts: { email?: string; password?: string; roleKey?: string; isActive?: boolean } = {},
): Promise<Credentials & { id: string }> {
  const email = opts.email ?? `user-${randomUUID().slice(0, 8)}@example.test`;
  const password = opts.password ?? 'correct-horse-battery-staple';
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO users (email, full_name, password_hash, role_id, is_active)
     SELECT $1, 'Test User', $2, r.id, $4 FROM roles r WHERE r.key = $3
     RETURNING id`,
    [email, await hashPassword(password), opts.roleKey ?? 'viewer', opts.isActive ?? true],
  );
  if (!rows[0]) throw new Error(`createUser: unknown role ${opts.roleKey}`);
  return { id: rows[0].id, email, password };
}

/**
 * Returns a Supertest agent (cookie jar) logged in via POST /api/auth/login, with the
 * Origin and X-CSRF-Token headers preset for subsequent unsafe requests.
 */
export async function authenticatedClient(app: Express, creds: Credentials) {
  const agent = request.agent(app);
  agent.set('Origin', TEST_ORIGIN);
  const res = await agent.post('/api/auth/login').send(creds);
  if (res.status !== 200) {
    throw new Error(`authenticatedClient: login failed with status ${res.status}`);
  }
  const csrf = (res.body as { csrfToken?: string }).csrfToken;
  if (!csrf) throw new Error('authenticatedClient: login response has no csrfToken');
  agent.set('X-CSRF-Token', csrf);
  return agent;
}
