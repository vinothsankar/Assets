import { AppError } from '../../core/errors.js';
import { buildReportWorkbook, DEFAULT_MAX_EXPORT_ROWS } from '../../reports/builder.js';
import { getAppTimezone } from '../../reports/service.js';
import type { ColumnSpec, Db, ReportDefinition } from '../../reports/types.js';
import { getDefaultCurrency } from '../../domain/money.js';

export const MAX_EXPORT_ROWS = DEFAULT_MAX_EXPORT_ROWS;
export const REDACTED = '[REDACTED]';

export interface AuditFilters {
  userId?: string;
  user?: string;
  action?: string;
  recordType?: string;
  recordId?: string;
  /** Inclusive start day, YYYY-MM-DD (UTC). */
  from?: string;
  /** Inclusive end day, YYYY-MM-DD (UTC). */
  to?: string;
}

interface AuditRow {
  id: string;
  occurred_at: Date;
  user_id: string | null;
  user_email: string | null;
  action: string;
  record_type: string;
  record_id: string | null;
  previous_value: unknown;
  new_value: unknown;
  remarks: string | null;
  ip: string | null;
  user_agent: string | null;
  request_id: string | null;
}

const SENSITIVE_KEY = /(pass(word|wd)?|token|secret|api[_-]?key|csrf|authorization|cookie)/i;

/** Defensively masks values under sensitive-looking keys, at any depth. */
export function maskSensitive(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(maskSensitive);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY.test(k) && v !== null && v !== undefined ? REDACTED : maskSensitive(v);
    }
    return out;
  }
  return value;
}

const likeEscape = (s: string) => `%${s.replace(/[\\%_]/g, '\\$&')}%`;

export function buildWhere(f: AuditFilters): { clause: string; params: unknown[] } {
  const where: string[] = [];
  const params: unknown[] = [];
  const add = (sql: string, v: unknown) => {
    params.push(v);
    where.push(sql.replace('?', `$${params.length}`));
  };
  if (f.userId) add('user_id = ?::uuid', f.userId);
  if (f.user) add(`user_email ILIKE ? ESCAPE '\\'`, likeEscape(f.user));
  if (f.action) add('action = ?', f.action);
  if (f.recordType) add('record_type = ?', f.recordType);
  if (f.recordId) add('record_id = ?', f.recordId);
  if (f.from) add('occurred_at >= ?::date', f.from);
  if (f.to) add(`occurred_at < (?::date + 1)`, f.to);
  return { clause: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

const SUMMARY_COLUMNS = `id, occurred_at, user_id, user_email, action, record_type, record_id, remarks`;

export function toSummary(r: Pick<AuditRow, 'id' | 'occurred_at' | 'user_id' | 'user_email' | 'action' | 'record_type' | 'record_id' | 'remarks'>) {
  return {
    id: String(r.id),
    occurredAt: r.occurred_at,
    userId: r.user_id,
    userEmail: r.user_email,
    action: r.action,
    recordType: r.record_type,
    recordId: r.record_id,
    remarks: r.remarks,
  };
}

export async function listAudit(db: Db, f: AuditFilters, page: number, pageSize: number) {
  const { clause, params } = buildWhere(f);
  const total = await db.query<{ n: string }>(`SELECT count(*) AS n FROM audit_logs ${clause}`, params);
  const { rows } = await db.query<AuditRow>(
    `SELECT ${SUMMARY_COLUMNS} FROM audit_logs ${clause}
      ORDER BY occurred_at DESC, id DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
    params,
  );
  return { data: rows.map(toSummary), page, pageSize, total: Number(total.rows[0]!.n) };
}

export async function getAudit(db: Db, id: string) {
  const { rows } = await db.query<AuditRow>(`SELECT * FROM audit_logs WHERE id = $1::bigint`, [id]);
  const r = rows[0];
  if (!r) throw AppError.notFound('AUDIT_ENTRY_NOT_FOUND', 'Audit entry not found');
  return {
    ...toSummary(r),
    previousValue: maskSensitive(r.previous_value),
    newValue: maskSensitive(r.new_value),
    ip: r.ip,
    userAgent: r.user_agent,
    requestId: r.request_id,
  };
}

const COLUMNS: ColumnSpec[] = [
  { header: 'ID', key: 'id', type: 'text' },
  { header: 'Time (UTC)', key: 'occurredAt', type: 'text', width: 22 },
  { header: 'User', key: 'userEmail', type: 'text', width: 24 },
  { header: 'Action', key: 'action', type: 'text', width: 22 },
  { header: 'Record type', key: 'recordType', type: 'text', width: 16 },
  { header: 'Record ID', key: 'recordId', type: 'text', width: 38 },
  { header: 'Previous value', key: 'previousValue', type: 'text', width: 60 },
  { header: 'New value', key: 'newValue', type: 'text', width: 60 },
  { header: 'Remarks', key: 'remarks', type: 'text', width: 30 },
  { header: 'IP', key: 'ip', type: 'text', width: 16 },
];

const DEFINITION: ReportDefinition<AuditFilters> = {
  key: 'audit-logs',
  title: 'Audit Log',
  permission: 'reports.view',
  filterSchema: undefined as never,
  query: () => {
    throw new Error('not used');
  },
  columns: COLUMNS,
};

const json = (v: unknown) => (v === null || v === undefined ? null : JSON.stringify(maskSensitive(v)));
/** Excel cells hold at most 32,767 characters. */
const cell = (s: string | null) => (s !== null && s.length > 32000 ? `${s.slice(0, 32000)}...` : s);

/** Builds the .xlsx for the filtered audit entries (newest first); 422 EXPORT_TOO_LARGE beyond maxRows. */
export async function exportAudit(
  db: Db,
  f: AuditFilters,
  actorEmail: string,
  maxRows: number = MAX_EXPORT_ROWS,
  now: Date = new Date(),
): Promise<Buffer> {
  const { clause, params } = buildWhere(f);
  const count = await db.query<{ n: string }>(`SELECT count(*) AS n FROM audit_logs ${clause}`, params);
  if (Number(count.rows[0]!.n) > maxRows) {
    throw AppError.unprocessable(
      'EXPORT_TOO_LARGE',
      `More than ${maxRows} audit entries match. Narrow the filters and try again.`,
      { maxRows },
    );
  }
  const { rows } = await db.query<AuditRow>(
    `SELECT * FROM audit_logs ${clause} ORDER BY occurred_at DESC, id DESC LIMIT ${maxRows + 1}`,
    params,
  );
  if (rows.length > maxRows) {
    throw AppError.unprocessable('EXPORT_TOO_LARGE', `More than ${maxRows} audit entries match.`, { maxRows });
  }
  const data = rows.map((r) => ({
    id: String(r.id),
    occurredAt: r.occurred_at.toISOString(),
    userEmail: r.user_email,
    action: r.action,
    recordType: r.record_type,
    recordId: r.record_id,
    previousValue: cell(json(r.previous_value)),
    newValue: cell(json(r.new_value)),
    remarks: r.remarks,
    ip: r.ip,
  }));
  const [timeZone, currency] = await Promise.all([getAppTimezone(db), getDefaultCurrency(db)]);
  return buildReportWorkbook(DEFINITION, f, data, [], { generatedAt: now, timeZone, currency, generatedBy: actorEmail });
}
