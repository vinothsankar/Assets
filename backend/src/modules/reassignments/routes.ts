import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { AppError } from '../../core/errors.js';
import { zodFields } from '../../core/validate.js';
import { requirePermission } from '../../middleware/requirePermission.js';
import { appPool } from '../../middleware/session.js';
import { REASSIGN_RETURN_CONDITIONS, reassign } from './service.js';

const router = Router();

const isRealDate = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
const optText = (label: string, max: number) =>
  z
    .string(`${label} must be text`)
    .max(max, `${label} must be at most ${max} characters`)
    .nullish()
    .transform((v) => (v && v.trim() ? v.trim() : null));
const condition = z.enum(REASSIGN_RETURN_CONDITIONS, 'Condition must be new, good, fair or damaged');

const body = z.object({
  assetId: z.string('Asset is required').uuid('Asset is invalid'),
  newEmployeeId: z.string('Employee is required').uuid('Employee is invalid'),
  assignmentId: z.string().uuid('Assignment is invalid').nullish(),
  conditionAtReturn: condition,
  damageDetails: z.string().max(2000, 'Damage details must be at most 2000 characters').nullish(),
  accessoriesReturned: optText('Accessories returned', 1000),
  missingAccessories: optText('Missing accessories', 1000),
  conditionAtAssignment: condition.nullish(),
  accessoriesIncluded: optText('Accessories included', 1000),
  assignmentDate: z
    .string('Assignment date must be a date')
    .refine(isRealDate, 'Assignment date must be a valid date (YYYY-MM-DD)')
    .nullish(),
  remarks: optText('Remarks', 1000),
});

const check: RequestHandler = (req, _res, next) => {
  const r = body.safeParse(req.body ?? {});
  if (!r.success) {
    next(AppError.unprocessable('VALIDATION_ERROR', 'Validation failed', { fields: zodFields(r.error, 'body') }));
    return;
  }
  req.body = r.data;
  next();
};

router.post('/', requirePermission('reassignments.create'), check, async (req, res, next) => {
  try {
    const result = await reassign(
      appPool(req),
      {
        userId: req.auth!.user.id,
        userEmail: req.auth!.user.email,
        ip: req.ip ?? null,
        userAgent: req.get('user-agent')?.slice(0, 500) ?? null,
        requestId: String(req.id),
      },
      req.body as z.infer<typeof body>,
    );
    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
});

export default router;
