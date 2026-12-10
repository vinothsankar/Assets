import { Router, type Request } from 'express';
import { z } from 'zod';
import { recordAudit } from '../../core/audit.js';
import { AppError } from '../../core/errors.js';
import { validate } from '../../core/validate.js';
import { withTx } from '../../db/tx.js';
import { requirePermission } from '../../middleware/requirePermission.js';
import { appPool } from '../../middleware/session.js';

/** Departments: list (used by employee forms and filters), create, rename, deactivate. */
const router = Router();

const query = z.object({ isActive: z.enum(['true', 'false']).optional() });
const idParams = z.object({ id: z.string().uuid('Invalid department id') });
const name = z.string('Name is required').trim().min(1, 'Name is required').max(100, 'Name must be at most 100 characters');
const createBody = z.object({ name }).strict();
const updateBody = z
  .object({ name: name.optional(), isActive: z.boolean().optional() })
  .strict()
  .refine((b) => Object.keys(b).length > 0, { message: 'No changes supplied' });

interface Row {
  id: string;
  name: string;
  isActive: boolean;
}
const auditFields = (req: Request) => ({
  userId: req.auth!.user.id,
  userEmail: req.auth!.user.email,
  ip: req.ip ?? null,
  userAgent: req.get('user-agent')?.slice(0, 500) ?? null,
  requestId: String(req.id),
});
const isUnique = (e: unknown) => (e as { code?: string })?.code === '23505';
const dup = () => AppError.validation({ name: 'A department with this name already exists' });

router.get('/', requirePermission('employees.view'), validate({ query }), async (req, res, next) => {
  try {
    const q = req.query as z.infer<typeof query>;
    const { rows } = await appPool(req).query(
      `SELECT id, name, is_active AS "isActive" FROM departments
        WHERE ($1::boolean IS NULL OR is_active = $1) ORDER BY lower(name), id`,
      [q.isActive ? q.isActive === 'true' : null],
    );
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

router.post('/', requirePermission('departments.manage'), validate({ body: createBody }), async (req, res, next) => {
  try {
    const b = req.body as z.infer<typeof createBody>;
    const created = await withTx(appPool(req), async (tx) => {
      const { rows } = await tx.query<Row>(
        `INSERT INTO departments (name) VALUES ($1) RETURNING id, name, is_active AS "isActive"`,
        [b.name],
      );
      await recordAudit(tx, {
        ...auditFields(req),
        action: 'department.create',
        recordType: 'department',
        recordId: rows[0]!.id,
        newValue: rows[0]!,
      });
      return rows[0]!;
    }).catch((e: unknown) => {
      throw isUnique(e) ? dup() : e;
    });
    res.status(201).json(created);
  } catch (err) {
    next(err);
  }
});

router.patch(
  '/:id',
  requirePermission('departments.manage'),
  validate({ params: idParams, body: updateBody }),
  async (req, res, next) => {
    try {
      const b = req.body as z.infer<typeof updateBody>;
      const id = req.params.id as string;
      const updated = await withTx(appPool(req), async (tx) => {
        const cur = await tx.query<Row>(
          `SELECT id, name, is_active AS "isActive" FROM departments WHERE id = $1 FOR UPDATE`,
          [id],
        );
        const before = cur.rows[0];
        if (!before) throw AppError.notFound('DEPARTMENT_NOT_FOUND', 'Department not found');
        const { rows } = await tx.query<Row>(
          `UPDATE departments SET name = $2, is_active = $3, updated_at = now() WHERE id = $1
        RETURNING id, name, is_active AS "isActive"`,
          [id, b.name ?? before.name, b.isActive ?? before.isActive],
        );
        await recordAudit(tx, {
          ...auditFields(req),
          action: 'department.update',
          recordType: 'department',
          recordId: id,
          previousValue: before,
          newValue: rows[0]!,
        });
        return rows[0]!;
      }).catch((e: unknown) => {
        throw isUnique(e) ? dup() : e;
      });
      res.json(updated);
    } catch (err) {
      next(err);
    }
  },
);

export default router;