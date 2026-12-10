import { Router, type Request } from 'express';
import { z } from 'zod';
import { recordAudit } from '../../core/audit.js';
import { AppError } from '../../core/errors.js';
import { paginationShape, parsePagination, parseSort, toPage } from '../../core/pagination.js';
import { validate } from '../../core/validate.js';
import { withTx, type Tx } from '../../db/tx.js';
import { requirePermission } from '../../middleware/requirePermission.js';
import { appPool } from '../../middleware/session.js';

const router = Router();

const nameSchema = z
  .string('Name is required')
  .trim()
  .min(1, 'Name is required')
  .max(50, 'Name must be at most 50 characters');
const codeSchema = z
  .string('Code is required')
  .regex(/^[A-Z]{2,5}$/, 'Code must be 2 to 5 uppercase letters A-Z');
const descriptionSchema = z.string().trim().max(500, 'Description must be at most 500 characters').nullish();

const createBody = z.object({
  name: nameSchema,
  code: codeSchema,
  description: descriptionSchema,
  isActive: z.boolean().optional(),
});
const updateBody = z
  .object({
    name: nameSchema.optional(),
    code: codeSchema.optional(),
    description: descriptionSchema,
    isActive: z.boolean().optional(),
  })
  .refine((b) => Object.keys(b).length > 0, { message: 'No changes supplied' });
const idParams = z.object({ id: z.string().uuid('Invalid category id') });
const listQuery = z.object({
  ...paginationShape,
  q: z.string().trim().max(100).optional(),
  isActive: z.enum(['true', 'false']).optional(),
  sort: z.string().optional(),
});

interface CategoryRow {
  id: string;
  name: string;
  code: string;
  description: string | null;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
  last_value: number;
}

const SELECT = `SELECT k.id, k.name, k.code, k.description, k.is_active, k.created_at, k.updated_at,
                       COALESCE(c.last_value, 0) AS last_value
                  FROM asset_categories k LEFT JOIN asset_id_counters c ON c.category_id = k.id`;

function toDto(r: CategoryRow) {
  return {
    id: r.id,
    name: r.name,
    code: r.code,
    description: r.description,
    isActive: r.is_active,
    tagsIssued: r.last_value,
    codeLocked: r.last_value > 0,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

const auditFields = (req: Request) => ({
  userId: req.auth!.user.id,
  userEmail: req.auth!.user.email,
  ip: req.ip ?? null,
  userAgent: req.get('user-agent')?.slice(0, 500) ?? null,
  requestId: String(req.id),
});

const snapshot = (r: CategoryRow) => ({
  name: r.name,
  code: r.code,
  description: r.description,
  isActive: r.is_active,
});

async function assertUnique(tx: Tx, fields: { name?: string; code?: string }, exceptId?: string) {
  const errors: Record<string, string> = {};
  if (fields.name !== undefined) {
    const { rows } = await tx.query(
      'SELECT 1 FROM asset_categories WHERE lower(name) = lower($1) AND ($2::uuid IS NULL OR id <> $2)',
      [fields.name, exceptId ?? null],
    );
    if (rows.length) errors.name = 'A category with this name already exists';
  }
  if (fields.code !== undefined) {
    const { rows } = await tx.query(
      'SELECT 1 FROM asset_categories WHERE lower(code) = lower($1) AND ($2::uuid IS NULL OR id <> $2)',
      [fields.code, exceptId ?? null],
    );
    if (rows.length) errors.code = 'A category with this code already exists';
  }
  if (Object.keys(errors).length) throw AppError.validation(errors);
}

const SORTS = { name: 'lower(k.name)', code: 'k.code', isActive: 'k.is_active', createdAt: 'k.created_at' };

router.get('/', requirePermission('categories.view'), validate({ query: listQuery }), async (req, res, next) => {
  try {
    const q = req.query as unknown as z.infer<typeof listQuery>;
    const p = parsePagination(q);
    const sort = parseSort(q.sort, SORTS, { field: 'name' }, 'k.id');
    const where: string[] = [];
    const params: unknown[] = [];
    if (q.q) {
      params.push(`%${q.q.replace(/[\\%_]/g, '\\$&')}%`);
      where.push(`(k.name ILIKE $${params.length} OR k.code ILIKE $${params.length})`);
    }
    if (q.isActive) {
      params.push(q.isActive === 'true');
      where.push(`k.is_active = $${params.length}`);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const pool = appPool(req);
    const total = await pool.query<{ n: string }>(`SELECT count(*) AS n FROM asset_categories k ${clause}`, params);
    const { rows } = await pool.query<CategoryRow>(
      `${SELECT} ${clause} ORDER BY ${sort.orderBy} LIMIT ${p.limit} OFFSET ${p.offset}`,
      params,
    );
    res.json(toPage(rows.map(toDto), p, Number(total.rows[0]!.n)));
  } catch (err) {
    next(err);
  }
});

router.get('/:id', requirePermission('categories.view'), validate({ params: idParams }), async (req, res, next) => {
  try {
    const { rows } = await appPool(req).query<CategoryRow>(`${SELECT} WHERE k.id = $1`, [req.params.id]);
    if (!rows[0]) throw AppError.notFound('CATEGORY_NOT_FOUND', 'Category not found');
    res.json(toDto(rows[0]));
  } catch (err) {
    next(err);
  }
});

router.post('/', requirePermission('categories.manage'), validate({ body: createBody }), async (req, res, next) => {
  try {
    const b = req.body as z.infer<typeof createBody>;
    const created = await withTx(appPool(req), async (tx) => {
      await assertUnique(tx, { name: b.name, code: b.code });
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO asset_categories (name, code, description, is_active)
         VALUES ($1, $2, $3, COALESCE($4, true)) RETURNING id`,
        [b.name, b.code, b.description || null, b.isActive ?? null],
      );
      const id = ins.rows[0]!.id;
      const { rows } = await tx.query<CategoryRow>(`${SELECT} WHERE k.id = $1`, [id]);
      await recordAudit(tx, {
        ...auditFields(req),
        action: 'category.create',
        recordType: 'asset_category',
        recordId: id,
        newValue: snapshot(rows[0]!),
      });
      return rows[0]!;
    });
    res.status(201).json(toDto(created));
  } catch (err) {
    next(err);
  }
});

router.patch(
  '/:id',
  requirePermission('categories.manage'),
  validate({ params: idParams, body: updateBody }),
  async (req, res, next) => {
    try {
      const id = req.params.id as string;
      const b = req.body as z.infer<typeof updateBody>;
      const updated = await withTx(appPool(req), async (tx) => {
        const cur = await tx.query<CategoryRow>(`${SELECT} WHERE k.id = $1 FOR UPDATE OF k`, [id]);
        const before = cur.rows[0];
        if (!before) throw AppError.notFound('CATEGORY_NOT_FOUND', 'Category not found');
        // Lock the counter so no tag can be issued while we decide whether the code may change.
        const counter = await tx.query<{ last_value: number }>(
          'SELECT last_value FROM asset_id_counters WHERE category_id = $1 FOR UPDATE',
          [id],
        );
        const issued = (counter.rows[0]?.last_value ?? 0) > 0;
        if (b.code !== undefined && b.code !== before.code && issued) {
          throw AppError.validation({ code: 'Code cannot be changed once asset tags have been issued' });
        }
        await assertUnique(
          tx,
          {
            name: b.name !== undefined && b.name.toLowerCase() !== before.name.toLowerCase() ? b.name : undefined,
            code: b.code !== undefined && b.code !== before.code ? b.code : undefined,
          },
          id,
        );
        await tx.query(
          `UPDATE asset_categories SET
             name = COALESCE($2, name), code = COALESCE($3, code),
             description = CASE WHEN $4::boolean THEN $5 ELSE description END,
             is_active = COALESCE($6, is_active)
           WHERE id = $1`,
          [id, b.name ?? null, b.code ?? null, b.description !== undefined, b.description || null, b.isActive ?? null],
        );
        const { rows } = await tx.query<CategoryRow>(`${SELECT} WHERE k.id = $1`, [id]);
        const after = rows[0]!;
        const action =
          b.isActive !== undefined && b.isActive !== before.is_active
            ? after.is_active
              ? 'category.activate'
              : 'category.deactivate'
            : 'category.update';
        await recordAudit(tx, {
          ...auditFields(req),
          action,
          recordType: 'asset_category',
          recordId: id,
          previousValue: snapshot(before),
          newValue: snapshot(after),
        });
        return after;
      });
      res.json(toDto(updated));
    } catch (err) {
      next(err);
    }
  },
);

export default router;
