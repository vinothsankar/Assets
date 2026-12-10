import { Router, type Request } from 'express';
import { z } from 'zod';
import { recordAudit } from '../../core/audit.js';
import { AppError } from '../../core/errors.js';
import { hashPassword } from '../../core/password.js';
import { validate } from '../../core/validate.js';
import { withTx, type Tx } from '../../db/tx.js';
import { requirePermission } from '../../middleware/requirePermission.js';
import { appPool } from '../../middleware/session.js';

/**
 * User management (Super_Admin). There are deliberately no endpoints to create, edit or
 * delete roles or their permission sets; roles are fixed and seeded.
 */
const router = Router();

const ROLE_KEYS = ['super_admin', 'it_admin', 'it_manager', 'viewer'] as const;
const LAST_ADMIN_MSG = 'At least one active Super_Admin is required';

const idParams = z.object({ id: z.string().uuid('User id is invalid') });
const email = z.string().trim().toLowerCase().email('Email is invalid').max(254);
const fullName = z.string().trim().min(1, 'Full name is required').max(200);
const password = z.string().min(12, 'Password must be at least 12 characters').max(128);
const roleKey = z.enum(ROLE_KEYS);

const createBody = z.object({ email, fullName, roleKey, password }).strict();
const updateBody = z
  .object({ email: email.optional(), fullName: fullName.optional() })
  .strict()
  .refine((v) => v.email !== undefined || v.fullName !== undefined, 'Nothing to update');
const roleBody = z.object({ roleKey }).strict();
const resetBody = z.object({ newPassword: password }).strict();
const listQuery = z.object({
  q: z.string().trim().min(1).max(100).optional(),
  roleKey: roleKey.optional(),
  isActive: z.enum(['true', 'false']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

interface UserRow {
  id: string;
  email: string;
  fullName: string;
  roleKey: string;
  roleName: string;
  isActive: boolean;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

const SELECT_USER = `SELECT u.id, u.email, u.full_name AS "fullName", r.key AS "roleKey", r.name AS "roleName",
       u.is_active AS "isActive", u.must_change_password AS "mustChangePassword",
       u.last_login_at AS "lastLoginAt", u.created_at AS "createdAt", u.updated_at AS "updatedAt"
  FROM users u JOIN roles r ON r.id = u.role_id`;

type Queryable = Pick<Tx, 'query'>;

async function loadUser(db: Queryable, id: string, lock = false): Promise<UserRow> {
  const { rows } = await db.query<UserRow>(`${SELECT_USER} WHERE u.id = $1${lock ? ' FOR UPDATE OF u' : ''}`, [id]);
  if (!rows[0]) throw AppError.notFound('USER_NOT_FOUND', 'User not found');
  return rows[0];
}

/** Serializes changes that could remove the last active Super_Admin. */
async function lockSuperAdminChanges(tx: Tx): Promise<void> {
  await tx.query(`SELECT pg_advisory_xact_lock(hashtext('itam.super-admin-guard'))`);
}

async function assertAnotherActiveSuperAdmin(tx: Tx, excludeId: string): Promise<void> {
  const { rows } = await tx.query(
    `SELECT 1 FROM users u JOIN roles r ON r.id = u.role_id
      WHERE r.key = 'super_admin' AND u.is_active AND u.id <> $1 LIMIT 1`,
    [excludeId],
  );
  if (!rows[0]) throw AppError.conflict('LAST_SUPER_ADMIN', LAST_ADMIN_MSG);
}

const meta = (req: Request) => ({
  userId: req.auth!.user.id,
  userEmail: req.auth!.user.email,
  ip: req.ip ?? null,
  userAgent: req.get('user-agent')?.slice(0, 500) ?? null,
  requestId: String(req.id),
});

/** Audit snapshot of a user; never includes credentials. */
const snapshot = (u: UserRow) => ({
  email: u.email,
  fullName: u.fullName,
  role: u.roleKey,
  isActive: u.isActive,
});

const isUniqueViolation = (err: unknown) => (err as { code?: string })?.code === '23505';
const emailTaken = () => AppError.conflict('EMAIL_IN_USE', 'A user with this email already exists');

router.get('/roles', requirePermission('roles.view'), async (req, res, next) => {
  try {
    const { rows } = await appPool(req).query(
      `SELECT r.key, r.name, r.description,
              COALESCE((SELECT array_agg(rp.permission_key ORDER BY rp.permission_key)
                          FROM role_permissions rp WHERE rp.role_id = r.id), '{}') AS permissions
         FROM roles r ORDER BY array_position(ARRAY['super_admin','it_admin','it_manager','viewer'], r.key), r.key`,
    );
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

router.get('/', requirePermission('users.view'), validate({ query: listQuery }), async (req, res, next) => {
  try {
    const q = req.query as unknown as z.infer<typeof listQuery>;
    const params = [
      q.q ? `%${q.q.replace(/[\\%_]/g, '\\$&')}%` : null,
      q.roleKey ?? null,
      q.isActive ? q.isActive === 'true' : null,
    ];
    const where = `WHERE ($1::text IS NULL OR u.email ILIKE $1 OR u.full_name ILIKE $1)
                     AND ($2::text IS NULL OR r.key = $2) AND ($3::boolean IS NULL OR u.is_active = $3)`;
    const pool = appPool(req);
    const total = await pool.query<{ n: string }>(
      `SELECT count(*) AS n FROM users u JOIN roles r ON r.id = u.role_id ${where}`,
      params,
    );
    const { rows } = await pool.query<UserRow>(
      `${SELECT_USER} ${where} ORDER BY lower(u.full_name), u.id LIMIT $4 OFFSET $5`,
      [...params, q.pageSize, (q.page - 1) * q.pageSize],
    );
    res.json({ data: rows, page: q.page, pageSize: q.pageSize, total: Number(total.rows[0]?.n ?? 0) });
  } catch (err) {
    next(err);
  }
});

router.get('/:id', requirePermission('users.view'), validate({ params: idParams }), async (req, res, next) => {
  try {
    res.json(await loadUser(appPool(req), req.params.id as string));
  } catch (err) {
    next(err);
  }
});

router.post('/', requirePermission('users.manage'), validate({ body: createBody }), async (req, res, next) => {
  try {
    const b = req.body as z.infer<typeof createBody>;
    const passwordHash = await hashPassword(b.password);
    const created = await withTx(appPool(req), async (tx) => {
      const role = await tx.query<{ id: string }>('SELECT id FROM roles WHERE key = $1', [b.roleKey]);
      if (!role.rows[0]) throw AppError.validation({ roleKey: 'Role not found' });
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO users (email, full_name, password_hash, role_id, is_active, must_change_password)
         VALUES ($1, $2, $3, $4, true, true) RETURNING id`,
        [b.email, b.fullName, passwordHash, role.rows[0].id],
      );
      const user = await loadUser(tx, ins.rows[0]!.id);
      await recordAudit(tx, {
        ...meta(req),
        action: 'user_create',
        recordType: 'user',
        recordId: user.id,
        newValue: snapshot(user),
      });
      return user;
    }).catch((err: unknown) => {
      throw isUniqueViolation(err) ? emailTaken() : err;
    });
    res.status(201).json(created);
  } catch (err) {
    next(err);
  }
});

router.patch(
  '/:id',
  requirePermission('users.manage'),
  validate({ params: idParams, body: updateBody }),
  async (req, res, next) => {
    try {
      const b = req.body as z.infer<typeof updateBody>;
      const id = req.params.id as string;
      const updated = await withTx(appPool(req), async (tx) => {
        const before = await loadUser(tx, id, true);
        await tx.query(
          `UPDATE users SET email = COALESCE($2, email), full_name = COALESCE($3, full_name),
                  updated_at = now(), version = version + 1 WHERE id = $1`,
          [id, b.email ?? null, b.fullName ?? null],
        );
        const after = await loadUser(tx, id);
        await recordAudit(tx, {
          ...meta(req),
          action: 'user_update',
          recordType: 'user',
          recordId: id,
          previousValue: snapshot(before),
          newValue: snapshot(after),
        });
        return after;
      }).catch((err: unknown) => {
        throw isUniqueViolation(err) ? emailTaken() : err;
      });
      res.json(updated);
    } catch (err) {
      next(err);
    }
  },
);

router.put(
  '/:id/role',
  requirePermission('users.manage'),
  validate({ params: idParams, body: roleBody }),
  async (req, res, next) => {
    try {
      const { roleKey: newRole } = req.body as z.infer<typeof roleBody>;
      const id = req.params.id as string;
      const updated = await withTx(appPool(req), async (tx) => {
        await lockSuperAdminChanges(tx);
        const before = await loadUser(tx, id, true);
        if (before.roleKey === newRole) return before;
        if (before.roleKey === 'super_admin' && before.isActive) await assertAnotherActiveSuperAdmin(tx, id);
        await tx.query(
          `UPDATE users SET role_id = (SELECT id FROM roles WHERE key = $2), updated_at = now(),
                  version = version + 1 WHERE id = $1`,
          [id, newRole],
        );
        const after = await loadUser(tx, id);
        await recordAudit(tx, {
          ...meta(req),
          action: 'user_role_change',
          recordType: 'user',
          recordId: id,
          previousValue: snapshot(before),
          newValue: snapshot(after),
        });
        return after;
      });
      res.json(updated);
    } catch (err) {
      next(err);
    }
  },
);

function setActive(active: boolean) {
  return async (req: Request, res: import('express').Response, next: import('express').NextFunction) => {
    try {
      const id = req.params.id as string;
      const updated = await withTx(appPool(req), async (tx) => {
        await lockSuperAdminChanges(tx);
        const before = await loadUser(tx, id, true);
        if (before.isActive === active) return before;
        if (!active && before.roleKey === 'super_admin') await assertAnotherActiveSuperAdmin(tx, id);
        await tx.query('UPDATE users SET is_active = $2, updated_at = now(), version = version + 1 WHERE id = $1', [
          id,
          active,
        ]);
        if (!active) {
          await tx.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [id]);
        }
        const after = await loadUser(tx, id);
        await recordAudit(tx, {
          ...meta(req),
          action: active ? 'user_activate' : 'user_deactivate',
          recordType: 'user',
          recordId: id,
          previousValue: snapshot(before),
          newValue: snapshot(after),
        });
        return after;
      });
      res.json(updated);
    } catch (err) {
      next(err);
    }
  };
}

router.post(
  '/:id/deactivate',
  requirePermission('users.manage'),
  validate({ params: idParams }),
  setActive(false),
);
router.post('/:id/activate', requirePermission('users.manage'), validate({ params: idParams }), setActive(true));

router.post(
  '/:id/reset-password',
  requirePermission('users.manage'),
  validate({ params: idParams, body: resetBody }),
  async (req, res, next) => {
    try {
      const { newPassword } = req.body as z.infer<typeof resetBody>;
      const id = req.params.id as string;
      const hash = await hashPassword(newPassword);
      await withTx(appPool(req), async (tx) => {
        const user = await loadUser(tx, id, true);
        await tx.query(
          `UPDATE users SET password_hash = $2, must_change_password = true, failed_login_count = 0,
                  locked_until = NULL, updated_at = now(), version = version + 1 WHERE id = $1`,
          [id, hash],
        );
        await tx.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [id]);
        await recordAudit(tx, {
          ...meta(req),
          action: 'user_password_reset',
          recordType: 'user',
          recordId: id,
          newValue: { email: user.email, mustChangePassword: true },
        });
      });
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  },
);

export default router;
