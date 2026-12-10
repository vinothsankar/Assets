import { randomBytes } from 'node:crypto';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { recordAudit } from '../../core/audit.js';
import { AppError } from '../../core/errors.js';
import { createMailer, type Mailer } from '../../core/mailer.js';
import { burnVerify, hashPassword, verifyPassword } from '../../core/password.js';
import { validate } from '../../core/validate.js';
import { withTx } from '../../db/tx.js';
import { requireAuth } from '../../middleware/requirePermission.js';
import {
  appEnv,
  appPool,
  clearSessionCookie,
  cookieOptions,
  SESSION_COOKIE,
  sha256Hex,
} from '../../middleware/session.js';

const router = Router();

const LOCK_THRESHOLD = 5;
const LOCK_MINUTES = 15;

const loginBody = z.object({
  email: z.string().trim().min(1).max(254),
  password: z.string().min(1).max(1024),
});

interface UserRow {
  id: string;
  email: string;
  full_name: string;
  password_hash: string;
  is_active: boolean;
  must_change_password: boolean;
  locked: boolean;
  role_key: string;
  role_name: string;
}

const invalidCredentials = () =>
  new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');

const clientMeta = (req: Request) => ({
  ip: req.ip ?? null,
  userAgent: req.get('user-agent')?.slice(0, 500) ?? null,
});

router.post('/login', validate({ body: loginBody }), async (req, res, next) => {
  try {
    const { email, password } = req.body as z.infer<typeof loginBody>;
    const env = appEnv(req);
    const pool = appPool(req);

    const { rows } = await pool.query<UserRow>(
      `SELECT u.id, u.email, u.full_name, u.password_hash, u.is_active, u.must_change_password,
              (u.locked_until IS NOT NULL AND u.locked_until > now()) AS locked,
              r.key AS role_key, r.name AS role_name
         FROM users u JOIN roles r ON r.id = u.role_id
        WHERE lower(u.email) = lower($1)`,
      [email],
    );
    const user = rows[0];
    if (!user) {
      await burnVerify(password);
      throw invalidCredentials();
    }
    // Always verify, so locked, inactive and wrong-password paths cost the same.
    const ok = await verifyPassword(user.password_hash, password);
    if (user.locked) {
      throw new AppError(423, 'ACCOUNT_LOCKED', 'Account is temporarily locked, try again later');
    }
    if (!ok || !user.is_active) {
      if (user.is_active) {
        // Consecutive failures within the window; an expired lock or a stale window restarts the count.
        await pool.query(
          `UPDATE users SET
             failed_login_count = base.n + 1,
             locked_until = CASE WHEN base.n + 1 >= $2 THEN now() + ($3::int * interval '1 minute') ELSE NULL END
            FROM (SELECT id, CASE WHEN updated_at < now() - ($3::int * interval '1 minute')
                                    OR (locked_until IS NOT NULL AND locked_until <= now())
                                  THEN 0 ELSE failed_login_count END AS n
                    FROM users WHERE id = $1) base
           WHERE users.id = base.id`,
          [user.id, LOCK_THRESHOLD, LOCK_MINUTES],
        );
      }
      throw invalidCredentials();
    }

    const token = randomBytes(32).toString('base64url');
    const csrfToken = randomBytes(32).toString('base64url');
    const { ip, userAgent } = clientMeta(req);
    await withTx(pool, async (tx) => {
      await tx.query(
        `INSERT INTO sessions (token_hash, user_id, csrf_token, expires_at, ip, user_agent)
         VALUES ($1, $2, $3, now() + (COALESCE(
                   (SELECT (value #>> '{}')::int FROM application_settings
                     WHERE key = 'session_absolute_hours' AND jsonb_typeof(value) = 'number'),
                   $4::int) * interval '1 hour'), $5::inet, $6)`,
        [sha256Hex(token), user.id, csrfToken, env.SESSION_ABSOLUTE_HOURS, ip, userAgent],
      );
      await tx.query(
        `UPDATE users SET failed_login_count = 0, locked_until = NULL, last_login_at = now() WHERE id = $1`,
        [user.id],
      );
      await recordAudit(tx, {
        userId: user.id,
        userEmail: user.email,
        action: 'login',
        recordType: 'session',
        ip,
        userAgent,
        requestId: String(req.id),
      });
    });

    res.cookie(SESSION_COOKIE, token, {
      ...cookieOptions(env),
      maxAge: env.SESSION_ABSOLUTE_HOURS * 3600 * 1000,
    });
    const perms = await pool.query<{ permission_key: string }>(
      `SELECT rp.permission_key FROM role_permissions rp
         JOIN users u ON u.role_id = rp.role_id WHERE u.id = $1 ORDER BY 1`,
      [user.id],
    );
    res.json({
      user: {
        id: user.id,
        email: user.email,
        fullName: user.full_name,
        role: { key: user.role_key, name: user.role_name },
        mustChangePassword: user.must_change_password,
      },
      permissions: perms.rows.map((r) => r.permission_key),
      csrfToken,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/me', requireAuth, (req, res) => {
  const a = req.auth!;
  res.json({
    user: {
      id: a.user.id,
      email: a.user.email,
      fullName: a.user.fullName,
      role: { key: a.user.roleKey, name: a.user.roleName },
      mustChangePassword: a.user.mustChangePassword,
    },
    permissions: [...a.permissions].sort(),
    csrfToken: a.csrfToken,
  });
});

router.post('/logout', requireAuth, async (req, res, next) => {
  try {
    const a = req.auth!;
    const pool = appPool(req);
    await withTx(pool, async (tx) => {
      await tx.query('UPDATE sessions SET revoked_at = now() WHERE token_hash = $1', [a.sessionHash]);
      await recordAudit(tx, {
        userId: a.user.id,
        userEmail: a.user.email,
        action: 'logout',
        recordType: 'session',
        ...clientMeta(req),
        requestId: String(req.id),
      });
    });
    clearSessionCookie(res, appEnv(req));
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

const newPasswordSchema = z.string().min(12).max(128);

const changePasswordBody = z.object({
  currentPassword: z.string().min(1).max(1024),
  newPassword: newPasswordSchema,
});

router.post('/change-password', requireAuth, validate({ body: changePasswordBody }), async (req, res, next) => {
  try {
    const a = req.auth!;
    const { currentPassword, newPassword } = req.body as z.infer<typeof changePasswordBody>;
    const pool = appPool(req);
    const { rows } = await pool.query<{ password_hash: string }>(
      'SELECT password_hash FROM users WHERE id = $1',
      [a.user.id],
    );
    if (!rows[0] || !(await verifyPassword(rows[0].password_hash, currentPassword))) {
      throw new AppError(400, 'INVALID_CURRENT_PASSWORD', 'Current password is incorrect');
    }
    const newHash = await hashPassword(newPassword);
    await withTx(pool, async (tx) => {
      await tx.query(
        `UPDATE users SET password_hash = $2, must_change_password = false WHERE id = $1`,
        [a.user.id, newHash],
      );
      await tx.query(
        `UPDATE sessions SET revoked_at = now()
          WHERE user_id = $1 AND revoked_at IS NULL AND token_hash <> $2`,
        [a.user.id, a.sessionHash],
      );
      await recordAudit(tx, {
        userId: a.user.id,
        userEmail: a.user.email,
        action: 'password_change',
        recordType: 'user',
        recordId: a.user.id,
        ...clientMeta(req),
        requestId: String(req.id),
      });
    });
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

const RESET_TOKEN_MINUTES = 60;
const GENERIC_FORGOT = {
  message: 'If an account exists for that email, a password reset link has been sent.',
};

const forgotBody = z.object({ email: z.string().trim().min(1).max(254) });

router.post('/forgot-password', validate({ body: forgotBody }), async (req, res, next) => {
  try {
    const { email } = req.body as z.infer<typeof forgotBody>;
    const env = appEnv(req);
    const pool = appPool(req);
    const { rows } = await pool.query<{ id: string; email: string }>(
      'SELECT id, email FROM users WHERE lower(email) = lower($1) AND is_active',
      [email],
    );
    const user = rows[0];
    if (user) {
      const token = randomBytes(32).toString('base64url');
      await pool.query(
        `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at, requested_ip)
         VALUES ($1, $2, now() + ($3::int * interval '1 minute'), $4::inet)`,
        [user.id, sha256Hex(token), RESET_TOKEN_MINUTES, req.ip ?? null],
      );
      const base = (env.APP_BASE_URL ?? env.CORS_ORIGINS[0] ?? '').replace(/\/+$/, '');
      const link = `${base}/reset-password?token=${encodeURIComponent(token)}`;
      // Not awaited, so the response time does not reveal whether the account exists.
      const mailer = (req.app.locals.mailer as Mailer | undefined) ?? createMailer(env, req.log);
      mailer.sendPasswordReset(user.email, link).catch((err: unknown) => {
        req.log.error({ err }, 'failed to send password reset email');
      });
    }
    res.json(GENERIC_FORGOT);
  } catch (err) {
    next(err);
  }
});

const resetBody = z.object({
  token: z.string().min(1).max(512),
  newPassword: newPasswordSchema,
});

router.post('/reset-password', validate({ body: resetBody }), async (req, res, next) => {
  try {
    const { token, newPassword } = req.body as z.infer<typeof resetBody>;
    const pool = appPool(req);
    const newHash = await hashPassword(newPassword);
    await withTx(pool, async (tx) => {
      // Single statement claims the token, so concurrent uses cannot both succeed.
      const claimed = await tx.query<{ user_id: string; email: string }>(
        `UPDATE password_reset_tokens t SET used_at = now()
           FROM users u
          WHERE t.token_hash = $1 AND t.used_at IS NULL AND t.expires_at > now()
            AND u.id = t.user_id AND u.is_active
        RETURNING t.user_id, u.email`,
        [sha256Hex(token)],
      );
      const row = claimed.rows[0];
      if (!row) {
        throw new AppError(400, 'INVALID_OR_EXPIRED_TOKEN', 'The reset link is invalid or has expired');
      }
      await tx.query(
        `UPDATE users SET password_hash = $2, must_change_password = false,
                failed_login_count = 0, locked_until = NULL WHERE id = $1`,
        [row.user_id, newHash],
      );
      await tx.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [
        row.user_id,
      ]);
      await recordAudit(tx, {
        userId: row.user_id,
        userEmail: row.email,
        action: 'password_reset',
        recordType: 'user',
        recordId: row.user_id,
        ...clientMeta(req),
        requestId: String(req.id),
      });
    });
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

export default router;
