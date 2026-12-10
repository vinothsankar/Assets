import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { recordAudit, recordHistory } from '../../core/audit.js';
import { AppError } from '../../core/errors.js';
import { withTx } from '../../db/tx.js';

export const REASSIGN_RETURN_CONDITIONS = ['new', 'good', 'fair', 'damaged'] as const;
export type ReassignCondition = (typeof REASSIGN_RETURN_CONDITIONS)[number];

export interface ReassignInput {
  assetId: string;
  newEmployeeId: string;
  /** Optional guard: the assignment the caller saw as current. A stale value gives 409 ASSET_NOT_ASSIGNED. */
  assignmentId?: string | null;
  conditionAtReturn: ReassignCondition;
  damageDetails?: string | null;
  accessoriesReturned?: string | null;
  missingAccessories?: string | null;
  /** Defaults to conditionAtReturn. */
  conditionAtAssignment?: ReassignCondition | null;
  accessoriesIncluded?: string | null;
  /** YYYY-MM-DD; defaults to the server date. */
  assignmentDate?: string | null;
  remarks?: string | null;
}

export interface ReassignActor {
  userId: string;
  userEmail?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
}

export interface ReassignResult {
  reassignmentGroupId: string;
  assetId: string;
  returnId: string;
  closedAssignmentId: string;
  assignmentId: string;
  fromEmployeeId: string;
  toEmployeeId: string;
}

export async function reassign(pool: pg.Pool, actor: ReassignActor, input: ReassignInput): Promise<ReassignResult> {
  return withTx(pool, async (tx) => {
    const { rows: assets } = await tx.query<{ id: string; asset_tag: string; status: string }>(
      `SELECT id, asset_tag, status FROM assets WHERE id = $1 FOR UPDATE`,
      [input.assetId],
    );
    const asset = assets[0];
    if (!asset) throw AppError.notFound('ASSET_NOT_FOUND', 'Asset not found');

    const { rows: oldRows } = await tx.query<{ id: string; employee_id: string }>(
      `SELECT id, employee_id FROM asset_assignments WHERE asset_id = $1 AND returned_at IS NULL FOR UPDATE`,
      [asset.id],
    );
    const old = oldRows[0];
    if (asset.status !== 'assigned' || !old || (input.assignmentId && input.assignmentId !== old.id)) {
      throw AppError.conflict('ASSET_NOT_ASSIGNED', 'Asset is not currently assigned');
    }

    const { rows: emps } = await tx.query<{ id: string; full_name: string; status: string }>(
      `SELECT id, full_name, status FROM employees WHERE id = $1`,
      [input.newEmployeeId],
    );
    const next = emps[0];
    if (!next) throw AppError.notFound('EMPLOYEE_NOT_FOUND', 'Employee not found');
    if (next.status !== 'active') {
      throw AppError.unprocessable('EMPLOYEE_NOT_ACTIVE', 'Assets can only be assigned to active employees');
    }
    if (next.id === old.employee_id) {
      throw AppError.unprocessable('SAME_EMPLOYEE', 'The asset is already assigned to this employee');
    }

    const damageDetails = input.damageDetails?.trim() || null;
    if (input.conditionAtReturn === 'damaged' && !damageDetails) {
      throw AppError.unprocessable('DAMAGE_DETAILS_REQUIRED', 'Damage details are required for a damaged return', {
        fields: { damageDetails: 'Damage details are required' },
      });
    }
    const { rows: dateRows } = await tx.query<{ today: string; t: Date }>(
      `SELECT to_char(current_date, 'YYYY-MM-DD') AS today, clock_timestamp() AS t`,
    );
    const today = dateRows[0]!.today;
    const date = input.assignmentDate ?? today;
    if (date > today) {
      throw AppError.unprocessable('VALIDATION_ERROR', 'Validation failed', {
        fields: { assignmentDate: 'Assignment date cannot be in the future' },
      });
    }
    // The return event is stamped 1 ms before the assignment event so newest-first shows assignment on top.
    const returnEventAt = dateRows[0]!.t;
    const assignEventAt = new Date(returnEventAt.getTime() + 1);

    const group = randomUUID();
    const conditionAtAssignment = input.conditionAtAssignment ?? input.conditionAtReturn;

    await tx.query(`UPDATE asset_assignments SET returned_at = greatest(now(), assigned_at) WHERE id = $1`, [old.id]);
    const { rows: retRows } = await tx.query<{ id: string }>(
      `INSERT INTO asset_returns
         (assignment_id, asset_id, employee_id, returned_on, received_by, condition_at_return, resulting_status,
          accessories_returned, missing_accessories, damage_details, remarks, reassignment_group_id)
       VALUES ($1, $2, $3, current_date, $4, $5, 'assigned', $6, $7, $8, $9, $10) RETURNING id`,
      [
        old.id, asset.id, old.employee_id, actor.userId, input.conditionAtReturn,
        input.accessoriesReturned ?? null, input.missingAccessories ?? null,
        input.conditionAtReturn === 'damaged' ? damageDetails : null, input.remarks ?? null, group,
      ],
    );
    const { rows: asgRows } = await tx.query<{ id: string }>(
      `INSERT INTO asset_assignments
         (batch_id, asset_id, employee_id, assignment_date, assigned_by, condition_at_assignment,
          accessories_included, remarks, reassigned_from_assignment_id, reassignment_group_id)
       VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [
        randomUUID(), asset.id, next.id, date, actor.userId, conditionAtAssignment,
        input.accessoriesIncluded ?? null, input.remarks ?? null, old.id, group,
      ],
    );
    const returnId = retRows[0]!.id;
    const assignmentId = asgRows[0]!.id;

    await tx.query(
      `UPDATE assets SET assigned_employee_id = $2, condition = $3, version = version + 1 WHERE id = $1`,
      [asset.id, next.id, conditionAtAssignment],
    );

    await recordHistory(tx, {
      assetId: asset.id,
      eventType: 'returned',
      occurredAt: returnEventAt,
      actorId: actor.userId,
      employeeId: old.employee_id,
      fromStatus: 'assigned',
      toStatus: 'assigned',
      refType: 'return',
      refId: returnId,
      summary: 'Returned for reassignment',
      details: { reassignmentGroupId: group, conditionAtReturn: input.conditionAtReturn },
    });
    await recordHistory(tx, {
      assetId: asset.id,
      eventType: 'reassigned',
      occurredAt: assignEventAt,
      actorId: actor.userId,
      employeeId: next.id,
      fromStatus: 'assigned',
      toStatus: 'assigned',
      refType: 'assignment',
      refId: assignmentId,
      summary: `Reassigned to ${next.full_name}`,
      details: { reassignmentGroupId: group, fromEmployeeId: old.employee_id, assignmentDate: date },
    });
    await recordAudit(tx, {
      userId: actor.userId,
      userEmail: actor.userEmail ?? null,
      ip: actor.ip ?? null,
      userAgent: actor.userAgent ?? null,
      requestId: actor.requestId ?? null,
      action: 'assignment.reassign',
      recordType: 'asset',
      recordId: asset.id,
      previousValue: { employeeId: old.employee_id, assignmentId: old.id },
      newValue: { employeeId: next.id, assignmentId, returnId, reassignmentGroupId: group },
      remarks: input.remarks ?? null,
    });

    return {
      reassignmentGroupId: group,
      assetId: asset.id,
      returnId,
      closedAssignmentId: old.id,
      assignmentId,
      fromEmployeeId: old.employee_id,
      toEmployeeId: next.id,
    };
  });
}
