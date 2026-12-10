import { createHash } from 'node:crypto';
import type { CookieOptions, Request, RequestHandler, Response } from 'express';
import type pg from 'pg';
import type { Env } from '../config/env.js';
import { AppError } from '../core/errors.js';

export const SESSION_COOKIE = 'itam_sid';

export interface AuthContext {
  sessionHash: string;
  csrfToken: string;
  user: {
    id: string;
    email: string;
    fullName: string;
    mustChangePassword: boolean;
    roleKey: string;
    roleName: string;
  };
  permissions: ReadonlySet<string>;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

export const sha256Hex = (v: string) => createHash('sha256').update(v).digest('hex');

/** Paths that skip session and CSRF handling (design section: request pipeline). */
const PUBLIC_PATHS = new Set([
  '/api/health',
  '/api/auth/login',
  '/api/auth/forgot-password',
  '/api/auth/reset-password',
]);

export function isPublicPath(req: Request): boolean {
  const p = (req.baseUrl + req.path).replace(/\/+$/, '') || '/';
  return PUBLIC_PATHS.has(p);
}

export function appEnv(req: Request): Env {
  return req.app.locals.env as Env;
}
export function appPool(req: Request): pg.Pool {
  return req.app.locals.pool as pg.Pool;
}

export function cookieOptions(env: Env): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.COOKIE_SECURE ?? env.NODE_ENV === 'production',
    path: '/',
  };
}

export function clearSessionCookie(res: Response, env: Env): void {
  res.clearCookie(SESSION_COOKIE, cookieOptions(env));
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

interface SessionRow {
  token_hash: string;
  csrf_token: string;
  dead: boolean;
  stale_seen: boolean;
  user_id: string;
  email: string;
  full_name: string;
  is_active: boolean;
  must_change_password: boolean;
  role_key: string;
  role_name: string;
  perms: string[];
}

/**
 * Loads the session, user and the role's permission set on every request, so role and
 * deactivation changes apply immediately. Sliding idle expiry (last_seen_at touched at most
 * once a minute) plus absolute expiry (sessions.expires_at). Without a cookie the request
 * continues unauthenticated; requirePermission turns that into 401.
 */
export const session: RequestHandler = async (req, res, next) => {
  try {
    if (isPublicPath(req)) return next();
    const token = readCookie(req.headers.cookie, SESSION_COOKIE);
    if (!token) return next();
    const env = appEnv(req);
    const pool = appPool(req);
    const hash = sha256Hex(token);
    const { rows } = await pool.query<SessionRow>(
      `SELECT s.token_hash, s.csrf_token,
              (s.revoked_at IS NOT NULL OR s.expires_at <= now()
                 OR s.last_seen_at < now() - (COALESCE(
                      (SELECT (value #>> '{}')::int FROM application_settings
                        WHERE key = 'session_idle_minutes' AND jsonb_typeof(value) = 'number'),
                      $2::int) * interval '1 minute')) AS dead,
              (s.last_seen_at < now() - interval '1 minute') AS stale_seen,
              u.id AS user_id, u.email, u.full_name, u.is_active, u.must_change_password,
              r.key AS role_key, r.name AS role_name,
              COALESCE((SELECT array_agg(rp.permission_key) FROM role_permissions rp
                        WHERE rp.role_id = r.id), '{}') AS perms
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         JOIN roles r ON r.id = u.role_id
        WHERE s.token_hash = $1`,
      [hash, env.SESSION_IDLE_MINUTES],
    );
    const row = rows[0];
    if (!row || row.dead || !row.is_active) {
      clearSessionCookie(res, env);
      throw new AppError(401, 'SESSION_EXPIRED', 'Your session has expired, please sign in again');
    }
    if (row.stale_seen) {
      await pool.query('UPDATE sessions SET last_seen_at = now() WHERE token_hash = $1', [hash]);
    }
    req.auth = {
      sessionHash: row.token_hash,
      csrfToken: row.csrf_token,
      user: {
        id: row.user_id,
        email: row.email,
        fullName: row.full_name,
        mustChangePassword: row.must_change_password,
        roleKey: row.role_key,
        roleName: row.role_name,
      },
      permissions: new Set(row.perms),
    };
    next();
  } catch (err) {
    next(err);
  }
};
