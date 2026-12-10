import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { AppError } from '../../core/errors.js';
import { paginationShape, parsePagination, parseSort, toPage } from '../../core/pagination.js';
import { zodFields } from '../../core/validate.js';
import { ASSET_STATUSES } from '../../domain/assetStateMachine.js';
import { requirePermission } from '../../middleware/requirePermission.js';
import { appPool } from '../../middleware/session.js';
import { RETURN_CONDITIONS, returnAsset } from './service.js';

const router = Router();

const isRealDate = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
const dateStr = (label: string) =>
  z.string(`${label} must be a date`).refine(isRealDate, `${label} must be a valid date (YYYY-MM-DD)`);
const optText = (label: string, max: number) =>
  z
    .string(`${label} must be text`)
    .max(max, `${label} must be at most ${max} characters`)
    .nullish()
    .transform((v) => (v && v.trim() ? v.trim() : null));

const returnBody = z.object({
  assignmentId: z.string('Assignment is required').uuid('Assignment is invalid'),
  conditionAtReturn: z.enum(RETURN_CONDITIONS, 'Condition must be new, good, fair, damaged or lost'),
  returnedOn: dateStr('Return date').nullish(),
  accessoriesReturned: optText('Accessories returned', 1000),
  missingAccessories: optText('Missing accessories', 1000),
  damageDetails: z
    .string('Damage details must be text')
    .max(2000, 'Damage details must be at most 2000 characters')
    .nullish(),
  damagedOutcome: z.enum(ASSET_STATUSES, 'Status is invalid').nullish(),
  reason: z.string('Reason must be text').max(500, 'Reason must be at most 500 characters').nullish(),
  remarks: optText('Remarks', 1000),
});

const listQuery = z.object({
  ...paginationShape,
  assetId: z.string().uuid('Asset filter is invalid').optional(),
  employeeId: z.string().uuid('Employee filter is invalid').optional(),
  assignmentId: z.string().uuid('Assignment filter is invalid').optional(),
  condition: z.enum(RETURN_CONDITIONS).optional(),
  resultingStatus: z.enum([...ASSET_STATUSES]).optional(),
  from: dateStr('From date').optional(),
  to: dateStr('To date').optional(),
  q: z.string().trim().max(100).optional(),
  sort: z.string().optional(),
});

/** Body problems are 422 (like employees); query problems stay 400. */
function check(schemas: { query?: z.ZodType; body?: z.ZodType }): RequestHandler {
  return (req, _res, next) => {
    for (const part of ['query', 'body'] as const) {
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
      Object.defineProperty(req, part, { value: r.data, writable: true, configurable: true, enumerable: true });
    }
    next();
  };
}

router.post('/', requirePermission('returns.create'), check({ body: returnBody }), async (req, res, next) => {
  try {
    const b = req.body as z.infer<typeof returnBody>;
    const result = await returnAsset(
      appPool(req),
      {
        userId: req.auth!.user.id,
        userEmail: req.auth!.user.email,
        ip: req.ip ?? null,
        userAgent: req.get('user-agent')?.slice(0, 500) ?? null,
        requestId: String(req.id),
      },
      b,
    );
    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
});

const SORTS = {
  returnedAt: 'r.returned_at',
  returnedOn: 'r.returned_on',
  assetTag: 'lower(a.asset_tag)',
  employee: 'lower(e.full_name)',
  condition: 'r.condition_at_return',
};

router.get('/', requirePermission('returns.view'), check({ query: listQuery }), async (req, res, next) => {
  try {
    const q = req.query as unknown as z.infer<typeof listQuery>;
    const p = parsePagination(q);
    const sort = parseSort(q.sort, SORTS, { field: 'returnedAt', direction: 'desc' }, 'r.id');
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (sql: string, v: unknown) => {
      params.push(v);
      where.push(sql.replaceAll('?', `$${params.length}`));
    };
    if (q.assetId) add('r.asset_id = ?', q.assetId);
    if (q.employeeId) add('r.employee_id = ?', q.employeeId);
    if (q.assignmentId) add('r.assignment_id = ?', q.assignmentId);
    if (q.condition) add('r.condition_at_return = ?', q.condition);
    if (q.resultingStatus) add('r.resulting_status = ?', q.resultingStatus);
    if (q.from) add('r.returned_on >= ?::date', q.from);
    if (q.to) add('r.returned_on <= ?::date', q.to);
    if (q.q) {
      add('(a.asset_tag ILIKE ? OR e.full_name ILIKE ?)', `%${q.q.replace(/[\\%_]/g, '\\$&')}%`);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const from = `FROM asset_returns r
      JOIN assets a ON a.id = r.asset_id
      JOIN employees e ON e.id = r.employee_id
      LEFT JOIN users u ON u.id = r.received_by`;
    const pool = appPool(req);
    const total = await pool.query<{ n: string }>(`SELECT count(*) AS n ${from} ${clause}`, params);
    const { rows } = await pool.query<Record<string, unknown>>(
      `SELECT r.id, r.assignment_id, r.asset_id, a.asset_tag, a.name AS asset_name,
              r.employee_id, e.full_name AS employee_name, to_char(r.returned_on, 'YYYY-MM-DD') AS returned_on,
              r.returned_at, r.received_by, u.full_name AS received_by_name, r.condition_at_return,
              r.resulting_status, r.accessories_returned, r.missing_accessories, r.damage_details, r.remarks,
              r.reassignment_group_id
         ${from} ${clause} ORDER BY ${sort.orderBy} LIMIT ${p.limit} OFFSET ${p.offset}`,
      params,
    );
    res.json(
      toPage(
        rows.map((r) => ({
          id: r.id,
          assignmentId: r.assignment_id,
          assetId: r.asset_id,
          assetTag: r.asset_tag,
          assetName: r.asset_name,
          employeeId: r.employee_id,
          employeeName: r.employee_name,
          returnedOn: r.returned_on,
          returnedAt: r.returned_at,
          receivedBy: r.received_by,
          receivedByName: r.received_by_name,
          conditionAtReturn: r.condition_at_return,
          resultingStatus: r.resulting_status,
          accessoriesReturned: r.accessories_returned,
          missingAccessories: r.missing_accessories,
          damageDetails: r.damage_details,
          remarks: r.remarks,
          reassignmentGroupId: r.reassignment_group_id,
        })),
        p,
        Number(total.rows[0]!.n),
      ),
    );
  } catch (err) {
    next(err);
  }
});

export default router;
