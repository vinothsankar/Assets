import { Router, type Request } from 'express';
import { z } from 'zod';
import { recordAudit } from '../../core/audit.js';
import { AppError } from '../../core/errors.js';
import { validate } from '../../core/validate.js';
import { withTx, type Tx } from '../../db/tx.js';
import { requirePermission } from '../../middleware/requirePermission.js';
import { appPool } from '../../middleware/session.js';

/** Office and storage locations (asset_locations): list, create, edit, deactivate. */
const router = Router();

const query = z.object({
  isActive: z.enum(['true', 'false']).optional(),
  type: z.enum(['office', 'storage']).optional(),
});
const idParams = z.object({ id: z.string().uuid('Invalid location id') });
const name = z.string('Name is required').trim().min(1, 'Name is required').max(100, 'Name must be at most 100 characters');
const address = z.string().trim().max(300, 'Address must be at most 300 characters').nullish();
const parent = z.string().uuid('Parent location is invalid').nullish();

const createBody = z
  .object({ name, type: z.enum(['office', 'storage'], 'Type must be office or storage'), parentLocationId: parent, address })
  .strict();
const updateBody = z
  .object({ name: name.optional(), parentLocationId: parent, address, isActive: z.boolean().optional() })
  .strict()
  .refine((b) => Object.keys(b).length > 0, { message: 'No changes supplied' });

interface Row {
  id: string;
  name: string;
  type: 'office' | 'storage';
  parentLocationId: string | null;
  address: string | null;
  isActive: boolean;
}
const SELECT = `SELECT id, name, type, parent_location_id AS "parentLocationId", address, is_active AS "isActive"
  FROM asset_locations`;

const auditFields = (req: Request) => ({
  userId: req.auth!.user.id,
  userEmail: req.auth!.user.email,
  ip: req.ip ?? null,
  userAgent: req.get('user-agent')?.slice(0, 500) ?? null,
  requestId: String(req.id),
});

async function assertValid(tx: Tx, f: { name?: string; type: string; parentLocationId?: string | null }, exceptId?: string) {
  const errors: Record<string, string> = {};
  if (f.name !== undefined) {
    const { rows } = await tx.query(
      'SELECT 1 FROM asset_locations WHERE lower(name) = lower($1) AND ($2::uuid IS NULL OR id <> $2)',
      [f.name, exceptId ?? null],
    );
    if (rows.length) errors.name = 'A location with this name already exists';
  }
  if (f.parentLocationId) {
    if (f.type === 'office') errors.parentLocationId = 'An office location cannot have a parent';
    else {
      const { rows } = await tx.query<{ type: string }>('SELECT type FROM asset_locations WHERE id = $1', [f.parentLocationId]);
      if (!rows[0]) errors.parentLocationId = 'Parent location not found';
      else if (rows[0].type !== 'office') errors.parentLocationId = 'The parent must be an office location';
      else if (f.parentLocationId === exceptId) errors.parentLocationId = 'A location cannot be its own parent';
    }
  }
  if (Object.keys(errors).length) throw AppError.validation(errors);
}

router.get('/', requirePermission('locations.view'), validate({ query }), async (req, res, next) => {
  try {
    const q = req.query as z.infer<typeof query>;
    const { rows } = await appPool(req).query(
      `${SELECT} WHERE ($1::boolean IS NULL OR is_active = $1) AND ($2::text IS NULL OR type = $2)
        ORDER BY lower(name), id`,
      [q.isActive ? q.isActive === 'true' : null, q.type ?? null],
    );
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

router.post('/', requirePermission('locations.manage'), validate({ body: createBody }), async (req, res, next) => {
  try {
    const b = req.body as z.infer<typeof createBody>;
    const created = await withTx(appPool(req), async (tx) => {
      await assertValid(tx, { name: b.name, type: b.type, parentLocationId: b.parentLocationId });
      const { rows } = await tx.query<Row>(
        `INSERT INTO asset_locations (name, type, parent_location_id, address) VALUES ($1, $2, $3, $4)
         RETURNING id, name, type, parent_location_id AS "parentLocationId", address, is_active AS "isActive"`,
        [b.name, b.type, b.type === 'storage' ? (b.parentLocationId ?? null) : null, b.address || null],
      );
      await recordAudit(tx, {
        ...auditFields(req),
        action: 'location.create',
        recordType: 'asset_location',
        recordId: rows[0]!.id,
        newValue: rows[0]!,
      });
      return rows[0]!;
    });
    res.status(201).json(created);
  } catch (err) {
    next(err);
  }
});

router.patch(
  '/:id',
  requirePermission('locations.manage'),
  validate({ params: idParams, body: updateBody }),
  async (req, res, next) => {
    try {
      const b = req.body as z.infer<typeof updateBody>;
      const id = req.params.id as string;
      const updated = await withTx(appPool(req), async (tx) => {
        const cur = await tx.query<Row>(`${SELECT} WHERE id = $1 FOR UPDATE`, [id]);
        const before = cur.rows[0];
        if (!before) throw AppError.notFound('LOCATION_NOT_FOUND', 'Location not found');
        const parentId = 'parentLocationId' in b ? (b.parentLocationId ?? null) : before.parentLocationId;
        await assertValid(tx, { name: b.name, type: before.type, parentLocationId: parentId }, id);
        const { rows } = await tx.query<Row>(
          `UPDATE asset_locations SET name = $2, parent_location_id = $3, address = $4, is_active = $5, updated_at = now()
            WHERE id = $1
        RETURNING id, name, type, parent_location_id AS "parentLocationId", address, is_active AS "isActive"`,
          [
            id,
            b.name ?? before.name,
            before.type === 'storage' ? parentId : null,
            'address' in b ? b.address || null : before.address,
            b.isActive ?? before.isActive,
          ],
        );
        await recordAudit(tx, {
          ...auditFields(req),
          action: 'location.update',
          recordType: 'asset_location',
          recordId: id,
          previousValue: before,
          newValue: rows[0]!,
        });
        return rows[0]!;
      });
      res.json(updated);
    } catch (err) {
      next(err);
    }
  },
);

export default router;