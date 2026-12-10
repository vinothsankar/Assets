import type pg from 'pg';
import { recordAudit, recordHistory, type AuditEntry } from '../../core/audit.js';
import { AppError } from '../../core/errors.js';
import { withTx } from '../../db/tx.js';
import { assertTransition, ASSET_STATUSES, type AssetStatus } from '../../domain/assetStateMachine.js';

export interface StockActor {
  userId: string;
  userEmail?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
}

export interface StockFilters {
  categoryId?: string;
  officeLocationId?: string;
  storageLocationId?: string;
}

export interface StockSummaryRow {
  categoryId: string;
  categoryName: string;
  officeLocationId: string | null;
  officeLocationName: string | null;
  counts: Record<AssetStatus, number>;
  total: number;
  /** Available assets only; Retired (and every other status) is excluded. */
  availableStock: number;
}

/** Counts per category and office location by status, computed at request time. */
export async function stockSummary(pool: pg.Pool, f: StockFilters = {}): Promise<StockSummaryRow[]> {
  const params: unknown[] = [];
  const where: string[] = [];
  const add = (sql: string, v: unknown) => {
    params.push(v);
    where.push(sql.replaceAll('?', `$${params.length}`));
  };
  if (f.categoryId) add('a.category_id = ?', f.categoryId);
  if (f.officeLocationId) add('a.office_location_id = ?', f.officeLocationId);
  if (f.storageLocationId) add('a.storage_location_id = ?', f.storageLocationId);
  const { rows } = await pool.query<{
    category_id: string;
    category_name: string;
    office_location_id: string | null;
    office_location_name: string | null;
    status: AssetStatus;
    n: string;
  }>(
    `SELECT a.category_id, c.name AS category_name, a.office_location_id, l.name AS office_location_name,
            a.status, count(*) AS n
       FROM assets a
       JOIN asset_categories c ON c.id = a.category_id
       LEFT JOIN asset_locations l ON l.id = a.office_location_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      GROUP BY a.category_id, c.name, a.office_location_id, l.name, a.status`,
    params,
  );
  const map = new Map<string, StockSummaryRow>();
  for (const r of rows) {
    const key = `${r.category_id}|${r.office_location_id ?? ''}`;
    let row = map.get(key);
    if (!row) {
      row = {
        categoryId: r.category_id,
        categoryName: r.category_name,
        officeLocationId: r.office_location_id,
        officeLocationName: r.office_location_name,
        counts: Object.fromEntries(ASSET_STATUSES.map((s) => [s, 0])) as Record<AssetStatus, number>,
        total: 0,
        availableStock: 0,
      };
      map.set(key, row);
    }
    const n = Number(r.n);
    row.counts[r.status] = n;
    row.total += n;
    if (r.status === 'available') row.availableStock += n;
  }
  return [...map.values()].sort(
    (a, b) =>
      a.categoryName.localeCompare(b.categoryName) ||
      (a.officeLocationName ?? '').localeCompare(b.officeLocationName ?? ''),
  );
}

const audit = (actor: StockActor, action: string, recordType: string, recordId: string, extra: Partial<AuditEntry>): AuditEntry => ({
  userId: actor.userId,
  userEmail: actor.userEmail ?? null,
  ip: actor.ip ?? null,
  userAgent: actor.userAgent ?? null,
  requestId: actor.requestId ?? null,
  action,
  recordType,
  recordId,
  ...extra,
});

interface LockedAsset {
  id: string;
  asset_tag: string;
  status: AssetStatus;
  office_location_id: string | null;
}

async function lockAsset(tx: pg.PoolClient, assetId: string): Promise<LockedAsset> {
  const { rows } = await tx.query<LockedAsset>(
    `SELECT id, asset_tag, status, office_location_id FROM assets WHERE id = $1 FOR UPDATE`,
    [assetId],
  );
  if (!rows[0]) throw AppError.notFound('ASSET_NOT_FOUND', 'Asset not found');
  return rows[0];
}

export interface ReserveInput {
  assetId: string;
  intendedEmployeeId?: string | null;
  intendedName?: string | null;
  notes?: string | null;
}

export async function reserveAsset(pool: pg.Pool, actor: StockActor, input: ReserveInput) {
  const name = input.intendedName?.trim() || null;
  const employeeId = input.intendedEmployeeId ?? null;
  if (!employeeId && !name) {
    throw AppError.unprocessable('VALIDATION_ERROR', 'Validation failed', {
      fields: { intendedName: 'Provide an intended employee or a name' },
    });
  }
  if (name && (name.length < 1 || name.length > 100)) {
    throw AppError.unprocessable('VALIDATION_ERROR', 'Validation failed', {
      fields: { intendedName: 'Name must be 1-100 characters' },
    });
  }
  const notes = input.notes?.trim() || null;
  return withTx(pool, async (tx) => {
    const asset = await lockAsset(tx, input.assetId);
    if (asset.status !== 'available') {
      throw AppError.conflict('ASSET_NOT_AVAILABLE', 'Asset is not available for reservation', {
        assetTags: [asset.asset_tag],
        status: asset.status,
      });
    }
    let employeeName: string | null = null;
    if (employeeId) {
      const { rows } = await tx.query<{ full_name: string }>(`SELECT full_name FROM employees WHERE id = $1`, [
        employeeId,
      ]);
      if (!rows[0]) {
        throw AppError.unprocessable('VALIDATION_ERROR', 'Validation failed', {
          fields: { intendedEmployeeId: 'Employee not found' },
        });
      }
      employeeName = rows[0].full_name;
    }
    assertTransition(asset.status, 'reserved');
    const { rows } = await tx.query<{ id: string; reserved_at: Date }>(
      `INSERT INTO asset_reservations (asset_id, reserved_by, intended_employee_id, intended_name, notes)
       VALUES ($1, $2, $3, $4, $5) RETURNING id, reserved_at`,
      [asset.id, actor.userId, employeeId, name, notes],
    );
    const res = rows[0]!;
    await tx.query(`UPDATE assets SET status = 'reserved', version = version + 1 WHERE id = $1`, [asset.id]);
    const who = employeeName ?? name;
    await recordHistory(tx, {
      assetId: asset.id,
      eventType: 'reserved',
      actorId: actor.userId,
      employeeId,
      fromStatus: 'available',
      toStatus: 'reserved',
      refType: 'reservation',
      refId: res.id,
      summary: `Reserved for ${who}`,
      details: { reservationId: res.id, intendedName: name, notes },
    });
    await recordAudit(
      tx,
      audit(actor, 'stock.reserve', 'asset', asset.id, {
        previousValue: { status: 'available' },
        newValue: { status: 'reserved', reservationId: res.id, intendedEmployeeId: employeeId, intendedName: name },
        remarks: notes,
      }),
    );
    return {
      id: res.id,
      assetId: asset.id,
      intendedEmployeeId: employeeId,
      intendedName: name,
      notes,
      reservedAt: res.reserved_at,
    };
  });
}

export interface ReleaseInput {
  reservationId: string;
  note?: string | null;
}

export async function releaseReservation(pool: pg.Pool, actor: StockActor, input: ReleaseInput) {
  const note = input.note?.trim() || null;
  return withTx(pool, async (tx) => {
    const found = await tx.query<{ asset_id: string }>(`SELECT asset_id FROM asset_reservations WHERE id = $1`, [
      input.reservationId,
    ]);
    if (!found.rows[0]) throw AppError.notFound('RESERVATION_NOT_FOUND', 'Reservation not found');
    // Lock the asset first (same order as reserve) then re-read the reservation.
    const asset = await lockAsset(tx, found.rows[0].asset_id);
    const { rows } = await tx.query<{ released_at: Date | null; intended_employee_id: string | null }>(
      `SELECT released_at, intended_employee_id FROM asset_reservations WHERE id = $1 FOR UPDATE`,
      [input.reservationId],
    );
    if (rows[0]!.released_at) {
      throw AppError.conflict('RESERVATION_CLOSED', 'This reservation has already been released');
    }
    assertTransition(asset.status, 'available');
    const rel = await tx.query<{ released_at: Date }>(
      `UPDATE asset_reservations SET released_at = now(), released_by = $2, release_note = $3
        WHERE id = $1 RETURNING released_at`,
      [input.reservationId, actor.userId, note],
    );
    await tx.query(`UPDATE assets SET status = 'available', version = version + 1 WHERE id = $1`, [asset.id]);
    await recordHistory(tx, {
      assetId: asset.id,
      eventType: 'released',
      actorId: actor.userId,
      employeeId: rows[0]!.intended_employee_id,
      fromStatus: 'reserved',
      toStatus: 'available',
      refType: 'reservation',
      refId: input.reservationId,
      summary: 'Reservation released',
      details: { reservationId: input.reservationId, note },
    });
    await recordAudit(
      tx,
      audit(actor, 'stock.release', 'asset', asset.id, {
        previousValue: { status: 'reserved', reservationId: input.reservationId },
        newValue: { status: 'available' },
        remarks: note,
      }),
    );
    return { id: input.reservationId, assetId: asset.id, releasedAt: rel.rows[0]!.released_at };
  });
}

export interface MoveInput {
  assetId: string;
  toLocationId: string;
  note?: string | null;
}

export async function moveAsset(pool: pg.Pool, actor: StockActor, input: MoveInput) {
  const note = input.note?.trim() || null;
  return withTx(pool, async (tx) => {
    const asset = await lockAsset(tx, input.assetId);
    const loc = await tx.query<{ id: string; type: string; is_active: boolean }>(
      `SELECT id, type, is_active FROM asset_locations WHERE id = $1`,
      [input.toLocationId],
    );
    if (!loc.rows[0] || loc.rows[0].type !== 'office' || !loc.rows[0].is_active) {
      throw AppError.unprocessable('VALIDATION_ERROR', 'Validation failed', {
        fields: { toLocationId: 'Choose an active office location' },
      });
    }
    if (asset.office_location_id === input.toLocationId) {
      throw AppError.unprocessable('SAME_LOCATION', 'The asset is already at this location', {
        fields: { toLocationId: 'Asset is already at this location' },
      });
    }
    await tx.query(`UPDATE assets SET office_location_id = $2, version = version + 1 WHERE id = $1`, [
      asset.id,
      input.toLocationId,
    ]);
    await recordHistory(tx, {
      assetId: asset.id,
      eventType: 'location_moved',
      actorId: actor.userId,
      fromLocationId: asset.office_location_id,
      toLocationId: input.toLocationId,
      summary: 'Location moved',
      details: { note },
    });
    await recordAudit(
      tx,
      audit(actor, 'stock.move', 'asset', asset.id, {
        previousValue: { officeLocationId: asset.office_location_id },
        newValue: { officeLocationId: input.toLocationId },
        remarks: note,
      }),
    );
    return { assetId: asset.id, fromLocationId: asset.office_location_id, toLocationId: input.toLocationId };
  });
}

export async function listReservations(
  pool: pg.Pool,
  f: { open?: boolean; assetId?: string; limit?: number; offset?: number } = {},
) {
  const params: unknown[] = [];
  const where: string[] = [];
  if (f.open !== undefined) where.push(f.open ? 'r.released_at IS NULL' : 'r.released_at IS NOT NULL');
  if (f.assetId) {
    params.push(f.assetId);
    where.push(`r.asset_id = $${params.length}`);
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const from = `FROM asset_reservations r
      JOIN assets a ON a.id = r.asset_id
      LEFT JOIN employees e ON e.id = r.intended_employee_id`;
  const total = await pool.query<{ n: string }>(`SELECT count(*) AS n ${from} ${clause}`, params);
  const { rows } = await pool.query<Record<string, unknown>>(
    `SELECT r.id, r.asset_id, a.asset_tag, a.name AS asset_name, r.intended_employee_id,
            e.full_name AS intended_employee_name, r.intended_name, r.notes, r.reserved_at, r.released_at
       ${from} ${clause} ORDER BY r.reserved_at DESC, r.id LIMIT ${f.limit ?? 25} OFFSET ${f.offset ?? 0}`,
    params,
  );
  return {
    total: Number(total.rows[0]!.n),
    items: rows.map((r) => ({
      id: r.id,
      assetId: r.asset_id,
      assetTag: r.asset_tag,
      assetName: r.asset_name,
      intendedEmployeeId: r.intended_employee_id,
      intendedEmployeeName: r.intended_employee_name,
      intendedName: r.intended_name,
      notes: r.notes,
      reservedAt: r.reserved_at,
      releasedAt: r.released_at,
    })),
  };
}
