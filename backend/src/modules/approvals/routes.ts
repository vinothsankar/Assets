import { Router, type Request } from 'express';
import { z } from 'zod';
import { recordAudit } from '../../core/audit.js';
import { AppError } from '../../core/errors.js';
import { paginationShape, parsePagination, toPage } from '../../core/pagination.js';
import { validate } from '../../core/validate.js';
import { withTx, type Tx } from '../../db/tx.js';
import { requirePermission } from '../../middleware/requirePermission.js';
import { appPool } from '../../middleware/session.js';
import { executeBulk, executeStatusChange, parseBulkPayload, parseStatusPayload } from '../assets/statusRoutes.js';
import { isApprovalEnabled, toApprovalDto, type ApprovalRow } from './service.js';

/**
 * Approval requests (requirements 11.9, 12.4). A request is decided once, by a user other than
 * the submitter who holds approvals.decide. Approving runs the held action as the approver.
 */
const router = Router();

const STATUSES = ['pending', 'approved', 'rejected', 'failed'] as const;
const listQuery = z.object({ ...paginationShape, status: z.enum(STATUSES).optional() });
const idParams = z.object({ id: z.string().uuid('Approval id is invalid') });
const decisionBody = z.object({
  note: z
    .string('Note must be text')
    .trim()
    .max(500, 'Note must be at most 500 characters')
    .nullish()
    .transform((v) => (v ? v : null)),
});

const SELECT = `SELECT a.id, a.action, a.payload, a.status, a.requested_by, ru.email AS requested_by_email,
       a.requested_at, a.decided_by, du.email AS decided_by_email, a.decided_at, a.decision_note, a.result
  FROM approval_requests a
  JOIN users ru ON ru.id = a.requested_by
  LEFT JOIN users du ON du.id = a.decided_by`;

router.get('/', requirePermission('approvals.view'), validate({ query: listQuery }), async (req, res, next) => {
  try {
    const q = req.query as unknown as z.infer<typeof listQuery>;
    const p = parsePagination(q);
    const params: unknown[] = [];
    let where = '';
    if (q.status) {
      params.push(q.status);
      where = 'WHERE a.status = $1';
    }
    const pool = appPool(req);
    const total = await pool.query<{ n: string }>(`SELECT count(*) AS n FROM approval_requests a ${where}`, params);
    const { rows } = await pool.query<ApprovalRow>(
      `${SELECT} ${where} ORDER BY a.requested_at DESC, a.id DESC LIMIT ${p.limit} OFFSET ${p.offset}`,
      params,
    );
    res.json(toPage(rows.map(toApprovalDto), p, Number(total.rows[0]!.n)));
  } catch (err) {
    next(err);
  }
});

router.get('/:id', requirePermission('approvals.view'), validate({ params: idParams }), async (req, res, next) => {
  try {
    const { rows } = await appPool(req).query<ApprovalRow>(`${SELECT} WHERE a.id = $1`, [req.params.id]);
    if (!rows[0]) throw AppError.notFound('APPROVAL_NOT_FOUND', 'Approval request not found');
    res.json(toApprovalDto(rows[0]));
  } catch (err) {
    next(err);
  }
});

const auditBase = (req: Request) => ({
  userId: req.auth!.user.id,
  userEmail: req.auth!.user.email,
  ip: req.ip ?? null,
  userAgent: req.get('user-agent')?.slice(0, 500) ?? null,
  requestId: String(req.id),
});

/** Locks the request and enforces: exists, workflow enabled, not the submitter, still pending. */
async function lockForDecision(tx: Tx, req: Request, id: string) {
  const { rows } = await tx.query<ApprovalRow>(
    `SELECT id, action, payload, status, requested_by, requested_at, decided_by, decided_at, decision_note, result
       FROM approval_requests WHERE id = $1 FOR UPDATE`,
    [id],
  );
  const row = rows[0];
  if (!row) throw AppError.notFound('APPROVAL_NOT_FOUND', 'Approval request not found');
  if (row.requested_by === req.auth!.user.id) {
    throw new AppError(403, 'SELF_APPROVAL_FORBIDDEN', 'The submitter cannot decide their own request');
  }
  if (row.status !== 'pending') {
    throw AppError.conflict('APPROVAL_NOT_PENDING', `Request is already ${row.status}`);
  }
  if (!(await isApprovalEnabled(tx))) {
    throw AppError.conflict('APPROVAL_WORKFLOW_DISABLED', 'The approval workflow is not enabled');
  }
  return row;
}

async function runAction(tx: Tx, req: Request, row: ApprovalRow): Promise<unknown> {
  if (row.action === 'bulk_update') {
    const p = parseBulkPayload(row.payload);
    if (!p.success) throw AppError.unprocessable('INVALID_PAYLOAD', 'Stored request is no longer valid');
    return executeBulk(tx, req, p.data);
  }
  const p = parseStatusPayload(row.payload);
  if (!p.success) throw AppError.unprocessable('INVALID_PAYLOAD', 'Stored request is no longer valid');
  const after = await executeStatusChange(tx, req, p.data.assetId, p.data.change);
  return { id: after.id, assetTag: after.asset_tag, status: after.status, version: after.version };
}

async function decide(tx: Tx, req: Request, row: ApprovalRow, status: 'approved' | 'rejected' | 'failed', note: string | null, result: unknown) {
  await tx.query(
    `UPDATE approval_requests SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4, result = $5::jsonb
      WHERE id = $1`,
    [row.id, status, req.auth!.user.id, note, result === undefined ? null : JSON.stringify(result)],
  );
  await recordAudit(tx, {
    ...auditBase(req),
    action: `approval.${status === 'failed' ? 'approve_failed' : status === 'approved' ? 'approve' : 'reject'}`,
    recordType: 'approval_request',
    recordId: row.id,
    previousValue: { status: 'pending' },
    newValue: { status, action: row.action, requestedBy: row.requested_by },
    remarks: note,
  });
}

router.post(
  '/:id/approve',
  requirePermission('approvals.decide'),
  validate({ params: idParams, body: decisionBody }),
  async (req, res, next) => {
    try {
      const id = req.params.id as string;
      const { note } = req.body as z.infer<typeof decisionBody>;
      await withTx(appPool(req), async (tx) => {
        const row = await lockForDecision(tx, req, id);
        await tx.query('SAVEPOINT approval_run');
        try {
          const result = await runAction(tx, req, row);
          await tx.query('RELEASE SAVEPOINT approval_run');
          await decide(tx, req, row, 'approved', note, result);
        } catch (err) {
          if (!(err instanceof AppError)) throw err;
          await tx.query('ROLLBACK TO SAVEPOINT approval_run');
          await decide(tx, req, row, 'failed', note, { error: { code: err.code, message: err.message } });
        }
      });
      const { rows } = await appPool(req).query<ApprovalRow>(`${SELECT} WHERE a.id = $1`, [id]);
      res.json(toApprovalDto(rows[0]!));
    } catch (err) {
      next(err);
    }
  },
);

router.post(
  '/:id/reject',
  requirePermission('approvals.decide'),
  validate({ params: idParams, body: decisionBody }),
  async (req, res, next) => {
    try {
      const id = req.params.id as string;
      const { note } = req.body as z.infer<typeof decisionBody>;
      await withTx(appPool(req), async (tx) => {
        const row = await lockForDecision(tx, req, id);
        await decide(tx, req, row, 'rejected', note, undefined);
      });
      const { rows } = await appPool(req).query<ApprovalRow>(`${SELECT} WHERE a.id = $1`, [id]);
      res.json(toApprovalDto(rows[0]!));
    } catch (err) {
      next(err);
    }
  },
);

export default router;
