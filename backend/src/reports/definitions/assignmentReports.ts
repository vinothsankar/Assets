import { z } from 'zod';
import type { Db, ReportDefinition } from '../types.js';
import { countBy, isoDate, uuid, Where } from './common.js';
import { sqlRows } from './sql.js';

const D = (col: string) => `to_char(${col}, 'YYYY-MM-DD')`;

// ---------------------------------------------------------------- Assigned Assets

const assignedFilter = z.object({
  categoryId: uuid.optional(),
  departmentId: uuid.optional(),
  employeeId: uuid.optional(),
});

const OPEN_ASSIGNMENT_COLUMNS = [
  { header: 'Employee Code', key: 'employee_code', type: 'text' },
  { header: 'Employee', key: 'employee', type: 'text' },
  { header: 'Department', key: 'department', type: 'text' },
  { header: 'Employee Status', key: 'employee_status', type: 'text' },
  { header: 'Asset Tag', key: 'asset_tag', type: 'text' },
  { header: 'Category', key: 'category', type: 'text' },
  { header: 'Asset', key: 'name', type: 'text' },
  { header: 'Serial Number', key: 'serial_number', type: 'text' },
  { header: 'Assigned On', key: 'assigned_on', type: 'date' },
] as const;

function openAssignmentQuery(
  db: Db,
  f: z.infer<typeof assignedFilter>,
  opts: { limit?: number },
  orderBy: string,
) {
  const w = new Where()
    .raw(`a.status = 'assigned'`)
    .add('a.category_id = ?', f.categoryId)
    .add('e.department_id = ?', f.departmentId)
    .add('e.id = ?', f.employeeId);
  return sqlRows(
    db,
    `SELECT e.employee_code, e.full_name AS employee, d.name AS department, e.status AS employee_status,
            a.asset_tag, c.name AS category, a.name, a.serial_number, ${D('g.assignment_date')} AS assigned_on
       FROM assets a
       JOIN asset_categories c ON c.id = a.category_id
       JOIN employees e ON e.id = a.assigned_employee_id
       JOIN departments d ON d.id = e.department_id
       LEFT JOIN asset_assignments g ON g.asset_id = a.id AND g.returned_at IS NULL
       ${w.sql}
       ORDER BY ${orderBy}`,
    w.params,
    opts,
  );
}

export const assignedAssets: ReportDefinition<z.infer<typeof assignedFilter>> = {
  key: 'assigned-assets',
  title: 'Assigned Assets',
  permission: 'reports.view',
  filterSchema: assignedFilter,
  columns: [...OPEN_ASSIGNMENT_COLUMNS],
  query: (db, f, opts) => openAssignmentQuery(db, f, opts, 'a.asset_tag'),
  summary: (rows) => [
    { label: 'Total assigned', value: rows.length },
    ...[...countBy(rows, 'category').entries()].sort().map(([c, n]) => ({ label: c, value: n })),
  ],
};

// ---------------------------------------------------------------- Employee-wise Asset

const employeeWiseFilter = assignedFilter.extend({
  employeeStatus: z.enum(['active', 'inactive', 'resigned']).optional(),
});

export const employeeWiseAssets: ReportDefinition<z.infer<typeof employeeWiseFilter>> = {
  key: 'employee-wise-assets',
  title: 'Employee-wise Asset',
  permission: 'reports.view',
  filterSchema: employeeWiseFilter,
  columns: [...OPEN_ASSIGNMENT_COLUMNS],
  query(db, f, opts) {
    const w = new Where()
      .raw(`a.status = 'assigned'`)
      .add('a.category_id = ?', f.categoryId)
      .add('e.department_id = ?', f.departmentId)
      .add('e.id = ?', f.employeeId)
      .add('e.status = ?', f.employeeStatus);
    return sqlRows(
      db,
      `SELECT e.employee_code, e.full_name AS employee, d.name AS department, e.status AS employee_status,
              a.asset_tag, c.name AS category, a.name, a.serial_number, ${D('g.assignment_date')} AS assigned_on
         FROM assets a
         JOIN asset_categories c ON c.id = a.category_id
         JOIN employees e ON e.id = a.assigned_employee_id
         JOIN departments d ON d.id = e.department_id
         LEFT JOIN asset_assignments g ON g.asset_id = a.id AND g.returned_at IS NULL
         ${w.sql}
         ORDER BY e.full_name, e.employee_code, a.asset_tag`,
      w.params,
      opts,
    );
  },
  summary(rows) {
    const byEmp = countBy(rows, 'employee');
    return [
      { label: 'Employees holding assets', value: byEmp.size },
      { label: 'Total assets held', value: rows.length },
      ...[...byEmp.entries()].sort().map(([e, n]) => ({ label: e, value: n })),
    ];
  },
};

// ---------------------------------------------------------------- Asset Assignment History

const assignmentHistoryFilter = z.object({
  categoryId: uuid.optional(),
  departmentId: uuid.optional(),
  employeeId: uuid.optional(),
  assetId: uuid.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
});

export const assetAssignmentHistory: ReportDefinition<z.infer<typeof assignmentHistoryFilter>> = {
  key: 'asset-assignment-history',
  title: 'Asset Assignment History',
  permission: 'reports.view',
  filterSchema: assignmentHistoryFilter,
  columns: [
    { header: 'Assigned On', key: 'assigned_on', type: 'date' },
    { header: 'Asset Tag', key: 'asset_tag', type: 'text' },
    { header: 'Category', key: 'category', type: 'text' },
    { header: 'Asset', key: 'name', type: 'text' },
    { header: 'Employee Code', key: 'employee_code', type: 'text' },
    { header: 'Employee', key: 'employee', type: 'text' },
    { header: 'Department', key: 'department', type: 'text' },
    { header: 'Assigned By', key: 'assigned_by', type: 'text' },
    { header: 'Condition', key: 'condition', type: 'text' },
    { header: 'Returned On', key: 'returned_on', type: 'date' },
    { header: 'State', key: 'state', type: 'text' },
  ],
  query(db, f, opts) {
    const w = new Where()
      .add('a.category_id = ?', f.categoryId)
      .add('e.department_id = ?', f.departmentId)
      .add('g.employee_id = ?', f.employeeId)
      .add('g.asset_id = ?', f.assetId)
      .add('g.assignment_date >= ?::date', f.from)
      .add('g.assignment_date <= ?::date', f.to);
    return sqlRows(
      db,
      `SELECT ${D('g.assignment_date')} AS assigned_on, a.asset_tag, c.name AS category, a.name,
              e.employee_code, e.full_name AS employee, d.name AS department, u.full_name AS assigned_by,
              g.condition_at_assignment AS condition, ${D('g.returned_at')} AS returned_on,
              CASE WHEN g.returned_at IS NULL THEN 'Open' ELSE 'Returned' END AS state
         FROM asset_assignments g
         JOIN assets a ON a.id = g.asset_id
         JOIN asset_categories c ON c.id = a.category_id
         JOIN employees e ON e.id = g.employee_id
         JOIN departments d ON d.id = e.department_id
         JOIN users u ON u.id = g.assigned_by
         ${w.sql}
         ORDER BY g.assigned_at DESC, a.asset_tag`,
      w.params,
      opts,
    );
  },
  summary: (rows) => [
    { label: 'Total assignments', value: rows.length },
    { label: 'Still open', value: rows.filter((r) => r.state === 'Open').length },
  ],
};

// ---------------------------------------------------------------- Asset Return History

const returnHistoryFilter = z.object({
  categoryId: uuid.optional(),
  departmentId: uuid.optional(),
  employeeId: uuid.optional(),
  condition: z.enum(['new', 'good', 'fair', 'damaged', 'lost']).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
});

export const assetReturnHistory: ReportDefinition<z.infer<typeof returnHistoryFilter>> = {
  key: 'asset-return-history',
  title: 'Asset Return History',
  permission: 'reports.view',
  filterSchema: returnHistoryFilter,
  columns: [
    { header: 'Returned On', key: 'returned_on', type: 'date' },
    { header: 'Asset Tag', key: 'asset_tag', type: 'text' },
    { header: 'Category', key: 'category', type: 'text' },
    { header: 'Asset', key: 'name', type: 'text' },
    { header: 'Employee Code', key: 'employee_code', type: 'text' },
    { header: 'Employee', key: 'employee', type: 'text' },
    { header: 'Department', key: 'department', type: 'text' },
    { header: 'Received By', key: 'received_by', type: 'text' },
    { header: 'Condition at Return', key: 'condition', type: 'text' },
    { header: 'Resulting Status', key: 'resulting_status', type: 'text' },
    { header: 'Missing Accessories', key: 'missing_accessories', type: 'text' },
    { header: 'Damage Details', key: 'damage_details', type: 'text' },
  ],
  query(db, f, opts) {
    const w = new Where()
      .add('a.category_id = ?', f.categoryId)
      .add('e.department_id = ?', f.departmentId)
      .add('r.employee_id = ?', f.employeeId)
      .add('r.condition_at_return = ?', f.condition)
      .add('r.returned_on >= ?::date', f.from)
      .add('r.returned_on <= ?::date', f.to);
    return sqlRows(
      db,
      `SELECT ${D('r.returned_on')} AS returned_on, a.asset_tag, c.name AS category, a.name,
              e.employee_code, e.full_name AS employee, d.name AS department, u.full_name AS received_by,
              r.condition_at_return AS condition, r.resulting_status, r.missing_accessories, r.damage_details
         FROM asset_returns r
         JOIN assets a ON a.id = r.asset_id
         JOIN asset_categories c ON c.id = a.category_id
         JOIN employees e ON e.id = r.employee_id
         JOIN departments d ON d.id = e.department_id
         JOIN users u ON u.id = r.received_by
         ${w.sql}
         ORDER BY r.returned_at DESC, a.asset_tag`,
      w.params,
      opts,
    );
  },
  summary(rows) {
    return [
      { label: 'Total returns', value: rows.length },
      ...[...countBy(rows, 'condition').entries()].sort().map(([c, n]) => ({ label: `Condition: ${c}`, value: n })),
    ];
  },
};

// ---------------------------------------------------------------- Asset Reassignment History

const reassignmentFilter = z.object({
  categoryId: uuid.optional(),
  /** Matches either the previous or the new holder. */
  employeeId: uuid.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
});

export const assetReassignmentHistory: ReportDefinition<z.infer<typeof reassignmentFilter>> = {
  key: 'asset-reassignment-history',
  title: 'Asset Reassignment History',
  permission: 'reports.view',
  filterSchema: reassignmentFilter,
  columns: [
    { header: 'Reassigned On', key: 'reassigned_on', type: 'date' },
    { header: 'Asset Tag', key: 'asset_tag', type: 'text' },
    { header: 'Category', key: 'category', type: 'text' },
    { header: 'Asset', key: 'name', type: 'text' },
    { header: 'From Employee', key: 'from_employee', type: 'text' },
    { header: 'To Employee', key: 'to_employee', type: 'text' },
    { header: 'Reassigned By', key: 'assigned_by', type: 'text' },
    { header: 'Remarks', key: 'remarks', type: 'text' },
  ],
  query(db, f, opts) {
    const w = new Where()
      .raw('g.reassigned_from_assignment_id IS NOT NULL')
      .add('a.category_id = ?', f.categoryId)
      .add('(g.employee_id = ? OR p.employee_id = ?)', f.employeeId)
      .add('g.assignment_date >= ?::date', f.from)
      .add('g.assignment_date <= ?::date', f.to);
    return sqlRows(
      db,
      `SELECT ${D('g.assignment_date')} AS reassigned_on, a.asset_tag, c.name AS category, a.name,
              pe.full_name AS from_employee, e.full_name AS to_employee, u.full_name AS assigned_by, g.remarks
         FROM asset_assignments g
         JOIN asset_assignments p ON p.id = g.reassigned_from_assignment_id
         JOIN employees pe ON pe.id = p.employee_id
         JOIN employees e ON e.id = g.employee_id
         JOIN assets a ON a.id = g.asset_id
         JOIN asset_categories c ON c.id = a.category_id
         JOIN users u ON u.id = g.assigned_by
         ${w.sql}
         ORDER BY g.assigned_at DESC, a.asset_tag`,
      w.params,
      opts,
    );
  },
  summary: (rows) => [{ label: 'Total reassignments', value: rows.length }],
};

// ---------------------------------------------------------------- Employee Exit / Pending Asset Return

const exitFilter = z.object({
  departmentId: uuid.optional(),
  employeeId: uuid.optional(),
  categoryId: uuid.optional(),
});

export const employeeExitPendingReturns: ReportDefinition<z.infer<typeof exitFilter>> = {
  key: 'employee-exit-pending-returns',
  title: 'Employee Exit / Pending Asset Return',
  permission: 'reports.view',
  filterSchema: exitFilter,
  columns: [
    { header: 'Employee Code', key: 'employee_code', type: 'text' },
    { header: 'Employee', key: 'employee', type: 'text' },
    { header: 'Department', key: 'department', type: 'text' },
    { header: 'Employee Status', key: 'employee_status', type: 'text' },
    { header: 'Exit Date', key: 'exit_date', type: 'date' },
    { header: 'Asset Tag', key: 'asset_tag', type: 'text' },
    { header: 'Category', key: 'category', type: 'text' },
    { header: 'Asset', key: 'name', type: 'text' },
    { header: 'Assigned On', key: 'assigned_on', type: 'date' },
    { header: 'Return Flag', key: 'exit_flag', type: 'text' },
    { header: 'Days Since Exit', key: 'days_since_exit', type: 'int' },
  ],
  query(db, f, opts) {
    const w = new Where()
      .raw('g.returned_at IS NULL')
      .raw(`(e.status <> 'active' OR g.exit_flag = 'return_pending')`)
      .add('e.department_id = ?', f.departmentId)
      .add('e.id = ?', f.employeeId)
      .add('a.category_id = ?', f.categoryId);
    return sqlRows(
      db,
      `SELECT e.employee_code, e.full_name AS employee, d.name AS department, e.status AS employee_status,
              ${D('e.exit_date')} AS exit_date, a.asset_tag, c.name AS category, a.name,
              ${D('g.assignment_date')} AS assigned_on, g.exit_flag,
              CASE WHEN e.exit_date IS NULL THEN NULL ELSE (current_date - e.exit_date) END AS days_since_exit
         FROM asset_assignments g
         JOIN employees e ON e.id = g.employee_id
         JOIN departments d ON d.id = e.department_id
         JOIN assets a ON a.id = g.asset_id
         JOIN asset_categories c ON c.id = a.category_id
         ${w.sql}
         ORDER BY e.exit_date NULLS LAST, e.full_name, a.asset_tag`,
      w.params,
      opts,
    );
  },
  summary(rows) {
    return [
      { label: 'Employees with pending returns', value: countBy(rows, 'employee_code').size },
      { label: 'Assets pending return', value: rows.length },
    ];
  },
};
