import { randomUUID } from 'node:crypto';
import type pg from 'pg';

export interface AssignedAssetInput {
  categoryId: string;
  employeeId: string;
  assignedBy: string;
  assetTag?: string;
  name?: string;
  condition?: 'new' | 'good' | 'fair' | 'damaged';
  assignedAt?: string;
}

/**
 * Creates an asset together with its open assignment in one transaction, so the deferred
 * `asset_assignment_consistency` trigger passes at commit. Uses the owner pool.
 */
export async function createAssignedAsset(
  pool: pg.Pool,
  input: AssignedAssetInput,
): Promise<{ assetId: string; assignmentId: string }> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const asset = await client.query<{ id: string }>(
      `INSERT INTO assets (asset_tag, category_id, name, condition)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [input.assetTag ?? `T-${randomUUID()}`, input.categoryId, input.name ?? 'Asset', input.condition ?? 'good'],
    );
    const assetId = asset.rows[0]!.id;
    const asg = await client.query<{ id: string }>(
      `INSERT INTO asset_assignments
         (batch_id, asset_id, employee_id, assignment_date, assigned_at, assigned_by, condition_at_assignment)
       VALUES ($1, $2, $3, ($5::timestamptz)::date, $5::timestamptz, $4, $6) RETURNING id`,
      [randomUUID(), assetId, input.employeeId, input.assignedBy, input.assignedAt ?? new Date().toISOString(), input.condition ?? 'good'],
    );
    await client.query(`UPDATE assets SET status = 'assigned', assigned_employee_id = $2 WHERE id = $1`, [
      assetId,
      input.employeeId,
    ]);
    await client.query('COMMIT');
    return { assetId, assignmentId: asg.rows[0]!.id };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/** Closes an open assignment, frees the asset and records the return, in one transaction. */
export async function returnAsset(
  pool: pg.Pool,
  input: { assignmentId: string; receivedBy: string; condition?: 'new' | 'good' | 'fair'; },
): Promise<{ returnId: string }> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const asg = await client.query<{ asset_id: string; employee_id: string }>(
      `UPDATE asset_assignments SET returned_at = greatest(now(), assigned_at)
        WHERE id = $1 AND returned_at IS NULL RETURNING asset_id, employee_id`,
      [input.assignmentId],
    );
    const row = asg.rows[0];
    if (!row) throw new Error('returnAsset: assignment is not open');
    await client.query(`UPDATE assets SET status = 'available', assigned_employee_id = NULL WHERE id = $1`, [
      row.asset_id,
    ]);
    const ret = await client.query<{ id: string }>(
      `INSERT INTO asset_returns
         (assignment_id, asset_id, employee_id, returned_on, received_by, condition_at_return, resulting_status)
       VALUES ($1, $2, $3, current_date, $4, $5, 'available') RETURNING id`,
      [input.assignmentId, row.asset_id, row.employee_id, input.receivedBy, input.condition ?? 'good'],
    );
    await client.query('COMMIT');
    return { returnId: ret.rows[0]!.id };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
