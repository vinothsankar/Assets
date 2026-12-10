import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import { recordAudit } from '../../core/audit.js';
import { AppError } from '../../core/errors.js';
import { paginationShape, parsePagination, parseSort, toPage } from '../../core/pagination.js';
import { zodFields } from '../../core/validate.js';
import { withTx, type Tx } from '../../db/tx.js';
import { requirePermission } from '../../middleware/requirePermission.js';
import { appPool } from '../../middleware/session.js';
import { resolveExitAssignments } from './exit.js';
import {
  dateStr,
  EMPLOYEE_STATUSES,
  employeeCreateSchema,
  employeeFieldShape,
  employeeStatusSchema,
  optText,
  uuid,
} from './validation.js';
import { employeePhotoHandler, singleFileUpload } from '../documents/routes.js';

const router = Router();

// ---------- validation (422 with per-field reasons, requirement 2.2) ----------

const STATUSES = EMPLOYEE_STATUSES;
const statusSchema = employeeStatusSchema;
const fieldShape = employeeFieldShape;

const createBody = employeeCreateSchema;
const updateBody = z
  .object({
    ...fieldShape,
    version: z.number('Version is required').int().min(1, 'Version is invalid'),
  })
  .partial()
  .required({ version: true });
const statusBody = z.object({
  status: statusSchema,
  exitDate: dateStr('Exit date').nullish(),
  reason: optText('Reason', 500),
  version: z.number('Version is required').int().min(1, 'Version is invalid'),
  resolutions: z
    .array(
      z.object({
        assignmentId: uuid('Assignment'),
        action: z.enum(['returned', 'return_pending', 'lost'], 'Action must be returned, return_pending or lost'),
        reason: z.string('Reason must be text').nullish(),
      }),
    )
    .max(500)
    .default([]),
  /** Legacy alias of 
esolutions with action return_pending only. */
  dispositions: z
    .array(
      z.object({
        assignmentId: uuid('Assignment'),
        action: z.enum(['return_pending'], 'Only return_pending is supported'),
      }),
    )
    .max(500)
    .default([]),
});
const idParams = z.object({ id: uuid('Employee id') });
const listQuery = z.object({
  ...paginationShape,
  q: z.string().trim().max(100).optional(),
  departmentId: z.string().uuid('Department filter is invalid').optional(),
  locationId: z.string().uuid('Location filter is invalid').optional(),
  status: z.enum(STATUSES).optional(),
  sort: z.string().optional(),
});

/** Like `validate`, but reports body problems as 422 (requirement 2.2). Params/query stay 400. */
function check(schemas: { params?: z.ZodType; query?: z.ZodType; body?: z.ZodType }): RequestHandler {
  return (req, _res, next) => {
    const parsed: Record<string, unknown> = {};
    for (const part of ['params', 'query', 'body'] as const) {
      const schema = schemas[part];
      if (!schema) continue;
      const r = schema.safeParse(req[part] ?? {});
      if (!r.success) {
        const fields = zodFields(r.error, part);
        next(
          part === 'body'
            ? AppError.unprocessable('VALIDATION_ERROR', 'Validation failed', { fields })
            : AppError.validation(fields),
        );
        return;
      }
      parsed[part] = r.data;
    }
    for (const [part, value] of Object.entries(parsed)) {
      Object.defineProperty(req, part, { value, writable: true, configurable: true, enumerable: true });
    }
    next();
  };
}

const unprocessable = (fields: Record<string, string>) =>
  AppError.unprocessable('VALIDATION_ERROR', 'Validation failed', { fields });

// ---------- persistence helpers ----------

interface EmployeeRow {
  id: string;
  employee_code: string;
  full_name: string;
  work_email: string;
  department_id: string;
  department_name: string;
  designation: string | null;
  location_id: string | null;
  location_name: string | null;
  joining_date: string | null;
  contact_number: string | null;
  status: string;
  exit_date: string | null;
  status_reason: string | null;
  profile_photo_file_id: string | null;
  remarks: string | null;
  created_at: Date;
  updated_at: Date;
  version: number;
}

const SELECT = `SELECT e.id, e.employee_code, e.full_name, e.work_email, e.department_id, d.name AS department_name,
       e.designation, e.location_id, l.name AS location_name,
       to_char(e.joining_date, 'YYYY-MM-DD') AS joining_date, e.contact_number, e.status,
       to_char(e.exit_date, 'YYYY-MM-DD') AS exit_date, e.status_reason, e.profile_photo_file_id,
       e.remarks, e.created_at, e.updated_at, e.version
  FROM employees e
  JOIN departments d ON d.id = e.department_id
  LEFT JOIN asset_locations l ON l.id = e.location_id`;

function toDto(r: EmployeeRow) {
  return {
    id: r.id,
    employeeCode: r.employee_code,
    fullName: r.full_name,
    workEmail: r.work_email,
    departmentId: r.department_id,
    department: r.department_name,
    designation: r.designation,
    locationId: r.location_id,
    location: r.location_name,
    joiningDate: r.joining_date,
    contactNumber: r.contact_number,
    status: r.status,
    exitDate: r.exit_date,
    statusReason: r.status_reason,
    hasProfilePhoto: r.profile_photo_file_id !== null,
    remarks: r.remarks,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    version: r.version,
  };
}

const snapshot = (r: EmployeeRow) => {
  const { id: _id, createdAt: _c, updatedAt: _u, ...rest } = toDto(r);
  return rest;
};

const auditFields = (req: Request) => ({
  userId: req.auth!.user.id,
  userEmail: req.auth!.user.email,
  ip: req.ip ?? null,
  userAgent: req.get('user-agent')?.slice(0, 500) ?? null,
  requestId: String(req.id),
});

async function getEmployee(tx: Pick<Tx, 'query'>, id: string, lock = false): Promise<EmployeeRow> {
  const { rows } = await tx.query<EmployeeRow>(`${SELECT} WHERE e.id = $1${lock ? ' FOR UPDATE OF e' : ''}`, [id]);
  if (!rows[0]) throw AppError.notFound('EMPLOYEE_NOT_FOUND', 'Employee not found');
  return rows[0];
}

async function assertReferences(tx: Tx, f: { departmentId?: string; locationId?: string | null }) {
  const errors: Record<string, string> = {};
  if (f.departmentId) {
    const { rows } = await tx.query('SELECT 1 FROM departments WHERE id = $1', [f.departmentId]);
    if (!rows.length) errors.departmentId = 'Department does not exist';
  }
  if (f.locationId) {
    const { rows } = await tx.query('SELECT 1 FROM asset_locations WHERE id = $1', [f.locationId]);
    if (!rows.length) errors.locationId = 'Office location does not exist';
  }
  if (Object.keys(errors).length) throw unprocessable(errors);
}

async function assertUnique(tx: Tx, f: { code?: string; email?: string }, exceptId?: string) {
  const errors: Record<string, string> = {};
  if (f.code !== undefined) {
    const { rows } = await tx.query(
      'SELECT 1 FROM employees WHERE lower(employee_code) = lower($1) AND ($2::uuid IS NULL OR id <> $2)',
      [f.code, exceptId ?? null],
    );
    if (rows.length) errors.employeeCode = 'An employee with this code already exists';
  }
  if (f.email !== undefined) {
    const { rows } = await tx.query(
      'SELECT 1 FROM employees WHERE lower(work_email) = lower($1) AND ($2::uuid IS NULL OR id <> $2)',
      [f.email, exceptId ?? null],
    );
    if (rows.length) errors.workEmail = 'An employee with this work email already exists';
  }
  if (Object.keys(errors).length) {
    throw AppError.conflict('DUPLICATE_VALUE', 'An employee with the same code or work email already exists', {
      fields: errors,
    });
  }
}

function assertDates(joining: string | null, exit: string | null, status: string) {
  const errors: Record<string, string> = {};
  if (exit && status === 'active') errors.exitDate = 'Exit date requires status Inactive or Resigned';
  else if (exit && joining && exit < joining) errors.exitDate = 'Exit date cannot be earlier than the joining date';
  if (Object.keys(errors).length) throw unprocessable(errors);
}

const versionConflict = () =>
  AppError.conflict('VERSION_CONFLICT', 'The employee was changed by someone else. Reload and try again.');

/** asset_assignments arrives with a later migration; until then lists are empty. */
async function assignmentsTableExists(q: Pick<Tx, 'query'> | { query: Tx['query'] }): Promise<boolean> {
  const { rows } = await q.query<{ ok: boolean }>(`SELECT to_regclass('public.asset_assignments') IS NOT NULL AS ok`);
  return rows[0]!.ok;
}

// ---------- routes ----------

const SORTS = {
  fullName: 'lower(e.full_name)',
  employeeCode: 'lower(e.employee_code)',
  department: 'lower(d.name)',
  location: 'lower(l.name)',
  status: 'e.status',
  joiningDate: 'e.joining_date',
  updatedAt: 'e.updated_at',
};

router.get('/', requirePermission('employees.view'), check({ query: listQuery }), async (req, res, next) => {
  try {
    const q = req.query as unknown as z.infer<typeof listQuery>;
    const p = parsePagination(q);
    const sort = parseSort(q.sort, SORTS, { field: 'fullName' }, 'e.id');
    const where: string[] = [];
    const params: unknown[] = [];
    if (q.q) {
      params.push(`%${q.q.replace(/[\\%_]/g, '\\$&')}%`);
      where.push(`(e.full_name ILIKE $${params.length} OR e.employee_code ILIKE $${params.length})`);
    }
    if (q.departmentId) {
      params.push(q.departmentId);
      where.push(`e.department_id = $${params.length}`);
    }
    if (q.locationId) {
      params.push(q.locationId);
      where.push(`e.location_id = $${params.length}`);
    }
    if (q.status) {
      params.push(q.status);
      where.push(`e.status = $${params.length}`);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const pool = appPool(req);
    const total = await pool.query<{ n: string }>(`SELECT count(*) AS n FROM employees e ${clause}`, params);
    const { rows } = await pool.query<EmployeeRow>(
      `${SELECT} ${clause} ORDER BY ${sort.orderBy} LIMIT ${p.limit} OFFSET ${p.offset}`,
      params,
    );
    res.json(toPage(rows.map(toDto), p, Number(total.rows[0]!.n)));
  } catch (err) {
    next(err);
  }
});

router.get('/:id', requirePermission('employees.view'), check({ params: idParams }), async (req, res, next) => {
  try {
    const row = await getEmployee(appPool(req), req.params.id as string);
    res.json(toDto(row));
  } catch (err) {
    next(err);
  }
});

router.post('/', requirePermission('employees.create'), check({ body: createBody }), async (req, res, next) => {
  try {
    const b = req.body as z.infer<typeof createBody>;
    assertDates(b.joiningDate, b.exitDate ?? null, b.status);
    const created = await withTx(appPool(req), async (tx) => {
      await assertReferences(tx, { departmentId: b.departmentId, locationId: b.locationId });
      await assertUnique(tx, { code: b.employeeCode, email: b.workEmail });
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO employees (employee_code, full_name, work_email, department_id, designation, location_id,
           joining_date, contact_number, status, exit_date, remarks, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
        [
          b.employeeCode, b.fullName, b.workEmail, b.departmentId, b.designation, b.locationId,
          b.joiningDate, b.contactNumber, b.status, b.exitDate ?? null, b.remarks, req.auth!.user.id,
        ],
      );
      const row = await getEmployee(tx, ins.rows[0]!.id);
      await recordAudit(tx, {
        ...auditFields(req),
        action: 'employee.create',
        recordType: 'employee',
        recordId: row.id,
        newValue: snapshot(row),
      });
      return row;
    });
    res.status(201).json(toDto(created));
  } catch (err) {
    next(err);
  }
});

router.patch(
  '/:id',
  requirePermission('employees.update'),
  check({ params: idParams, body: updateBody }),
  async (req, res, next) => {
    try {
      const id = req.params.id as string;
      const b = req.body as z.infer<typeof updateBody>;
      const updated = await withTx(appPool(req), async (tx) => {
        const before = await getEmployee(tx, id, true);
        if (before.version !== b.version) throw versionConflict();
        const has = <K extends keyof typeof b>(k: K) => b[k] !== undefined;
        assertDates(
          b.joiningDate ?? before.joining_date,
          has('exitDate') ? (b.exitDate ?? null) : before.exit_date,
          before.status,
        );
        await assertReferences(tx, {
          departmentId: b.departmentId !== before.department_id ? b.departmentId : undefined,
          locationId: b.locationId !== before.location_id ? b.locationId : undefined,
        });
        await assertUnique(
          tx,
          {
            code:
              b.employeeCode !== undefined && b.employeeCode.toLowerCase() !== before.employee_code.toLowerCase()
                ? b.employeeCode
                : undefined,
            email:
              b.workEmail !== undefined && b.workEmail.toLowerCase() !== before.work_email.toLowerCase()
                ? b.workEmail
                : undefined,
          },
          id,
        );
        await tx.query(
          `UPDATE employees SET
             employee_code = COALESCE($2, employee_code), full_name = COALESCE($3, full_name),
             work_email = COALESCE($4, work_email), department_id = COALESCE($5, department_id),
             designation = COALESCE($6, designation), location_id = COALESCE($7, location_id),
             joining_date = COALESCE($8::date, joining_date),
             contact_number = CASE WHEN $9::boolean THEN $10 ELSE contact_number END,
             remarks = CASE WHEN $11::boolean THEN $12 ELSE remarks END,
             exit_date = CASE WHEN $13::boolean THEN $14::date ELSE exit_date END,
             version = version + 1
           WHERE id = $1`,
          [
            id, b.employeeCode ?? null, b.fullName ?? null, b.workEmail ?? null, b.departmentId ?? null,
            b.designation ?? null, b.locationId ?? null, b.joiningDate ?? null,
            has('contactNumber'), b.contactNumber ?? null,
            has('remarks'), b.remarks ?? null,
            has('exitDate'), b.exitDate ?? null,
          ],
        );
        const after = await getEmployee(tx, id);
        await recordAudit(tx, {
          ...auditFields(req),
          action: 'employee.update',
          recordType: 'employee',
          recordId: id,
          previousValue: snapshot(before),
          newValue: snapshot(after),
        });
        return after;
      });
      res.json(toDto(updated));
    } catch (err) {
      next(err);
    }
  },
);

/** Activate, deactivate (inactive) or resign an employee. The record is always kept. */
const statusHandler: RequestHandler = async (req, res, next) => {
  try {
    const id = req.params.id as string;
    const b = req.body as z.infer<typeof statusBody>;
    const updated = await withTx(appPool(req), async (tx) => {
      const before = await getEmployee(tx, id, true);
      if (before.version !== b.version) throw versionConflict();
      const exitDate = b.status === 'active' ? null : (b.exitDate ?? before.exit_date);
      assertDates(before.joining_date, exitDate, b.status);
      if (b.status !== 'active' && (await assignmentsTableExists(tx))) {
        await resolveExitAssignments(tx, { ...auditFields(req) }, id, [...b.resolutions, ...b.dispositions]);
      }
      await tx.query(
        `UPDATE employees SET status = $2, exit_date = $3::date, status_reason = $4, version = version + 1
          WHERE id = $1`,
        [id, b.status, exitDate, b.status === 'active' ? null : b.reason],
      );
      const after = await getEmployee(tx, id);
      await recordAudit(tx, {
        ...auditFields(req),
        action: `employee.status.${b.status}`,
        recordType: 'employee',
        recordId: id,
        previousValue: snapshot(before),
        newValue: snapshot(after),
        remarks: b.reason,
      });
      return after;
    });
    res.json(toDto(updated));
  } catch (err) {
    next(err);
  }
};
const statusGuards = [requirePermission('employees.status'), check({ params: idParams, body: statusBody })];
router.post('/:id/status', ...statusGuards, statusHandler);
router.patch('/:id/status', ...statusGuards, statusHandler);
// Employees are never deleted (requirement 2.9).
router.delete('/:id', requirePermission('employees.status'), (_req, _res, next) => {
  next(
    AppError.conflict(
      'EMPLOYEE_DELETE_NOT_ALLOWED',
      'Employees cannot be deleted. Set the status to Inactive or Resigned instead.',
    ),
  );
});

// ---------- assignment views (empty until asset_assignments exists) ----------

interface AssignmentRow {
  id: string;
  asset_id: string;
  asset_tag: string;
  asset_name: string;
  assignment_date: string;
  assigned_at: Date;
  returned_at: Date | null;
  condition_at_assignment: string;
  exit_flag: string | null;
  exit_flag_at: Date | null;
  remarks: string | null;
}

const toAssignmentDto = (r: AssignmentRow) => ({
  id: r.id,
  assetId: r.asset_id,
  assetTag: r.asset_tag,
  assetName: r.asset_name,
  assignmentDate: r.assignment_date,
  assignedAt: r.assigned_at,
  returnedAt: r.returned_at,
  conditionAtAssignment: r.condition_at_assignment,
  exitFlag: r.exit_flag,
  exitFlagAt: r.exit_flag_at,
  remarks: r.remarks,
});

async function listAssignments(req: Request, openOnly: boolean) {
  const pool = appPool(req);
  const id = req.params.id as string;
  await getEmployee(pool, id);
  if (!(await assignmentsTableExists(pool))) return [];
  const { rows } = await pool.query<AssignmentRow>(
    `SELECT a.id, a.asset_id, s.asset_tag, s.name AS asset_name,
            to_char(a.assignment_date, 'YYYY-MM-DD') AS assignment_date, a.assigned_at, a.returned_at,
            a.condition_at_assignment, a.exit_flag, a.exit_flag_at, a.remarks
       FROM asset_assignments a JOIN assets s ON s.id = a.asset_id
      WHERE a.employee_id = $1 ${openOnly ? 'AND a.returned_at IS NULL' : ''}
      ORDER BY a.assigned_at DESC, a.id DESC`,
    [id],
  );
  return rows.map(toAssignmentDto);
}

/** Assets currently held by the employee (open assignments), with their exit flag. */
router.get('/:id/assets', requirePermission('employees.view'), check({ params: idParams }), async (req, res, next) => {
  try {
    res.json({ data: await listAssignments(req, true) });
  } catch (err) {
    next(err);
  }
});

/** Every assignment, open and closed, newest first. */
router.get(
  '/:id/assignments',
  requirePermission('employees.view'),
  check({ params: idParams }),
  async (req, res, next) => {
    try {
      res.json({ data: await listAssignments(req, false) });
    } catch (err) {
      next(err);
    }
  },
);

// ---------- profile photo (PNG or JPG, 2 MB; storage and validation live in the documents module) ----------

router.post(
  '/:id/photo',
  requirePermission('employees.update'),
  check({ params: idParams }),
  singleFileUpload('photo'),
  employeePhotoHandler,
);
export default router;
