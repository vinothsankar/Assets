import { recordAudit, recordHistory } from '../../core/audit.js';
import { AppError } from '../../core/errors.js';
import type { Tx } from '../../db/tx.js';
import { canTransition, type AssetStatus } from '../../domain/assetStateMachine.js';

export interface ExitActor {
  userId: string;
  userEmail?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
}

export type ExitAction = 'returned' | 'return_pending' | 'lost';

export interface ExitResolution {
  assignmentId: string;
  action: ExitAction;
  reason?: string | null;
}

export interface OpenExitAssignment {
  id: string;
  asset_id: string;
  asset_tag: string;
  exit_flag: string | null;
}

const reasonRequired = () =>
  AppError.unprocessable('REASON_REQUIRED', 'A reason is required when the asset is lost', {
    fields: { reason: 'Reason is required (1-500 characters)' },
  });

/** Normalises and validates a lost reason (1-500 characters after trimming). */
export function lostReason(reason: string | null | undefined): string {
  const r = reason?.trim() ?? '';
  if (!r || r.length > 500) throw reasonRequired();
  return r;
}

/** Marks an open assignment return_pending. The assignment stays open and the asset stays Assigned. */
export async function flagReturnPending(tx: Tx, actor: ExitActor, assignmentId: string): Promise<void> {
  await tx.query(
    `UPDATE asset_assignments SET exit_flag = 'return_pending', exit_flag_at = now(), exit_flag_by = $2
      WHERE id = $1 AND exit_flag IS DISTINCT FROM 'return_pending'`,
    [assignmentId, actor.userId],
  );
}

/**
 * Closes an open assignment as lost: sets returned_at and the exit flag, writes an asset_returns
 * row (condition lost) and moves the asset to Lost with the reason; history and audit included.
 */
export async function markAssignmentLost(
  tx: Tx,
  actor: ExitActor,
  assignmentId: string,
  rawReason: string | null | undefined,
): Promise<void> {
  const reason = lostReason(rawReason);
  const { rows } = await tx.query<{
    id: string;
    asset_id: string;
    employee_id: string;
    assignment_date: string;
    returned_at: Date | null;
    status: AssetStatus;
    condition: string;
  }>(
    `SELECT a.id, a.asset_id, a.employee_id, to_char(a.assignment_date, 'YYYY-MM-DD') AS assignment_date,
            a.returned_at, s.status, s.condition
       FROM asset_assignments a JOIN assets s ON s.id = a.asset_id
      WHERE a.id = $1 FOR UPDATE OF a, s`,
    [assignmentId],
  );
  const a = rows[0];
  if (!a) throw AppError.notFound('ASSIGNMENT_NOT_FOUND', 'Assignment not found');
  if (a.returned_at) throw AppError.conflict('ALREADY_RETURNED', 'This assignment has already been returned');
  if (!canTransition(a.status, 'lost')) {
    throw AppError.conflict('ILLEGAL_STATUS_TRANSITION', `Cannot change status from ${a.status} to lost`, {
      from: a.status,
      to: 'lost',
    });
  }
  await tx.query(
    `UPDATE asset_assignments SET returned_at = greatest(now(), assigned_at), exit_flag = 'lost',
            exit_flag_at = now(), exit_flag_by = $2
      WHERE id = $1`,
    [a.id, actor.userId],
  );
  const ret = await tx.query<{ id: string }>(
    `INSERT INTO asset_returns
       (assignment_id, asset_id, employee_id, returned_on, received_by, condition_at_return, resulting_status, remarks)
     VALUES ($1, $2, $3, greatest(current_date, $4::date), $5, 'lost', 'lost', $6) RETURNING id`,
    [a.id, a.asset_id, a.employee_id, a.assignment_date, actor.userId, reason],
  );
  await tx.query(
    `UPDATE assets SET status = 'lost', assigned_employee_id = NULL, status_reason = $2, version = version + 1
      WHERE id = $1`,
    [a.asset_id, reason],
  );
  await recordHistory(tx, {
    assetId: a.asset_id,
    eventType: 'returned',
    actorId: actor.userId,
    employeeId: a.employee_id,
    fromStatus: a.status,
    toStatus: 'lost',
    refType: 'return',
    refId: ret.rows[0]!.id,
    summary: 'Marked lost at employee exit',
    details: { reason, assignmentId: a.id },
  });
  await recordAudit(tx, {
    userId: actor.userId,
    userEmail: actor.userEmail ?? null,
    ip: actor.ip ?? null,
    userAgent: actor.userAgent ?? null,
    requestId: actor.requestId ?? null,
    action: 'assignment.exit_lost',
    recordType: 'asset',
    recordId: a.asset_id,
    previousValue: { status: a.status, employeeId: a.employee_id },
    newValue: { status: 'lost', employeeId: null, returnId: ret.rows[0]!.id },
    remarks: reason,
  });
}

/**
 * Applies exit resolutions for an employee inside the caller's transaction. Every open
 * assignment must already carry return_pending or be resolved here; otherwise 422 ASSETS_UNRESOLVED.
 */
export async function resolveExitAssignments(
  tx: Tx,
  actor: ExitActor,
  employeeId: string,
  resolutions: ExitResolution[],
): Promise<void> {
  const { rows: open } = await tx.query<OpenExitAssignment>(
    `SELECT a.id, a.asset_id, s.asset_tag, a.exit_flag FROM asset_assignments a
       JOIN assets s ON s.id = a.asset_id
      WHERE a.employee_id = $1 AND a.returned_at IS NULL ORDER BY s.asset_tag FOR UPDATE OF a`,
    [employeeId],
  );
  const seen = new Set<string>();
  for (const r of resolutions) {
    if (seen.has(r.assignmentId)) {
      throw AppError.unprocessable('VALIDATION_ERROR', 'Validation failed', {
        fields: { resolutions: 'An assignment is listed more than once' },
      });
    }
    seen.add(r.assignmentId);
  }
  const openIds = new Set(open.map((o) => o.id));
  const actionable = resolutions.filter((r) => r.action !== 'returned');
  if (actionable.some((r) => !openIds.has(r.assignmentId))) {
    throw AppError.unprocessable('VALIDATION_ERROR', 'Validation failed', {
      fields: { resolutions: 'Resolution refers to an assignment that is not open for this employee' },
    });
  }
  const resolved = new Set(actionable.map((r) => r.assignmentId));
  const unresolved = open.filter((o) => o.exit_flag !== 'return_pending' && !resolved.has(o.id));
  if (unresolved.length) {
    throw AppError.unprocessable('ASSETS_UNRESOLVED', 'Some assigned assets are unresolved', {
      assetTags: unresolved.map((o) => o.asset_tag),
    });
  }
  for (const r of actionable) {
    if (r.action === 'lost') await markAssignmentLost(tx, actor, r.assignmentId, r.reason);
    else await flagReturnPending(tx, actor, r.assignmentId);
  }
}
