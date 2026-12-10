import { assertTx, type Tx } from '../db/tx.js';

export interface AuditEntry {
  userId?: string | null;
  userEmail?: string | null;
  action: string;
  recordType: string;
  recordId?: string | null;
  previousValue?: unknown;
  newValue?: unknown;
  remarks?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
}

const json = (v: unknown) => (v === undefined || v === null ? null : JSON.stringify(v));

/** Writes an audit row inside the caller's transaction so it commits or rolls back with the change. */
export async function recordAudit(tx: Tx, e: AuditEntry): Promise<void> {
  assertTx(tx);
  await tx.query(
    `INSERT INTO audit_logs (user_id, user_email, action, record_type, record_id,
       previous_value, new_value, remarks, ip, user_agent, request_id)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9::inet, $10, $11)`,
    [
      e.userId ?? null,
      e.userEmail ?? null,
      e.action,
      e.recordType,
      e.recordId ?? null,
      json(e.previousValue),
      json(e.newValue),
      e.remarks ?? null,
      e.ip ?? null,
      e.userAgent ?? null,
      e.requestId ?? null,
    ],
  );
}

export const HISTORY_EVENT_TYPES = [
  'created', 'updated', 'purchased', 'assigned', 'returned', 'reassigned', 'status_changed',
  'condition_changed', 'location_moved', 'reserved', 'released', 'repair_opened', 'repair_closed',
  'document_added', 'document_archived', 'imported',
] as const;
export type HistoryEventType = (typeof HISTORY_EVENT_TYPES)[number];

export interface HistoryEntry {
  assetId: string;
  eventType: HistoryEventType;
  summary: string;
  occurredAt?: Date;
  actorId?: string | null;
  employeeId?: string | null;
  fromStatus?: string | null;
  toStatus?: string | null;
  fromLocationId?: string | null;
  toLocationId?: string | null;
  refType?: string | null;
  refId?: string | null;
  details?: unknown;
}

/** Writes an asset_history row inside the caller's transaction. */
export async function recordHistory(tx: Tx, e: HistoryEntry): Promise<void> {
  assertTx(tx);
  await tx.query(
    `INSERT INTO asset_history (asset_id, event_type, occurred_at, actor_id, employee_id,
       from_status, to_status, from_location_id, to_location_id, ref_type, ref_id, summary, details)
     VALUES ($1, $2, COALESCE($3, now()), $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb)`,
    [
      e.assetId,
      e.eventType,
      e.occurredAt ?? null,
      e.actorId ?? null,
      e.employeeId ?? null,
      e.fromStatus ?? null,
      e.toStatus ?? null,
      e.fromLocationId ?? null,
      e.toLocationId ?? null,
      e.refType ?? null,
      e.refId ?? null,
      e.summary,
      json(e.details),
    ],
  );
}
