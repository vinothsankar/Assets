import type { Request, RequestHandler } from 'express';
import type pg from 'pg';
import { recordAudit } from '../../core/audit.js';
import { AppError } from '../../core/errors.js';
import type { Tx } from '../../db/tx.js';
import { appPool } from '../../middleware/session.js';

/** Approval workflow helpers (requirements 11.9, 12.4). */

export type ApprovalAction = 'retire' | 'mark_lost' | 'bulk_update';

export const SUBMITTER_ROLE = 'it_manager';

export async function isApprovalEnabled(db: Pick<pg.Pool, 'query'>): Promise<boolean> {
  const { rows } = await db.query<{ value: unknown }>(
    `SELECT value FROM application_settings WHERE key = 'approval_workflow_enabled'`,
  );
  return rows[0]?.value === true;
}

/**
 * Like requirePermission, but while the approval workflow is enabled an IT_Manager may submit
 * (the action is then held as a pending request: `res.locals.approvalGated` is set). Everyone
 * else needs the permission and runs the action directly.
 */
export function gatedPermission(key: string): RequestHandler {
  return async (req, res, next) => {
    try {
      if (!req.auth) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
      if (req.auth.user.roleKey === SUBMITTER_ROLE && (await isApprovalEnabled(appPool(req)))) {
        res.locals.approvalGated = true;
        return next();
      }
      if (!req.auth.permissions.has(key)) {
        req.log?.warn({ userId: req.auth.user.id, required: key, path: req.path }, 'permission denied');
        throw new AppError(403, 'FORBIDDEN', 'You do not have permission to do this', { required: key });
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

export interface ApprovalRow {
  id: string;
  action: ApprovalAction;
  payload: unknown;
  status: 'pending' | 'approved' | 'rejected' | 'failed';
  requested_by: string;
  requested_by_email?: string | null;
  requested_at: Date;
  decided_by: string | null;
  decided_by_email?: string | null;
  decided_at: Date | null;
  decision_note: string | null;
  result: unknown;
}

export const toApprovalDto = (r: ApprovalRow) => ({
  id: r.id,
  action: r.action,
  payload: r.payload,
  status: r.status,
  requestedBy: r.requested_by,
  requestedByEmail: r.requested_by_email ?? null,
  requestedAt: r.requested_at,
  decidedBy: r.decided_by,
  decidedByEmail: r.decided_by_email ?? null,
  decidedAt: r.decided_at,
  decisionNote: r.decision_note,
  result: r.result,
});

/** Records a pending approval request and its audit entry in the caller's transaction. */
export async function submitApproval(tx: Tx, req: Request, action: ApprovalAction, payload: unknown) {
  const { rows } = await tx.query<ApprovalRow>(
    `INSERT INTO approval_requests (action, payload, requested_by) VALUES ($1, $2::jsonb, $3)
     RETURNING id, action, payload, status, requested_by, requested_at, decided_by, decided_at, decision_note, result`,
    [action, JSON.stringify(payload), req.auth!.user.id],
  );
  const row = rows[0]!;
  await recordAudit(tx, {
    userId: req.auth!.user.id,
    userEmail: req.auth!.user.email,
    ip: req.ip ?? null,
    userAgent: req.get('user-agent')?.slice(0, 500) ?? null,
    requestId: String(req.id),
    action: 'approval.submit',
    recordType: 'approval_request',
    recordId: row.id,
    newValue: { action, status: 'pending', payload },
  });
  return { ...toApprovalDto(row), requestedByEmail: req.auth!.user.email };
}
