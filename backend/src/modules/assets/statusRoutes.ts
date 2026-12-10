import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import { recordAudit, recordHistory } from '../../core/audit.js';
import { AppError } from '../../core/errors.js';
import { zodFields } from '../../core/validate.js';
import { withTx, type Tx } from '../../db/tx.js';
import { ASSET_STATUSES, canTransition, type AssetStatus } from '../../domain/assetStateMachine.js';
import { gatedPermission, submitApproval } from '../approvals/service.js';
import { appPool } from '../../middleware/session.js';

/** Status endpoint and bulk update (requirements 3.16, 3.17, 11.2-11.6). Mounted before the `/:id` routes. */
const router = Router();

const MAX_BULK = 200;
const CONDITIONS = ['new', 'good', 'fair', 'damaged'] as const;
const needsReason = (s: string) => s === 'lost' || s === 'retired';

const reasonField = z
  .string('Reason must be text')
  .trim()
  .max(500, 'Reason must be at most 500 characters')
  .nullish()
  .transform((v) => (v ? v : null));

function reasonRule(
  v: { status?: string; reason?: string | null },
  ctx: z.RefinementCtx,
) {
  if (v.status && needsReason(v.status) && !v.reason) {
    ctx.addIssue({ code: 'custom', path: ['reason'], message: 'A reason of 1-500 characters is required for Lost and Retired' });
  }
}

const statusBody = z
  .object({
    status: z.enum(ASSET_STATUSES, 'Status is invalid'),
    reason: reasonField,
    version: z.number().int().min(1, 'Version is invalid').optional(),
  })
  .superRefine(reasonRule);

const uuid = (label: string) => z.string(`${label} is required`).uuid(`${label} is invalid`);

const bulkBody = z
  .object({
    assetIds: z
      .array(uuid('Asset id'), 'Select 1-200 assets')
      .min(1, 'Select at least one asset')
      .max(MAX_BULK, `Select at most ${MAX_BULK} assets`),
    status: z.enum(ASSET_STATUSES, 'Status is invalid').optional(),
    reason: reasonField,
    condition: z.enum(CONDITIONS, 'Condition must be new, good, fair or damaged').optional(),
    officeLocationId: uuid('Office location').optional(),
    storageLocationId: uuid('Storage location').optional(),
  })
  .superRefine((v, ctx) => {
    reasonRule(v, ctx);
    if (!v.status && !v.condition && !v.officeLocationId && !v.storageLocationId) {
      ctx.addIssue({ code: 'custom', path: ['status'], message: 'Provide a status, condition or location to change' });
    }
  });

const idParams = z.object({ id: uuid('Asset id') });

function check(schemas: { params?: z.ZodType; body?: z.ZodType }): RequestHandler {
  return (req, _res, next) => {
    for (const part of ['params', 'body'] as const) {
      const schema = schemas[part];
      if (!schema) continue;
      const r = schema.safeParse(req[part] ?? {});
      if (!r.success) {
        const fields = zodFields(r.error, part);
        next(
          part === 'body'
            ? AppError.unprocessable('VALIDATION_ERROR', 'Validation failed', { fields })
            : AppError.validation(fields),
        );
        return;
      }
      Object.defineProperty(req, part, { value: r.data, writable: true, configurable: true, enumerable: true });
    }
    next();
  };
}

interface Row {
  id: string;
  asset_tag: string;
  status: string;
  status_reason: string | null;
  condition: string;
  office_location_id: string | null;
  storage_location_id: string | null;
  version: number;
}

const COLS = 'id, asset_tag, status, status_reason, condition, office_location_id, storage_location_id, version';

const auditFields = (req: Request) => ({
  userId: req.auth!.user.id,
  userEmail: req.auth!.user.email,
  ip: req.ip ?? null,
  userAgent: req.get('user-agent')?.slice(0, 500) ?? null,
  requestId: String(req.id),
});

const view = (r: Row) => ({
  status: r.status,
  statusReason: r.status_reason,
  condition: r.condition,
  officeLocationId: r.office_location_id,
  storageLocationId: r.storage_location_id,
});

interface Change {
  status?: AssetStatus;
  reason?: string | null;
  condition?: string;
  officeLocationId?: string;
  storageLocationId?: string;
}

/** Why `before` cannot move to `target`, or null when the change is allowed. */
function statusRejection(before: Row, target: AssetStatus): { code: string; message: string } | null {
  const from = before.status as AssetStatus;
  if (from === target) return { code: 'ILLEGAL_STATUS_TRANSITION', message: `Asset is already ${target}` };
  if (!canTransition(from, target)) {
    return { code: 'ILLEGAL_STATUS_TRANSITION', message: `Cannot change status from ${from} to ${target}` };
  }
  if (from === 'assigned') {
    return { code: 'RETURN_REQUIRED_FIRST', message: 'Assigned assets must be returned before their status changes' };
  }
  if (target === 'assigned') {
    return { code: 'ASSIGNMENT_REQUIRED', message: 'Use the assignment flow to assign an asset' };
  }
  return null;
}

/** Applies the change to a locked row and writes history and audit. Caller has validated the status change. */
async function apply(tx: Tx, req: Request, before: Row, c: Change, action: string): Promise<Row> {
  const status = c.status ?? (before.status as AssetStatus);
  const statusChanged = status !== before.status;
  const reason = statusChanged ? (needsReason(status) ? (c.reason ?? null) : null) : before.status_reason;
  const { rows } = await tx.query<Row>(
    `UPDATE assets SET status = $2, status_reason = $3, condition = COALESCE($4, condition),
            office_location_id = COALESCE($5::uuid, office_location_id),
            storage_location_id = COALESCE($6::uuid, storage_location_id),
            version = version + 1
      WHERE id = $1 RETURNING ${COLS}`,
    [before.id, status, reason, c.condition ?? null, c.officeLocationId ?? null, c.storageLocationId ?? null],
  );
  const after = rows[0]!;
  const actorId = req.auth!.user.id;
  if (statusChanged) {
    await recordHistory(tx, {
      assetId: before.id,
      eventType: 'status_changed',
      actorId,
      fromStatus: before.status,
      toStatus: status,
      summary: `Status changed from ${before.status} to ${status}`,
      details: { reason: c.reason ?? null },
    });
  }
  if (c.condition && c.condition !== before.condition) {
    await recordHistory(tx, {
      assetId: before.id,
      eventType: 'condition_changed',
      actorId,
      summary: `Condition changed from ${before.condition} to ${c.condition}`,
      details: { from: before.condition, to: c.condition },
    });
  }
  const moved =
    (c.officeLocationId && c.officeLocationId !== before.office_location_id) ||
    (c.storageLocationId && c.storageLocationId !== before.storage_location_id);
  if (moved) {
    await recordHistory(tx, {
      assetId: before.id,
      eventType: 'location_moved',
      actorId,
      fromLocationId: before.storage_location_id ?? before.office_location_id,
      toLocationId: after.storage_location_id ?? after.office_location_id,
      summary: 'Location changed',
      details: {
        office: { from: before.office_location_id, to: after.office_location_id },
        storage: { from: before.storage_location_id, to: after.storage_location_id },
      },
    });
  }
  await recordAudit(tx, {
    ...auditFields(req),
    action,
    recordType: 'asset',
    recordId: before.id,
    previousValue: view(before),
    newValue: view(after),
    remarks: c.reason ?? null,
  });
  return after;
}

async function assertLocations(tx: Tx, f: { officeLocationId?: string; storageLocationId?: string }) {
  const errors: Record<string, string> = {};
  for (const [key, label] of [
    ['officeLocationId', 'Office location'],
    ['storageLocationId', 'Storage location'],
  ] as const) {
    const id = f[key];
    if (!id) continue;
    const { rows } = await tx.query('SELECT 1 FROM asset_locations WHERE id = $1', [id]);
    if (!rows.length) errors[key] = `${label} does not exist`;
  }
  if (Object.keys(errors).length) {
    throw AppError.unprocessable('VALIDATION_ERROR', 'Validation failed', { fields: errors });
  }
}

export type BulkInput = z.infer<typeof bulkBody>;
export type StatusInput = z.infer<typeof statusBody>;

/** Applies a bulk update inside the caller's transaction. Shared with the approval workflow. */
export async function executeBulk(tx: Tx, req: Request, b: BulkInput) {
  const ids = [...new Set(b.assetIds)];
  const change: Change = {
    status: b.status,
    reason: b.reason,
    condition: b.condition,
    officeLocationId: b.officeLocationId,
    storageLocationId: b.storageLocationId,
  };
  await assertLocations(tx, b);
  const { rows } = await tx.query<Row>(
    `SELECT ${COLS} FROM assets WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
    [ids],
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  const updated: { id: string; assetTag: string }[] = [];
  const rejected: { id: string; assetTag: string | null; code: string; reason: string }[] = [];
  for (const id of ids) {
    const row = byId.get(id);
    if (!row) {
      rejected.push({ id, assetTag: null, code: 'ASSET_NOT_FOUND', reason: 'Asset not found' });
      continue;
    }
    const bad = b.status ? statusRejection(row, b.status) : null;
    if (bad) {
      rejected.push({ id, assetTag: row.asset_tag, code: bad.code, reason: bad.message });
      continue;
    }
    await apply(tx, req, row, change, 'asset.bulk_update');
    updated.push({ id, assetTag: row.asset_tag });
  }
  return { requested: ids.length, updated, rejected };
}

/** Changes one asset's status inside the caller's transaction. Shared with the approval workflow. */
export async function executeStatusChange(tx: Tx, req: Request, id: string, b: StatusInput): Promise<Row> {
  const { rows } = await tx.query<Row>(`SELECT ${COLS} FROM assets WHERE id = $1 FOR UPDATE`, [id]);
  const before = rows[0];
  if (!before) throw AppError.notFound('ASSET_NOT_FOUND', 'Asset not found');
  if (b.version !== undefined && b.version !== before.version) {
    throw AppError.conflict('STALE_VERSION', 'The asset was changed by someone else. Reload and try again.');
  }
  const bad = statusRejection(before, b.status);
  if (bad) {
    if (bad.code === 'ILLEGAL_STATUS_TRANSITION') {
      throw AppError.conflict(bad.code, bad.message, { from: before.status, to: b.status });
    }
    throw AppError.unprocessable(bad.code, bad.message);
  }
  return apply(tx, req, before, { status: b.status, reason: b.reason }, 'asset.status_change');
}

/** Re-parses a stored approval payload with the same schemas the routes use. */
export const parseBulkPayload = (v: unknown) => bulkBody.safeParse(v);
export const parseStatusPayload = (v: unknown) =>
  z.object({ assetId: uuid('Asset id'), change: statusBody }).safeParse(v);

router.post(
  '/bulk-update',
  gatedPermission('assets.bulk_update'),
  check({ body: bulkBody }),
  async (req, res, next) => {
    try {
      const b = req.body as BulkInput;
      if (res.locals.approvalGated) {
        const request = await withTx(appPool(req), async (tx) => {
          await assertLocations(tx, b);
          return submitApproval(tx, req, 'bulk_update', b);
        });
        res.status(202).json({ pending: true, approvalRequest: request });
        return;
      }
      const result = await withTx(appPool(req), (tx) => executeBulk(tx, req, b));
      res.json(result);
    } catch (err) {
      next(err);
    }
  },
);

router.post(
  '/:id/status',
  gatedPermission('assets.status'),
  check({ params: idParams, body: statusBody }),
  async (req, res, next) => {
    try {
      const id = req.params.id as string;
      const b = req.body as StatusInput;
      if (res.locals.approvalGated) {
        // IT_Manager may only submit retire and lost; other changes need the normal permission.
        if (b.status !== 'retired' && b.status !== 'lost' && !req.auth!.permissions.has('assets.status')) {
          throw new AppError(403, 'FORBIDDEN', 'You do not have permission to do this', { required: 'assets.status' });
        }
        const request = await withTx(appPool(req), async (tx) => {
          const { rows } = await tx.query<Row>(`SELECT ${COLS} FROM assets WHERE id = $1`, [id]);
          const before = rows[0];
          if (!before) throw AppError.notFound('ASSET_NOT_FOUND', 'Asset not found');
          const bad = statusRejection(before, b.status);
          if (bad) {
            throw bad.code === 'ILLEGAL_STATUS_TRANSITION'
              ? AppError.conflict(bad.code, bad.message, { from: before.status, to: b.status })
              : AppError.unprocessable(bad.code, bad.message);
          }
          const action = b.status === 'retired' ? 'retire' : b.status === 'lost' ? 'mark_lost' : 'status_change';
          if (action === 'status_change') return null;
          return submitApproval(tx, req, action, { assetId: id, assetTag: before.asset_tag, change: b });
        });
        if (request) {
          res.status(202).json({ pending: true, approvalRequest: request });
          return;
        }
      }
      const after = await withTx(appPool(req), (tx) => executeStatusChange(tx, req, id, b));
      res.json({
        id: after.id,
        assetTag: after.asset_tag,
        status: after.status,
        statusReason: after.status_reason,
        version: after.version,
      });
    } catch (err) {
      next(err);
    }
  },
);

export default router;
