import { z } from 'zod';
import type { ReportDefinition } from '../types.js';
import { ASSET_STATUSES, countBy, isoDate, uuid, Where } from './common.js';
import { sqlRows } from './sql.js';

const D = (col: string) => `to_char(${col}, 'YYYY-MM-DD')`;
const status = z.enum(ASSET_STATUSES);

// ---------------------------------------------------------------- Category-wise Asset

const categoryFilter = z.object({ categoryId: uuid.optional(), status: status.optional() });

/** One row per category. Retired assets are counted unless a status filter narrows the count. */
export const categoryWiseAssets: ReportDefinition<z.infer<typeof categoryFilter>> = {
  key: 'category-wise-assets',
  title: 'Category-wise Asset',
  permission: 'reports.view',
  filterSchema: categoryFilter,
  columns: [
    { header: 'Category', key: 'category', type: 'text' },
    { header: 'Total', key: 'total', type: 'int' },
    ...ASSET_STATUSES.map((s) => ({
      header: s
        .split('_')
        .map((p) => p[0]!.toUpperCase() + p.slice(1))
        .join(' '),
      key: s,
      type: 'int' as const,
    })),
  ],
  query(db, f, opts) {
    const params: unknown[] = [];
    let join = '';
    if (f.status) {
      params.push(f.status);
      join = ` AND a.status = $${params.length}`;
    }
    const w = new Where();
    w.params.push(...params);
    if (f.categoryId) {
      w.params.push(f.categoryId);
      w.raw(`c.id = $${w.params.length}`);
    }
    const counts = ASSET_STATUSES.map((s) => `count(a.id) FILTER (WHERE a.status = '${s}')::int AS ${s}`).join(', ');
    return sqlRows(
      db,
      `SELECT c.name AS category, count(a.id)::int AS total, ${counts}
         FROM asset_categories c
         LEFT JOIN assets a ON a.category_id = c.id${join}
         ${w.sql}
         GROUP BY c.id, c.name
         ORDER BY c.name`,
      w.params,
      opts,
    );
  },
  summary: (rows) => [
    { label: 'Categories', value: rows.length },
    { label: 'Total assets', value: rows.reduce((s, r) => s + Number(r.total), 0) },
  ],
};

// ---------------------------------------------------------------- Department-wise Asset

const departmentFilter = z.object({ departmentId: uuid.optional(), categoryId: uuid.optional() });

/** Assets currently assigned, grouped by the holder's department. */
export const departmentWiseAssets: ReportDefinition<z.infer<typeof departmentFilter>> = {
  key: 'department-wise-assets',
  title: 'Department-wise Asset',
  permission: 'reports.view',
  filterSchema: departmentFilter,
  columns: [
    { header: 'Department', key: 'department', type: 'text' },
    { header: 'Active Employees', key: 'employees', type: 'int' },
    { header: 'Assigned Assets', key: 'assets', type: 'int' },
  ],
  query(db, f, opts) {
    const params: unknown[] = [];
    let assetJoin = `a.assigned_employee_id = e.id`;
    if (f.categoryId) {
      params.push(f.categoryId);
      assetJoin += ` AND a.category_id = $${params.length}`;
    }
    const w = new Where();
    w.params.push(...params);
    if (f.departmentId) {
      w.params.push(f.departmentId);
      w.raw(`d.id = $${w.params.length}`);
    }
    return sqlRows(
      db,
      `SELECT d.name AS department,
              count(DISTINCT e.id) FILTER (WHERE e.status = 'active')::int AS employees,
              count(a.id)::int AS assets
         FROM departments d
         LEFT JOIN employees e ON e.department_id = d.id
         LEFT JOIN assets a ON ${assetJoin}
         ${w.sql}
         GROUP BY d.id, d.name
         ORDER BY d.name`,
      w.params,
      opts,
    );
  },
  summary: (rows) => [
    { label: 'Departments', value: rows.length },
    { label: 'Assigned assets', value: rows.reduce((s, r) => s + Number(r.assets), 0) },
  ],
};

// ---------------------------------------------------------------- Warranty Expiry

const warrantyFilter = z.object({
  categoryId: uuid.optional(),
  status: status.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  /** Only warranties that expire within this many days from today (expired ones excluded). */
  expiringWithinDays: z.coerce.number().int().min(0).max(3650).optional(),
});

export const warrantyExpiry: ReportDefinition<z.infer<typeof warrantyFilter>> = {
  key: 'warranty-expiry',
  title: 'Warranty Expiry',
  permission: 'reports.view',
  filterSchema: warrantyFilter,
  columns: [
    { header: 'Asset Tag', key: 'asset_tag', type: 'text' },
    { header: 'Category', key: 'category', type: 'text' },
    { header: 'Asset', key: 'name', type: 'text' },
    { header: 'Status', key: 'status', type: 'text' },
    { header: 'Assigned To', key: 'assigned_to', type: 'text' },
    { header: 'Warranty Start', key: 'warranty_start', type: 'date' },
    { header: 'Warranty Expiry', key: 'warranty_expiry', type: 'date' },
    { header: 'Days Remaining', key: 'days_remaining', type: 'int' },
    { header: 'Warranty State', key: 'warranty_state', type: 'text' },
  ],
  query(db, f, opts) {
    const w = new Where()
      .raw('a.warranty_expiry IS NOT NULL')
      .add('a.category_id = ?', f.categoryId)
      .add('a.status = ?', f.status)
      .add('a.warranty_expiry >= ?::date', f.from)
      .add('a.warranty_expiry <= ?::date', f.to);
    if (f.expiringWithinDays !== undefined) {
      w.raw('a.warranty_expiry >= current_date');
      w.add('a.warranty_expiry <= current_date + (?::int)', f.expiringWithinDays);
    }
    return sqlRows(
      db,
      `SELECT a.asset_tag, c.name AS category, a.name, a.status, e.full_name AS assigned_to,
              ${D('a.warranty_start')} AS warranty_start, ${D('a.warranty_expiry')} AS warranty_expiry,
              (a.warranty_expiry - current_date) AS days_remaining,
              CASE WHEN a.warranty_expiry < current_date THEN 'Expired' ELSE 'In warranty' END AS warranty_state
         FROM assets a
         JOIN asset_categories c ON c.id = a.category_id
         LEFT JOIN employees e ON e.id = a.assigned_employee_id
         ${w.sql}
         ORDER BY a.warranty_expiry, a.asset_tag`,
      w.params,
      opts,
    );
  },
  summary: (rows) => [
    { label: 'Total assets', value: rows.length },
    { label: 'Expired', value: rows.filter((r) => r.warranty_state === 'Expired').length },
  ],
};

// ---------------------------------------------------------------- Damaged and Repair Assets

const damagedFilter = z.object({ categoryId: uuid.optional(), status: status.optional() });

/** Assets whose condition is damaged, that are under repair, or that have an open maintenance case. */
export const damagedAndRepairAssets: ReportDefinition<z.infer<typeof damagedFilter>> = {
  key: 'damaged-repair-assets',
  title: 'Damaged and Repair Assets',
  permission: 'reports.view',
  filterSchema: damagedFilter,
  columns: [
    { header: 'Asset Tag', key: 'asset_tag', type: 'text' },
    { header: 'Category', key: 'category', type: 'text' },
    { header: 'Asset', key: 'name', type: 'text' },
    { header: 'Status', key: 'status', type: 'text' },
    { header: 'Condition', key: 'condition', type: 'text' },
    { header: 'Issue', key: 'issue', type: 'text' },
    { header: 'Repair Opened', key: 'opened_on', type: 'date' },
    { header: 'Repair Vendor', key: 'repair_vendor', type: 'text' },
    { header: 'Outcome', key: 'outcome', type: 'text' },
  ],
  query(db, f, opts) {
    const w = new Where()
      .raw(`(a.condition = 'damaged' OR a.status = 'under_repair' OR m.id IS NOT NULL)`)
      .add('a.category_id = ?', f.categoryId)
      .add('a.status = ?', f.status);
    return sqlRows(
      db,
      `SELECT a.asset_tag, c.name AS category, a.name, a.status, a.condition, m.issue,
              ${D('m.opened_at')} AS opened_on, v.name AS repair_vendor, m.outcome
         FROM assets a
         JOIN asset_categories c ON c.id = a.category_id
         LEFT JOIN LATERAL (
           SELECT * FROM asset_maintenance x WHERE x.asset_id = a.id ORDER BY x.opened_at DESC LIMIT 1
         ) m ON true
         LEFT JOIN vendors v ON v.id = m.repair_vendor_id
         ${w.sql}
         ORDER BY a.asset_tag`,
      w.params,
      opts,
    );
  },
  summary(rows) {
    return [
      { label: 'Total assets', value: rows.length },
      ...[...countBy(rows, 'status').entries()].sort().map(([s, n]) => ({ label: `Status: ${s}`, value: n })),
    ];
  },
};

// ---------------------------------------------------------------- Lost and Retired Assets

const lostRetiredFilter = z.object({
  categoryId: uuid.optional(),
  status: z.enum(['lost', 'retired']).optional(),
});

export const lostAndRetiredAssets: ReportDefinition<z.infer<typeof lostRetiredFilter>> = {
  key: 'lost-retired-assets',
  title: 'Lost and Retired Assets',
  permission: 'reports.view',
  filterSchema: lostRetiredFilter,
  columns: [
    { header: 'Asset Tag', key: 'asset_tag', type: 'text' },
    { header: 'Category', key: 'category', type: 'text' },
    { header: 'Asset', key: 'name', type: 'text' },
    { header: 'Serial Number', key: 'serial_number', type: 'text' },
    { header: 'Status', key: 'status', type: 'text' },
    { header: 'Reason', key: 'status_reason', type: 'text' },
    { header: 'Last Holder', key: 'last_holder', type: 'text' },
    { header: 'Last Updated', key: 'updated_on', type: 'date' },
  ],
  query(db, f, opts) {
    const w = new Where()
      .raw(`a.status IN ('lost', 'retired')`)
      .add('a.category_id = ?', f.categoryId)
      .add('a.status = ?', f.status);
    return sqlRows(
      db,
      `SELECT a.asset_tag, c.name AS category, a.name, a.serial_number, a.status, a.status_reason,
              e.full_name AS last_holder, ${D('a.updated_at')} AS updated_on
         FROM assets a
         JOIN asset_categories c ON c.id = a.category_id
         LEFT JOIN LATERAL (
           SELECT g.employee_id FROM asset_assignments g WHERE g.asset_id = a.id
            ORDER BY g.assigned_at DESC LIMIT 1
         ) lg ON true
         LEFT JOIN employees e ON e.id = lg.employee_id
         ${w.sql}
         ORDER BY a.status, a.asset_tag`,
      w.params,
      opts,
    );
  },
  summary: (rows) => [
    { label: 'Total', value: rows.length },
    ...[...countBy(rows, 'status').entries()].sort().map(([s, n]) => ({ label: s, value: n })),
  ],
};
