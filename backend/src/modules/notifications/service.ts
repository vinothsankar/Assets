import type pg from 'pg';

/**
 * Notification computation (requirement 10, design "Notification computation").
 * The desired set of open notifications is derived from SQL, then reconciled with the table in
 * one transaction: upsert by dedupe_key (existing open rows keep their id, so per-user
 * notification_states survive) and resolve open rows whose condition no longer holds.
 */

export const DEFAULT_WARRANTY_DAYS = 30;
export const MIN_WARRANTY_DAYS = 1;
export const MAX_WARRANTY_DAYS = 365;
export const DEFAULT_LOW_STOCK = 2;
export const MIN_LOW_STOCK = 0;
export const MAX_LOW_STOCK = 1000;
export const DEFAULT_TIMEZONE = 'Asia/Kolkata';

export type NotificationType =
  | 'warranty_expiring'
  | 'warranty_expired'
  | 'pending_return'
  | 'resigned_with_assets'
  | 'under_repair'
  | 'low_stock'
  | 'missing_info';

export interface DesiredNotification {
  type: NotificationType;
  severity: 'info' | 'warning' | 'critical';
  dedupeKey: string;
  title: string;
  message: string;
  refType: string;
  refId: string;
}

export interface Thresholds {
  warrantyDays: number;
  lowStockDefault: number;
  /** Per-category overrides keyed by category id. */
  lowStockByCategory: Map<string, number>;
  timezone: string;
}

export interface RecomputeResult {
  created: number;
  updated: number;
  resolved: number;
  total: number;
}

type Db = Pick<pg.Pool, 'query'>;

function intInRange(v: unknown, min: number, max: number): number | null {
  if (typeof v === 'string' && /^\d+$/.test(v.trim())) v = Number(v);
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null;
}

/** Pure: turns raw setting values into validated thresholds (out-of-range falls back to default). */
export function resolveThresholds(raw: {
  warrantyDays?: unknown;
  lowStockDefault?: unknown;
  lowStockByCategory?: unknown;
  timezone?: unknown;
  timezoneValid?: boolean;
}): Thresholds {
  const byCat = new Map<string, number>();
  const m = raw.lowStockByCategory;
  if (m && typeof m === 'object' && !Array.isArray(m)) {
    for (const [k, v] of Object.entries(m as Record<string, unknown>)) {
      const n = intInRange(v, MIN_LOW_STOCK, MAX_LOW_STOCK);
      if (n !== null) byCat.set(k, n);
    }
  }
  return {
    warrantyDays: intInRange(raw.warrantyDays, MIN_WARRANTY_DAYS, MAX_WARRANTY_DAYS) ?? DEFAULT_WARRANTY_DAYS,
    lowStockDefault: intInRange(raw.lowStockDefault, MIN_LOW_STOCK, MAX_LOW_STOCK) ?? DEFAULT_LOW_STOCK,
    lowStockByCategory: byCat,
    timezone: typeof raw.timezone === 'string' && raw.timezoneValid ? raw.timezone : DEFAULT_TIMEZONE,
  };
}

export async function loadThresholds(db: Db): Promise<Thresholds> {
  const { rows } = await db.query<{ key: string; value: unknown }>(
    `SELECT key, value FROM application_settings
      WHERE key IN ('warranty_expiry_days', 'low_stock_threshold_default', 'low_stock_thresholds', 'app_timezone')`,
  );
  const get = (k: string) => rows.find((r) => r.key === k)?.value;
  const tz = get('app_timezone');
  let valid = false;
  if (typeof tz === 'string') {
    const r = await db.query<{ ok: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = $1) AS ok`,
      [tz],
    );
    valid = r.rows[0]?.ok === true;
  }
  return resolveThresholds({
    warrantyDays: get('warranty_expiry_days'),
    lowStockDefault: get('low_stock_threshold_default'),
    lowStockByCategory: get('low_stock_thresholds'),
    timezone: tz,
    timezoneValid: valid,
  });
}

/** Reads the current state of the database and returns every notification that should be open. */
export async function computeDesired(db: Db, t: Thresholds): Promise<DesiredNotification[]> {
  const out: DesiredNotification[] = [];
  const today = `(now() AT TIME ZONE $1)::date`;

  // Warranty expiring / expired. `warranty_expiry::text` avoids timezone shifts on date columns.
  const warranty = await db.query<{
    id: string; asset_tag: string; name: string; expiry: string; expired: boolean; days_left: number;
  }>(
    `SELECT id, asset_tag, name, warranty_expiry::text AS expiry,
            warranty_expiry < ${today} AS expired,
            (warranty_expiry - ${today}) AS days_left
       FROM assets
      WHERE warranty_expiry IS NOT NULL
        AND ((warranty_expiry >= ${today} AND warranty_expiry <= ${today} + $2::int)
             OR (warranty_expiry < ${today} AND status <> 'retired'))`,
    [t.timezone, t.warrantyDays],
  );
  for (const r of warranty.rows) {
    if (r.expired) {
      out.push({
        type: 'warranty_expired',
        severity: 'critical',
        dedupeKey: `warranty_expired:${r.id}`,
        title: `Warranty expired: ${r.asset_tag}`,
        message: `Warranty for ${r.asset_tag} (${r.name}) expired on ${r.expiry}.`,
        refType: 'asset',
        refId: r.id,
      });
    } else {
      out.push({
        type: 'warranty_expiring',
        severity: 'warning',
        dedupeKey: `warranty_expiring:${r.id}`,
        title: `Warranty expiring: ${r.asset_tag}`,
        message: `Warranty for ${r.asset_tag} (${r.name}) expires on ${r.expiry} (${r.days_left} day(s) left).`,
        refType: 'asset',
        refId: r.id,
      });
    }
  }

  const pending = await db.query<{ asset_id: string; asset_tag: string; employee: string }>(
    `SELECT g.asset_id, a.asset_tag, e.full_name AS employee
       FROM asset_assignments g
       JOIN assets a ON a.id = g.asset_id
       JOIN employees e ON e.id = g.employee_id
      WHERE g.returned_at IS NULL AND g.exit_flag = 'return_pending'`,
  );
  for (const r of pending.rows) {
    out.push({
      type: 'pending_return',
      severity: 'warning',
      dedupeKey: `pending_return:${r.asset_id}`,
      title: `Pending return: ${r.asset_tag}`,
      message: `${r.asset_tag} is still to be returned by ${r.employee}.`,
      refType: 'asset',
      refId: r.asset_id,
    });
  }

  const resigned = await db.query<{ id: string; full_name: string; n: string }>(
    `SELECT e.id, e.full_name, count(*) AS n
       FROM employees e
       JOIN asset_assignments g ON g.employee_id = e.id AND g.returned_at IS NULL
      WHERE e.status = 'resigned'
      GROUP BY e.id, e.full_name`,
  );
  for (const r of resigned.rows) {
    out.push({
      type: 'resigned_with_assets',
      severity: 'critical',
      dedupeKey: `resigned_with_assets:${r.id}`,
      title: `Resigned employee holds assets: ${r.full_name}`,
      message: `${r.full_name} has resigned and still holds ${r.n} asset(s).`,
      refType: 'employee',
      refId: r.id,
    });
  }

  const repair = await db.query<{ id: string; asset_tag: string; name: string }>(
    `SELECT id, asset_tag, name FROM assets WHERE status = 'under_repair'`,
  );
  for (const r of repair.rows) {
    out.push({
      type: 'under_repair',
      severity: 'info',
      dedupeKey: `under_repair:${r.id}`,
      title: `Under repair: ${r.asset_tag}`,
      message: `${r.asset_tag} (${r.name}) is under repair.`,
      refType: 'asset',
      refId: r.id,
    });
  }

  const stock = await db.query<{ id: string; name: string; available: string }>(
    `SELECT c.id, c.name, count(a.id) FILTER (WHERE a.status = 'available') AS available
       FROM asset_categories c LEFT JOIN assets a ON a.category_id = c.id
      WHERE c.is_active
      GROUP BY c.id, c.name`,
  );
  for (const r of stock.rows) {
    const threshold = t.lowStockByCategory.get(r.id) ?? t.lowStockDefault;
    const available = Number(r.available);
    if (available < threshold) {
      out.push({
        type: 'low_stock',
        severity: 'warning',
        dedupeKey: `low_stock:${r.id}`,
        title: `Low stock: ${r.name}`,
        message: `${r.name} has ${available} available asset(s), below the threshold of ${threshold}.`,
        refType: 'category',
        refId: r.id,
      });
    }
  }

  // Purchase date and vendor both come from the asset's purchase line; no line means both missing.
  const missing = await db.query<{ id: string; asset_tag: string; fields: string[] }>(
    `SELECT a.id, a.asset_tag,
            array_remove(ARRAY[
              CASE WHEN a.serial_number IS NULL OR btrim(a.serial_number) = '' THEN 'serial number' END,
              CASE WHEN p.purchase_date IS NULL THEN 'purchase date' END,
              CASE WHEN a.warranty_expiry IS NULL THEN 'warranty expiry' END,
              CASE WHEN p.vendor_id IS NULL THEN 'vendor' END
            ], NULL) AS fields
       FROM assets a
       LEFT JOIN purchase_items pi ON pi.asset_id = a.id
       LEFT JOIN purchases p ON p.id = pi.purchase_id
      WHERE a.status <> 'retired'
        AND (a.serial_number IS NULL OR btrim(a.serial_number) = ''
             OR p.purchase_date IS NULL OR a.warranty_expiry IS NULL OR p.vendor_id IS NULL)`,
  );
  for (const r of missing.rows) {
    out.push({
      type: 'missing_info',
      severity: 'info',
      dedupeKey: `missing_info:${r.id}`,
      title: `Missing information: ${r.asset_tag}`,
      message: `${r.asset_tag} has no ${r.fields.join(', ')}.`,
      refType: 'asset',
      refId: r.id,
    });
  }
  return out;
}

const LOCK_KEY = 74_150_001;

/**
 * Reconciles the notifications table with the current conditions. Runs in one transaction under
 * an advisory lock, so a failure leaves the existing notifications untouched.
 */
export async function recomputeNotifications(pool: pg.Pool): Promise<RecomputeResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [LOCK_KEY]);
    const thresholds = await loadThresholds(client);
    const desired = await computeDesired(client, thresholds);

    const col = <K extends keyof DesiredNotification>(k: K) => desired.map((d) => d[k]);
    const up = await client.query<{ inserted: boolean }>(
      `INSERT INTO notifications AS n (type, severity, dedupe_key, title, message, ref_type, ref_id)
       SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[])
       ON CONFLICT (dedupe_key) WHERE resolved_at IS NULL DO UPDATE
         SET severity = EXCLUDED.severity, title = EXCLUDED.title, message = EXCLUDED.message,
             ref_type = EXCLUDED.ref_type, ref_id = EXCLUDED.ref_id
       WHERE (n.severity, n.title, n.message, n.ref_type, n.ref_id)
             IS DISTINCT FROM (EXCLUDED.severity, EXCLUDED.title, EXCLUDED.message, EXCLUDED.ref_type, EXCLUDED.ref_id)
       RETURNING (xmax = 0) AS inserted`,
      [col('type'), col('severity'), col('dedupeKey'), col('title'), col('message'), col('refType'), col('refId')],
    );
    const resolved = await client.query(
      `UPDATE notifications SET resolved_at = now()
        WHERE resolved_at IS NULL AND NOT (dedupe_key = ANY($1::text[]))`,
      [col('dedupeKey')],
    );
    await client.query('COMMIT');
    const created = up.rows.filter((r) => r.inserted).length;
    return { created, updated: up.rows.length - created, resolved: resolved.rowCount ?? 0, total: desired.length };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
