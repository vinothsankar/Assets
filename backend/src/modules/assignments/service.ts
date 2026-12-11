import { createHash, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { recordAudit, recordHistory } from '../../core/audit.js';
import { AppError } from '../../core/errors.js';
import { withTx, type Tx } from '../../db/tx.js';
import { assertTransition, type AssetStatus } from '../../domain/assetStateMachine.js';
import { ackStore } from './acknowledgementStore.js';

export const MAX_ASSETS_PER_ASSIGNMENT = 50;
export const MAX_SIGNATURE_BYTES = 500 * 1024;
const MAX_SIGNATURE_BASE64 = Math.ceil(MAX_SIGNATURE_BYTES / 3) * 4;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const DEFAULT_TIMEZONE = 'Asia/Kolkata';

export type Condition = 'new' | 'good' | 'fair' | 'damaged';

export interface Actor {
  userId: string;
  userEmail: string;
  /** Full name of the signed-in user (from the session). Recorded as the typed acknowledgement. */
  userName?: string;
  ip?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
}

export interface AssignInput {
  employeeId: string;
  assetTags?: string[];
  assetIds?: string[];
  assignmentDate?: string;
  conditionAtAssignment?: Condition;
  accessoriesIncluded?: string | null;
  remarks?: string | null;
  /** For 	yped, any 
ame sent by the client is ignored: the signed-in user's name is recorded. */
  acknowledgement?: { type: 'typed'; name?: string } | { type: 'drawn'; imageBase64: string };
}

export interface AssignResult {
  batchId: string;
  count: number;
  assignmentDate: string;
  assignments: { id: string; assetId: string; assetTag: string }[];
}

/** Decodes a drawn-signature payload (optionally a data URL). Returns null if it is not a PNG within the limit. */
export function decodeSignaturePng(input: string): Buffer | null {
  const b64 = input.replace(/^data:image\/png;base64,/i, '').trim();
  if (b64.length === 0 || b64.length > MAX_SIGNATURE_BASE64 + 4) return null;
  if (b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return null;
  const buf = Buffer.from(b64, 'base64');
  if (buf.length <= PNG_MAGIC.length || buf.length > MAX_SIGNATURE_BYTES) return null;
  return buf.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC) ? buf : null;
}

async function todayInAppTimezone(tx: Pick<Tx, 'query'>): Promise<string> {
  const { rows } = await tx.query<{ today: string }>(
    `SELECT to_char((now() AT TIME ZONE COALESCE(
              (SELECT n.name FROM application_settings s
                 JOIN pg_timezone_names n ON n.name = s.value #>> '{}'
                WHERE s.key = 'app_timezone'), $1))::date, 'YYYY-MM-DD') AS today`,
    [DEFAULT_TIMEZONE],
  );
  return rows[0]!.today;
}

interface AssetRow {
  id: string;
  asset_tag: string;
  status: AssetStatus;
}

const unprocessable = (fields: Record<string, string>) =>
  AppError.unprocessable('VALIDATION_ERROR', 'Validation failed', { fields });

function isUniqueViolation(e: unknown, constraint: string): boolean {
  const err = e as { code?: string; constraint?: string } | null;
  return !!err && err.code === '23505' && err.constraint === constraint;
}

export async function assign(pool: pg.Pool, actor: Actor, input: AssignInput): Promise<AssignResult> {
  const byTag = input.assetTags !== undefined;
  const refs = [...(byTag ? input.assetTags! : input.assetIds!)];
  let storedKey: string | null = null;
  try {
    return await withTx(pool, async (tx) => {
      // A retried transaction must not reuse a file key from the failed attempt.
      if (storedKey) {
        await ackStore.current.remove(storedKey);
        storedKey = null;
      }
      const today = await todayInAppTimezone(tx);
      const date = input.assignmentDate ?? today;
      if (date > today) throw unprocessable({ assignmentDate: 'Assignment date cannot be in the future' });

      const { rows: emps } = await tx.query<{ id: string; full_name: string; status: string }>(
        'SELECT id, full_name, status FROM employees WHERE id = $1',
        [input.employeeId],
      );
      const emp = emps[0];
      if (!emp) throw AppError.notFound('EMPLOYEE_NOT_FOUND', 'Employee not found');
      if (emp.status !== 'active') {
        throw AppError.unprocessable('EMPLOYEE_NOT_ACTIVE', 'Assets can only be assigned to active employees');
      }

      // Lock in id order so overlapping requests cannot deadlock.
      const { rows: assets } = await tx.query<AssetRow>(
        `SELECT id, asset_tag, status FROM assets
          WHERE ${byTag ? 'asset_tag = ANY($1::text[])' : 'id = ANY($1::uuid[])'}
          ORDER BY id FOR UPDATE`,
        [refs],
      );
      if (assets.length !== refs.length) {
        const found = new Set(assets.map((a) => (byTag ? a.asset_tag : a.id)));
        const missing = refs.filter((r) => !found.has(r));
        throw AppError.notFound('ASSET_NOT_FOUND', 'Asset not found', byTag ? { assetTags: missing } : { assetIds: missing });
      }
      const bad = assets.filter((a) => a.status !== 'available');
      if (bad.length) {
        throw AppError.conflict('ASSET_NOT_AVAILABLE', 'Some assets are not available', {
          assetTags: bad.map((a) => a.asset_tag).sort(),
        });
      }

      let fileId: string | null = null;
      let ackName: string | null = null;
      const ack = input.acknowledgement;
      // Never trust the client for who acknowledged: use the authenticated user from the session.
      if (ack?.type === 'typed') ackName = actor.userName?.trim() || actor.userEmail;
      if (ack?.type === 'drawn') {
        const png = decodeSignaturePng(ack.imageBase64);
        if (!png) throw unprocessable({ 'acknowledgement.imageBase64': 'Signature must be a PNG of up to 500 KB' });
        const saved = await ackStore.current.save(png);
        storedKey = saved.key;
        const { rows } = await tx.query<{ id: string }>(
          `INSERT INTO stored_files (storage_key, driver, original_name, mime_type, size_bytes, sha256, uploaded_by)
           VALUES ($1, $2, 'signature.png', 'image/png', $3, $4, $5) RETURNING id`,
          [saved.key, ackStore.current.driver, png.length, createHash('sha256').update(png).digest('hex'), actor.userId],
        );
        fileId = rows[0]!.id;
      }

      const batchId = randomUUID();
      const created: AssignResult['assignments'] = [];
      for (const a of assets) {
        let asgId: string;
        try {
          const { rows } = await tx.query<{ id: string }>(
            `INSERT INTO asset_assignments
               (batch_id, asset_id, employee_id, assignment_date, assigned_by, condition_at_assignment,
                accessories_included, remarks, acknowledgement_type, acknowledgement_name, acknowledgement_file_id)
             VALUES ($1, $2, $3, $4::date, $5, COALESCE($6, (SELECT condition FROM assets WHERE id = $2)),
                     $7, $8, $9, $10, $11) RETURNING id`,
            [
              batchId, a.id, emp.id, date, actor.userId, input.conditionAtAssignment ?? null,
              input.accessoriesIncluded ?? null, input.remarks ?? null, ack?.type ?? null, ackName, fileId,
            ],
          );
          asgId = rows[0]!.id;
        } catch (e) {
          if (isUniqueViolation(e, 'asg_one_active_per_asset')) {
            throw AppError.conflict('ASSET_NOT_AVAILABLE', 'Some assets are not available', {
              assetTags: [a.asset_tag],
            });
          }
          throw e;
        }
        assertTransition(a.status, 'assigned');
        await tx.query(
          `UPDATE assets SET status = 'assigned', assigned_employee_id = $2, version = version + 1 WHERE id = $1`,
          [a.id, emp.id],
        );
        await recordHistory(tx, {
          assetId: a.id,
          eventType: 'assigned',
          actorId: actor.userId,
          employeeId: emp.id,
          fromStatus: 'available',
          toStatus: 'assigned',
          refType: 'assignment',
          refId: asgId,
          summary: `Assigned to ${emp.full_name}`,
          details: { batchId, assignmentDate: date },
        });
        await recordAudit(tx, {
          ...actor,
          action: 'assignment.create',
          recordType: 'asset',
          recordId: a.id,
          previousValue: { status: 'available' },
          newValue: { status: 'assigned', employeeId: emp.id, assignmentId: asgId, batchId, assignmentDate: date },
        });
        created.push({ id: asgId, assetId: a.id, assetTag: a.asset_tag });
      }
      return { batchId, count: created.length, assignmentDate: date, assignments: created };
    });
  } catch (err) {
    if (storedKey) await ackStore.current.remove(storedKey);
    throw err;
  }
}

// ---------- listing ----------

export interface ListFilters {
  employeeId?: string;
  assetId?: string;
  assetTag?: string;
  status?: 'open' | 'closed';
  from?: string;
  to?: string;
  limit: number;
  offset: number;
  sort: string;
}

interface ListRow {
  id: string;
  batch_id: string;
  asset_id: string;
  asset_tag: string;
  asset_name: string;
  employee_id: string;
  employee_code: string;
  employee_name: string;
  assignment_date: string;
  assigned_at: Date;
  assigned_by: string;
  condition_at_assignment: string;
  accessories_included: string | null;
  remarks: string | null;
  acknowledgement_type: string | null;
  acknowledgement_name: string | null;
  returned_at: Date | null;
  exit_flag: string | null;
}

export const ASSIGNMENT_SORTS = {
  assignedAt: 'a.assigned_at',
  assignmentDate: 'a.assignment_date',
  assetTag: 'lower(s.asset_tag)',
  employee: 'lower(e.full_name)',
};

export async function listAssignments(pool: pg.Pool, f: ListFilters) {
  if (f.employeeId) {
    const r = await pool.query('SELECT 1 FROM employees WHERE id = $1', [f.employeeId]);
    if (!r.rowCount) throw AppError.notFound('EMPLOYEE_NOT_FOUND', 'Employee not found');
  }
  if (f.assetId || f.assetTag) {
    const r = await pool.query(
      f.assetId ? 'SELECT 1 FROM assets WHERE id = $1' : 'SELECT 1 FROM assets WHERE asset_tag = $1',
      [f.assetId ?? f.assetTag],
    );
    if (!r.rowCount) throw AppError.notFound('ASSET_NOT_FOUND', 'Asset not found');
  }
  const where: string[] = [];
  const params: unknown[] = [];
  const add = (sql: string, v: unknown) => {
    params.push(v);
    where.push(sql.replace('?', `$${params.length}`));
  };
  if (f.employeeId) add('a.employee_id = ?', f.employeeId);
  if (f.assetId) add('a.asset_id = ?', f.assetId);
  if (f.assetTag) add('s.asset_tag = ?', f.assetTag);
  if (f.status === 'open') where.push('a.returned_at IS NULL');
  if (f.status === 'closed') where.push('a.returned_at IS NOT NULL');
  if (f.from) add('a.assignment_date >= ?::date', f.from);
  if (f.to) add('a.assignment_date <= ?::date', f.to);
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const from = `FROM asset_assignments a
    JOIN assets s ON s.id = a.asset_id
    JOIN employees e ON e.id = a.employee_id`;
  const total = await pool.query<{ n: string }>(`SELECT count(*) AS n ${from} ${clause}`, params);
  const { rows } = await pool.query<ListRow>(
    `SELECT a.id, a.batch_id, a.asset_id, s.asset_tag, s.name AS asset_name,
            a.employee_id, e.employee_code, e.full_name AS employee_name,
            to_char(a.assignment_date, 'YYYY-MM-DD') AS assignment_date, a.assigned_at, a.assigned_by,
            a.condition_at_assignment, a.accessories_included, a.remarks,
            a.acknowledgement_type, a.acknowledgement_name, a.returned_at, a.exit_flag
       ${from} ${clause} ORDER BY ${f.sort} LIMIT ${f.limit} OFFSET ${f.offset}`,
    params,
  );
  return {
    total: Number(total.rows[0]!.n),
    data: rows.map((r) => ({
      id: r.id,
      batchId: r.batch_id,
      assetId: r.asset_id,
      assetTag: r.asset_tag,
      assetName: r.asset_name,
      employeeId: r.employee_id,
      employeeCode: r.employee_code,
      employeeName: r.employee_name,
      assignmentDate: r.assignment_date,
      assignedAt: r.assigned_at,
      assignedBy: r.assigned_by,
      conditionAtAssignment: r.condition_at_assignment,
      accessoriesIncluded: r.accessories_included,
      remarks: r.remarks,
      acknowledgementType: r.acknowledgement_type,
      acknowledgementName: r.acknowledgement_name,
      returnedAt: r.returned_at,
      exitFlag: r.exit_flag,
      status: r.returned_at ? 'closed' : 'open',
    })),
  };
}
