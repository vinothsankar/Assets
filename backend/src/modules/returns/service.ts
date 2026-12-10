import { recordAudit, recordHistory, type AuditEntry } from '../../core/audit.js';
import { AppError } from '../../core/errors.js';
import type { Tx } from '../../db/tx.js';
import { withTx } from '../../db/tx.js';
import { canTransition, type AssetStatus } from '../../domain/assetStateMachine.js';
import type pg from 'pg';

export const RETURN_CONDITIONS = ['new', 'good', 'fair', 'damaged', 'lost'] as const;
export type ReturnCondition = (typeof RETURN_CONDITIONS)[number];
type AssetCondition = 'new' | 'good' | 'fair' | 'damaged';

export interface ReturnInput {
  assignmentId: string;
  conditionAtReturn: ReturnCondition;
  /** YYYY-MM-DD; defaults to the server date. */
  returnedOn?: string | null;
  accessoriesReturned?: string | null;
  missingAccessories?: string | null;
  damageDetails?: string | null;
  /** Status chosen by the administrator for a damaged return; defaults to under_repair. */
  damagedOutcome?: AssetStatus | null;
  /** Required (1-500 characters) when the result is lost or retired. */
  reason?: string | null;
  remarks?: string | null;
}

export interface ReturnActor {
  userId: string;
  userEmail?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
}

export interface ReturnResult {
  id: string;
  assignmentId: string;
  assetId: string;
  employeeId: string;
  conditionAtReturn: ReturnCondition;
  resultingStatus: AssetStatus;
  returnedOn: string;
  returnedAt: Date;
  maintenanceId: string | null;
}

/**
 * new/good/fair -> available; damaged -> under_repair (default) or the admin's choice;
 * lost -> lost. A damaged choice must be reachable from `assigned` (422 otherwise).
 */
export function resolveReturnStatus(
  condition: ReturnCondition,
  damagedOutcome?: AssetStatus | null,
): AssetStatus {
  if (condition === 'lost') return 'lost';
  if (condition !== 'damaged') return 'available';
  const target = damagedOutcome ?? 'under_repair';
  if (!canTransition('assigned', target)) {
    throw AppError.unprocessable('ILLEGAL_STATUS_TRANSITION', `Cannot change status from assigned to ${target}`, {
      from: 'assigned',
      to: target,
    });
  }
  return target;
}

interface AssignmentRow {
  id: string;
  asset_id: string;
  employee_id: string;
  assigned_at: Date;
  assignment_date: string;
  returned_at: Date | null;
}

export async function returnAsset(
  pool: pg.Pool,
  actor: ReturnActor,
  input: ReturnInput,
): Promise<ReturnResult> {
  return withTx(pool, async (tx) => {
    const asg = await lockAssignment(tx, input.assignmentId);
    if (asg.returned_at) {
      throw AppError.conflict('ALREADY_RETURNED', 'This assignment has already been returned');
    }
    const { rows: assetRows } = await tx.query<{
      id: string;
      asset_tag: string;
      status: AssetStatus;
      condition: AssetCondition;
    }>(`SELECT id, asset_tag, status, condition FROM assets WHERE id = $1 FOR UPDATE`, [asg.asset_id]);
    const asset = assetRows[0]!;

    const damageDetails = input.damageDetails?.trim() || null;
    const reason = input.reason?.trim() || null;
    if (input.conditionAtReturn === 'damaged' && !damageDetails) {
      throw AppError.unprocessable('DAMAGE_DETAILS_REQUIRED', 'Damage details are required for a damaged return', {
        fields: { damageDetails: 'Damage details are required' },
      });
    }
    const target = resolveReturnStatus(input.conditionAtReturn, input.damagedOutcome);
    if ((target === 'lost' || target === 'retired') && !reason) {
      throw AppError.unprocessable('REASON_REQUIRED', `A reason is required when the asset is ${target}`, {
        fields: { reason: 'Reason is required' },
      });
    }
    if (!canTransition(asset.status, target)) {
      throw AppError.conflict('ILLEGAL_STATUS_TRANSITION', `Cannot change status from ${asset.status} to ${target}`, {
        from: asset.status,
        to: target,
      });
    }

    const { rows: dateRows } = await tx.query<{ today: string }>(
      `SELECT to_char(current_date, 'YYYY-MM-DD') AS today`,
    );
    const today = dateRows[0]!.today;
    const returnedOn = input.returnedOn ?? today;
    if (returnedOn > today) {
      throw AppError.unprocessable('VALIDATION_ERROR', 'Validation failed', {
        fields: { returnedOn: 'Return date cannot be in the future' },
      });
    }
    if (returnedOn < asg.assignment_date) {
      throw AppError.unprocessable('VALIDATION_ERROR', 'Validation failed', {
        fields: { returnedOn: 'Return date cannot be earlier than the assignment date' },
      });
    }

    await tx.query(`UPDATE asset_assignments SET returned_at = greatest(now(), assigned_at) WHERE id = $1`, [asg.id]);
    const { rows: retRows } = await tx.query<{ id: string; returned_at: Date }>(
      `INSERT INTO asset_returns
         (assignment_id, asset_id, employee_id, returned_on, received_by, condition_at_return, resulting_status,
          accessories_returned, missing_accessories, damage_details, remarks)
       VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8, $9, $10, $11) RETURNING id, returned_at`,
      [
        asg.id, asset.id, asg.employee_id, returnedOn, actor.userId, input.conditionAtReturn, target,
        input.accessoriesReturned ?? null, input.missingAccessories ?? null,
        input.conditionAtReturn === 'damaged' ? damageDetails : null, input.remarks ?? null,
      ],
    );
    const ret = retRows[0]!;

    const newCondition: AssetCondition =
      input.conditionAtReturn === 'lost' ? asset.condition : input.conditionAtReturn;
    await tx.query(
      `UPDATE assets SET status = $2, assigned_employee_id = NULL, condition = $3, status_reason = $4,
              version = version + 1
        WHERE id = $1`,
      [asset.id, target, newCondition, target === 'lost' || target === 'retired' ? reason : null],
    );

    let maintenanceId: string | null = null;
    if (target === 'under_repair') {
      const m = await tx.query<{ id: string }>(
        `INSERT INTO asset_maintenance (asset_id, source, return_id, issue, opened_by)
         VALUES ($1, 'return', $2, $3, $4) RETURNING id`,
        [asset.id, ret.id, damageDetails, actor.userId],
      );
      maintenanceId = m.rows[0]!.id;
    }

    await recordHistory(tx, {
      assetId: asset.id,
      eventType: 'returned',
      actorId: actor.userId,
      employeeId: asg.employee_id,
      fromStatus: 'assigned',
      toStatus: target,
      refType: 'return',
      refId: ret.id,
      summary: input.conditionAtReturn === 'lost' ? 'Returned as lost' : 'Returned',
      details: { conditionAtReturn: input.conditionAtReturn, maintenanceId },
    });
    await recordAudit(tx, auditEntry(actor, asset.id, {
      previousValue: { status: asset.status, condition: asset.condition, employeeId: asg.employee_id },
      newValue: { status: target, condition: newCondition, employeeId: null, returnId: ret.id },
      remarks: reason ?? input.remarks ?? null,
    }));

    return {
      id: ret.id,
      assignmentId: asg.id,
      assetId: asset.id,
      employeeId: asg.employee_id,
      conditionAtReturn: input.conditionAtReturn,
      resultingStatus: target,
      returnedOn,
      returnedAt: ret.returned_at,
      maintenanceId,
    };
  });
}

const auditEntry = (actor: ReturnActor, assetId: string, extra: Partial<AuditEntry>): AuditEntry => ({
  userId: actor.userId,
  userEmail: actor.userEmail ?? null,
  ip: actor.ip ?? null,
  userAgent: actor.userAgent ?? null,
  requestId: actor.requestId ?? null,
  action: 'return.create',
  recordType: 'asset',
  recordId: assetId,
  ...extra,
});

async function lockAssignment(tx: Tx, id: string): Promise<AssignmentRow> {
  const { rows } = await tx.query<AssignmentRow>(
    `SELECT id, asset_id, employee_id, assigned_at, to_char(assignment_date, 'YYYY-MM-DD') AS assignment_date,
            returned_at
       FROM asset_assignments WHERE id = $1 FOR UPDATE`,
    [id],
  );
  if (!rows[0]) throw AppError.notFound('ASSIGNMENT_NOT_FOUND', 'Assignment not found');
  return rows[0];
}
