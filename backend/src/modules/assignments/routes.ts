import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { AppError } from '../../core/errors.js';
import { paginationShape, parsePagination, parseSort, toPage } from '../../core/pagination.js';
import { zodFields } from '../../core/validate.js';
import { withTx } from '../../db/tx.js';
import { flagReturnPending, markAssignmentLost } from '../employees/exit.js';
import { requirePermission } from '../../middleware/requirePermission.js';
import { appPool } from '../../middleware/session.js';
import {
  ASSIGNMENT_SORTS,
  MAX_ASSETS_PER_ASSIGNMENT,
  assign,
  decodeSignaturePng,
  listAssignments,
} from './service.js';

const router = Router();

const isRealDate = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
const dateStr = (label: string) =>
  z.string(`${label} must be a date`).refine(isRealDate, `${label} must be a valid date (YYYY-MM-DD)`);
const uuid = (label: string) => z.string(`${label} is required`).uuid(`${label} is invalid`);
const optText = (label: string, max: number) =>
  z
    .string(`${label} must be text`)
    .trim()
    .max(max, `${label} must be at most ${max} characters`)
    .nullish()
    .transform((v) => (v ? v : null));

const tagList = z
  .array(z.string('Asset tag must be text').trim().min(1, 'Asset tag is required').max(50, 'Asset tag is too long'))
  .min(1, 'At least one asset is required')
  .max(MAX_ASSETS_PER_ASSIGNMENT, `At most ${MAX_ASSETS_PER_ASSIGNMENT} assets can be assigned at once`);
const idList = z
  .array(uuid('Asset id'))
  .min(1, 'At least one asset is required')
  .max(MAX_ASSETS_PER_ASSIGNMENT, `At most ${MAX_ASSETS_PER_ASSIGNMENT} assets can be assigned at once`);

const acknowledgement = z.discriminatedUnion(
  'type',
  [
    // The name is taken from the signed-in user's session; a value sent by the client is ignored.
    z.object({
      type: z.literal('typed'),
      name: z.string().max(100, 'Name must be at most 100 characters').optional(),
    }),
    z.object({
      type: z.literal('drawn'),
      imageBase64: z
        .string('Signature image is required')
        .refine((v) => decodeSignaturePng(v) !== null, 'Signature must be a PNG of up to 500 KB'),
    }),
  ],
  'Acknowledgement type must be typed or drawn',
);

const createBody = z
  .object({
    employeeId: uuid('Employee'),
    assetTags: tagList.optional(),
    assetIds: idList.optional(),
    assignmentDate: dateStr('Assignment date').optional(),
    conditionAtAssignment: z.enum(['new', 'good', 'fair', 'damaged'], 'Condition is invalid').optional(),
    accessoriesIncluded: optText('Accessories', 1000),
    remarks: optText('Remarks', 1000),
    acknowledgement: acknowledgement.optional(),
  })
  .superRefine((b, ctx) => {
    if ((b.assetTags === undefined) === (b.assetIds === undefined)) {
      ctx.addIssue({
        code: 'custom',
        path: [b.assetIds === undefined ? 'assetTags' : 'assetIds'],
        message: 'Provide either assetTags or assetIds',
      });
      return;
    }
    const list = b.assetTags ?? b.assetIds!;
    const field = b.assetTags ? 'assetTags' : 'assetIds';
    const seen = new Set<string>();
    list.forEach((v, i) => {
      const key = b.assetTags ? v.toLowerCase() : v;
      if (seen.has(key)) ctx.addIssue({ code: 'custom', path: [field, i], message: 'Asset is listed more than once' });
      seen.add(key);
    });
  });

const listQuery = z
  .object({
    ...paginationShape,
    employeeId: z.string().uuid('Employee filter is invalid').optional(),
    assetId: z.string().uuid('Asset filter is invalid').optional(),
    assetTag: z.string().trim().min(1).max(50).optional(),
    status: z.enum(['open', 'closed'], 'Status must be open or closed').optional(),
    from: dateStr('From date').optional(),
    to: dateStr('To date').optional(),
    sort: z.string().optional(),
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, { message: 'From date must not be after To date', path: ['to'] });

const validateBody =
  (schema: z.ZodType): RequestHandler =>
  (req, _res, next) => {
    const r = schema.safeParse(req.body ?? {});
    if (!r.success) {
      next(AppError.unprocessable('VALIDATION_ERROR', 'Validation failed', { fields: zodFields(r.error, 'body') }));
      return;
    }
    req.body = r.data;
    next();
  };

router.post('/', requirePermission('assignments.create'), validateBody(createBody), async (req, res, next) => {
  try {
    const b = req.body as z.infer<typeof createBody>;
    const result = await assign(
      appPool(req),
      {
        userId: req.auth!.user.id,
        userEmail: req.auth!.user.email,
        userName: req.auth!.user.fullName,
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

router.get('/', requirePermission('assignments.view'), async (req, res, next) => {
  try {
    const parsed = listQuery.safeParse(req.query);
    if (!parsed.success) throw AppError.validation(zodFields(parsed.error, 'query'));
    const q = parsed.data;
    const p = parsePagination(q);
    const sort = parseSort(q.sort, ASSIGNMENT_SORTS, { field: 'assignedAt', direction: 'desc' }, 'a.id');
    const { data, total } = await listAssignments(appPool(req), {
      employeeId: q.employeeId,
      assetId: q.assetId,
      assetTag: q.assetTag,
      status: q.status,
      from: q.from,
      to: q.to,
      limit: p.limit,
      offset: p.offset,
      sort: sort.orderBy,
    });
    res.json(toPage(data, p, total));
  } catch (err) {
    next(err);
  }
});

const exitFlagBody = z.object({
  action: z.enum(['return_pending', 'lost'], 'Action must be return_pending or lost'),
  reason: z.string('Reason must be text').nullish(),
});

/** Flags one open assignment return_pending, or closes it as lost (reason 1-500 characters). */
router.post(
  '/:id/exit-flag',
  requirePermission('employees.status'),
  validateBody(exitFlagBody),
  async (req, res, next) => {
    try {
      const id = z.string().uuid().safeParse(req.params.id);
      if (!id.success) throw AppError.validation({ id: 'Assignment id is invalid' });
      const b = req.body as z.infer<typeof exitFlagBody>;
      const actor = {
        userId: req.auth!.user.id,
        userEmail: req.auth!.user.email,
        ip: req.ip ?? null,
        userAgent: req.get('user-agent')?.slice(0, 500) ?? null,
        requestId: String(req.id),
      };
      const result = await withTx(appPool(req), async (tx) => {
        const { rows } = await tx.query<{ returned_at: Date | null }>(
          `SELECT returned_at FROM asset_assignments WHERE id = $1 FOR UPDATE`,
          [id.data],
        );
        if (!rows[0]) throw AppError.notFound('ASSIGNMENT_NOT_FOUND', 'Assignment not found');
        if (rows[0].returned_at) throw AppError.conflict('ALREADY_RETURNED', 'This assignment has already been returned');
        if (b.action === 'lost') await markAssignmentLost(tx, actor, id.data, b.reason);
        else await flagReturnPending(tx, actor, id.data);
        const r = await tx.query<{ id: string; exit_flag: string | null; returned_at: Date | null }>(
          `SELECT id, exit_flag, returned_at FROM asset_assignments WHERE id = $1`,
          [id.data],
        );
        return r.rows[0]!;
      });
      res.json({ id: result.id, exitFlag: result.exit_flag, returnedAt: result.returned_at });
    } catch (err) {
      next(err);
    }
  },
);

export default router;
