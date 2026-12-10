import type pg from 'pg';

/**
 * Dashboard aggregates (requirement 14, design section 10). Every figure is computed from SQL at
 * request time. Sections that depend on tables created by later tasks (assignments, purchases,
 * returns, notifications) are skipped while the table is missing and return zeros / empty lists.
 * To fill one in later, extend its `needs` list in SECTION_TABLES and replace nothing else: the
 * query already exists and is only gated by `to_regclass`.
 */

export const DEFAULT_TIMEZONE = 'Asia/Kolkata';
export const RECENT_LIMIT = 10;
export const NOTIFICATION_LIMIT = 10;
export const MONTHS = 12;

export const ASSET_STATUSES = ['available', 'assigned', 'reserved', 'under_repair', 'lost', 'retired'] as const;
export const CONDITIONS = ['new', 'good', 'fair', 'damaged'] as const;

type Status = (typeof ASSET_STATUSES)[number];

/** Tables each optional section needs. A section runs only when all of them exist. */
export const SECTION_TABLES = {
  purchases: ['purchases', 'purchase_items'],
  assignments: ['asset_assignments'],
  returns: ['asset_returns'],
  notifications: ['notifications', 'notification_states'],
} as const;
type Section = keyof typeof SECTION_TABLES;

type Db = Pick<pg.Pool, 'query'>;

const ALL_TABLES = [...new Set(Object.values(SECTION_TABLES).flat())];

async function resolveContext(db: Db): Promise<{ tz: string; has: Record<Section, boolean> }> {
  const [settings, tables] = await Promise.all([
    db.query<{ tz: string | null; valid: boolean }>(
      `SELECT s.tz, EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = s.tz) AS valid
         FROM (SELECT value #>> '{}' AS tz FROM application_settings WHERE key = 'app_timezone') s`,
    ),
    db.query<{ name: string; ok: boolean }>(
      `SELECT t AS name, to_regclass('public.' || t) IS NOT NULL AS ok FROM unnest($1::text[]) AS t`,
      [ALL_TABLES],
    ),
  ]);
  const row = settings.rows[0];
  const tz = row?.tz && row.valid ? row.tz : DEFAULT_TIMEZONE;
  const present = new Set(tables.rows.filter((r) => r.ok).map((r) => r.name));
  const has = {} as Record<Section, boolean>;
  for (const [section, needs] of Object.entries(SECTION_TABLES) as [Section, readonly string[]][]) {
    has[section] = needs.every((t) => present.has(t));
  }
  return { tz, has };
}

/** The last `MONTHS` calendar months (oldest first) as `YYYY-MM`, in the given zone. */
const MONTH_SERIES = `
  SELECT to_char(m, 'YYYY-MM') AS month, m::date AS start, (m + interval '1 month')::date AS next
    FROM generate_series(
           date_trunc('month', now() AT TIME ZONE $1) - interval '${MONTHS - 1} months',
           date_trunc('month', now() AT TIME ZONE $1),
           interval '1 month') AS m`;

const num = (v: unknown) => Number(v ?? 0);

async function kpis(db: Db, tz: string, has: Record<Section, boolean>) {
  const assets = db.query<Record<string, string>>(
    `SELECT count(*) AS total_assets,
            count(*) FILTER (WHERE status = 'assigned') AS assigned,
            count(*) FILTER (WHERE status = 'available') AS available,
            count(*) FILTER (WHERE status = 'under_repair') AS under_repair,
            count(*) FILTER (WHERE condition = 'damaged' AND status NOT IN ('retired', 'lost')) AS damaged,
            count(*) FILTER (WHERE status = 'retired') AS retired
       FROM assets`,
  );
  const employees = db.query<{ n: string }>(`SELECT count(*) AS n FROM employees WHERE status = 'active'`);
  const purchased = has.purchases
    ? db.query<{ n: string }>(
        `SELECT count(*) AS n
           FROM purchase_items pi JOIN purchases p ON p.id = pi.purchase_id
          WHERE p.purchase_date >= date_trunc('month', now() AT TIME ZONE $1)::date
            AND p.purchase_date < (date_trunc('month', now() AT TIME ZONE $1) + interval '1 month')::date`,
        [tz],
      )
    : null;
  const [a, e, p] = await Promise.all([assets, employees, purchased]);
  const r = a.rows[0] ?? {};
  return {
    totalAssets: num(r.total_assets),
    assigned: num(r.assigned),
    available: num(r.available),
    underRepair: num(r.under_repair),
    damaged: num(r.damaged),
    retired: num(r.retired),
    totalEmployees: num(e.rows[0]?.n),
    purchasedThisMonth: num(p?.rows[0]?.n),
  };
}

async function assetsByCategory(db: Db) {
  const { rows } = await db.query<{ id: string; name: string; status: Status; n: string }>(
    `SELECT c.id, c.name, a.status, count(*) AS n
       FROM assets a JOIN asset_categories c ON c.id = a.category_id
      GROUP BY c.id, c.name, a.status`,
  );
  const map = new Map<string, { categoryId: string; category: string; total: number; byStatus: Record<Status, number> }>();
  for (const r of rows) {
    let e = map.get(r.id);
    if (!e) {
      e = {
        categoryId: r.id,
        category: r.name,
        total: 0,
        byStatus: Object.fromEntries(ASSET_STATUSES.map((s) => [s, 0])) as Record<Status, number>,
      };
      map.set(r.id, e);
    }
    e.byStatus[r.status] = num(r.n);
    e.total += num(r.n);
  }
  return [...map.values()].sort((x, y) => y.total - x.total || x.category.localeCompare(y.category));
}

async function assignedVsAvailable(db: Db) {
  const { rows } = await db.query<{ status: Status; n: string }>(`SELECT status, count(*) AS n FROM assets GROUP BY status`);
  const out = Object.fromEntries(ASSET_STATUSES.map((s) => [s, 0])) as Record<Status, number>;
  for (const r of rows) out[r.status] = num(r.n);
  return {
    assigned: out.assigned,
    available: out.available,
    reserved: out.reserved,
    underRepair: out.under_repair,
    lost: out.lost,
    retired: out.retired,
  };
}

async function assetsByDepartment(db: Db) {
  const { rows } = await db.query<{ id: string; name: string; n: string }>(
    `SELECT d.id, d.name, count(*) AS n
       FROM assets a
       JOIN employees e ON e.id = a.assigned_employee_id
       JOIN departments d ON d.id = e.department_id
      WHERE a.status = 'assigned'
      GROUP BY d.id, d.name
      ORDER BY count(*) DESC, d.name`,
  );
  return rows.map((r) => ({ departmentId: r.id, department: r.name, count: num(r.n) }));
}

async function monthlyPurchases(db: Db, tz: string, enabled: boolean) {
  const { rows: months } = await db.query<{ month: string }>(`${MONTH_SERIES} ORDER BY 1`, [tz]);
  const byMonth = new Map(
    months.map((m) => [m.month, { month: m.month, count: 0, amounts: [] as { currency: string; amount: string }[] }]),
  );
  if (enabled) {
    const { rows } = await db.query<{ month: string; currency: string; n: string; amount: string }>(
      `SELECT s.month, p.currency, count(*) AS n, sum(pi.unit_price)::text AS amount
         FROM (${MONTH_SERIES}) s
         JOIN purchases p ON p.purchase_date >= s.start AND p.purchase_date < s.next
         JOIN purchase_items pi ON pi.purchase_id = p.id
        GROUP BY s.month, p.currency
        ORDER BY s.month, p.currency`,
      [tz],
    );
    for (const r of rows) {
      const m = byMonth.get(r.month);
      if (!m) continue;
      m.count += num(r.n);
      m.amounts.push({ currency: r.currency, amount: r.amount });
    }
  }
  return [...byMonth.values()];
}

async function assignmentTrends(db: Db, tz: string, has: Record<Section, boolean>) {
  const { rows: months } = await db.query<{ month: string }>(`${MONTH_SERIES} ORDER BY 1`, [tz]);
  const out = new Map(months.map((m) => [m.month, { month: m.month, assigned: 0, returned: 0 }]));
  const count = async (table: string, column: string, key: 'assigned' | 'returned') => {
    const { rows } = await db.query<{ month: string; n: string }>(
      `SELECT to_char(date_trunc('month', ${column} AT TIME ZONE $1), 'YYYY-MM') AS month, count(*) AS n
         FROM ${table}
        WHERE ${column} >= (date_trunc('month', now() AT TIME ZONE $1) - interval '${MONTHS - 1} months') AT TIME ZONE $1
        GROUP BY 1`,
      [tz],
    );
    for (const r of rows) {
      const m = out.get(r.month);
      if (m) m[key] = num(r.n);
    }
  };
  await Promise.all([
    has.assignments ? count('asset_assignments', 'assigned_at', 'assigned') : null,
    has.returns ? count('asset_returns', 'returned_at', 'returned') : null,
  ]);
  return [...out.values()];
}

async function conditionBreakdown(db: Db) {
  const { rows } = await db.query<{ condition: (typeof CONDITIONS)[number]; n: string }>(
    `SELECT condition, count(*) AS n FROM assets WHERE status NOT IN ('retired', 'lost') GROUP BY condition`,
  );
  const out = Object.fromEntries(CONDITIONS.map((c) => [c, 0])) as Record<(typeof CONDITIONS)[number], number>;
  for (const r of rows) out[r.condition] = num(r.n);
  return CONDITIONS.map((c) => ({ condition: c, count: out[c] }));
}

async function recentAssets(db: Db) {
  const { rows } = await db.query(
    `SELECT a.id, a.asset_tag, a.name, c.name AS category, a.status, a.created_at
       FROM assets a JOIN asset_categories c ON c.id = a.category_id
      ORDER BY a.created_at DESC, a.id DESC LIMIT ${RECENT_LIMIT}`,
  );
  return rows.map((r) => ({
    id: r.id as string,
    assetTag: r.asset_tag as string,
    name: r.name as string,
    category: r.category as string,
    status: r.status as string,
    createdAt: r.created_at as Date,
  }));
}

async function recentAssignments(db: Db, enabled: boolean) {
  if (!enabled) return [];
  const { rows } = await db.query(
    `SELECT g.id, g.asset_id, s.asset_tag, s.name AS asset_name, g.employee_id, e.full_name AS employee_name, g.assigned_at
       FROM asset_assignments g
       JOIN assets s ON s.id = g.asset_id
       JOIN employees e ON e.id = g.employee_id
      ORDER BY g.assigned_at DESC, g.id DESC LIMIT ${RECENT_LIMIT}`,
  );
  return rows.map((r) => ({
    id: r.id as string,
    assetId: r.asset_id as string,
    assetTag: r.asset_tag as string,
    assetName: r.asset_name as string,
    employeeId: r.employee_id as string,
    employeeName: r.employee_name as string,
    assignedAt: r.assigned_at as Date,
  }));
}

async function recentReturns(db: Db, enabled: boolean) {
  if (!enabled) return [];
  const { rows } = await db.query(
    `SELECT r.id, r.asset_id, s.asset_tag, s.name AS asset_name, r.employee_id, e.full_name AS employee_name,
            r.returned_at, r.condition_at_return
       FROM asset_returns r
       JOIN assets s ON s.id = r.asset_id
       JOIN employees e ON e.id = r.employee_id
      ORDER BY r.returned_at DESC, r.id DESC LIMIT ${RECENT_LIMIT}`,
  );
  return rows.map((r) => ({
    id: r.id as string,
    assetId: r.asset_id as string,
    assetTag: r.asset_tag as string,
    assetName: r.asset_name as string,
    employeeId: r.employee_id as string,
    employeeName: r.employee_name as string,
    returnedAt: r.returned_at as Date,
    conditionAtReturn: r.condition_at_return as string,
  }));
}

/** Only non-sensitive fields: contact number and remarks are never part of the dashboard. */
async function recentEmployees(db: Db) {
  const { rows } = await db.query(
    `SELECT e.id, e.employee_code, e.full_name, d.name AS department, e.status, e.updated_at
       FROM employees e JOIN departments d ON d.id = e.department_id
      ORDER BY e.updated_at DESC, e.id DESC LIMIT ${RECENT_LIMIT}`,
  );
  return rows.map((r) => ({
    id: r.id as string,
    employeeCode: r.employee_code as string,
    fullName: r.full_name as string,
    department: r.department as string,
    status: r.status as string,
    updatedAt: r.updated_at as Date,
  }));
}

async function notificationSummary(db: Db, userId: string, enabled: boolean) {
  if (!enabled) return { unreadCount: 0, items: [] };
  const unread = `FROM notifications n
       LEFT JOIN notification_states ns ON ns.notification_id = n.id AND ns.user_id = $1
      WHERE n.resolved_at IS NULL AND ns.read_at IS NULL AND ns.dismissed_at IS NULL`;
  const [count, list] = await Promise.all([
    db.query<{ n: string }>(`SELECT count(*) AS n ${unread}`, [userId]),
    db.query(
      `SELECT n.id, n.type, n.severity, n.title, n.message, n.ref_type, n.ref_id, n.created_at ${unread}
        ORDER BY n.created_at DESC, n.id DESC LIMIT ${NOTIFICATION_LIMIT}`,
      [userId],
    ),
  ]);
  return {
    unreadCount: num(count.rows[0]?.n),
    items: list.rows.map((r) => ({
      id: r.id as string,
      type: r.type as string,
      severity: r.severity as string | null,
      title: r.title as string,
      message: r.message as string,
      refType: r.ref_type as string | null,
      refId: r.ref_id as string | null,
      createdAt: r.created_at as Date,
    })),
  };
}

export async function getDashboard(db: Db, userId: string) {
  const { tz, has } = await resolveContext(db);
  const [
    kpi,
    byCategory,
    assignedAvailable,
    byDepartment,
    purchasesPerMonth,
    assignmentsPerMonth,
    conditions,
    assets,
    assignments,
    returns,
    employees,
    notifications,
  ] = await Promise.all([
    kpis(db, tz, has),
    assetsByCategory(db),
    assignedVsAvailable(db),
    assetsByDepartment(db),
    monthlyPurchases(db, tz, has.purchases),
    assignmentTrends(db, tz, has),
    conditionBreakdown(db),
    recentAssets(db),
    recentAssignments(db, has.assignments),
    recentReturns(db, has.returns),
    recentEmployees(db),
    notificationSummary(db, userId, has.notifications),
  ]);
  return {
    generatedAt: new Date().toISOString(),
    timezone: tz,
    kpis: kpi,
    charts: {
      assetsByCategory: byCategory,
      assignedVsAvailable: assignedAvailable,
      assetsByDepartment: byDepartment,
      monthlyPurchases: purchasesPerMonth,
      assignmentTrends: assignmentsPerMonth,
      conditionBreakdown: conditions,
    },
    recent: { assets, assignments, returns, employees },
    notifications,
  };
}
