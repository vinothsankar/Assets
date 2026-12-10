import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../../core/validate.js';
import { requirePermission } from '../../middleware/requirePermission.js';
import { appPool } from '../../middleware/session.js';
import { exportAudit, getAudit, listAudit, type AuditFilters } from './service.js';

const router = Router();

const isRealDate = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
const dateParam = (label: string) =>
  z.string().refine(isRealDate, `${label} must be a valid date (YYYY-MM-DD)`).optional();
const str = (max: number) => z.string().trim().min(1).max(max).optional();

const filterShape = {
  userId: z.string().uuid('User id must be a valid id').optional(),
  user: str(254),
  action: str(100),
  recordType: str(100),
  recordId: str(100),
  from: dateParam('From date'),
  to: dateParam('To date'),
};
const rangeCheck = (v: { from?: string; to?: string }) => !v.from || !v.to || v.from <= v.to;
const rangeMsg = { message: 'From date must not be after To date', path: ['from'] };

const exportQuery = z.object(filterShape).refine(rangeCheck, rangeMsg);
const listQuery = z
  .object({
    ...filterShape,
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1, 'Page size must be between 1 and 100').max(100, 'Page size must be between 1 and 100').default(25),
  })
  .refine(rangeCheck, rangeMsg);
const idParams = z.object({ id: z.string().regex(/^\d{1,18}$/, 'Audit entry id is invalid') });

router.get('/', requirePermission('audit.view'), validate({ query: listQuery }), async (req, res, next) => {
  try {
    const { page, pageSize, ...filters } = req.query as unknown as z.infer<typeof listQuery>;
    res.json(await listAudit(appPool(req), filters as AuditFilters, page, pageSize));
  } catch (err) {
    next(err);
  }
});

// Registered before /:id so "export" is not read as an id.
router.get('/export', requirePermission('audit.export'), validate({ query: exportQuery }), async (req, res, next) => {
  try {
    const buf = await exportAudit(appPool(req), req.query as unknown as AuditFilters, req.auth!.user.email);
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    res
      .status(200)
      .set({
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="audit-log-${stamp}.xlsx"`,
        'Content-Length': String(buf.length),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      })
      .end(buf);
  } catch (err) {
    next(err);
  }
});

router.get('/:id', requirePermission('audit.view'), validate({ params: idParams }), async (req, res, next) => {
  try {
    res.json(await getAudit(appPool(req), req.params.id as string));
  } catch (err) {
    next(err);
  }
});

export default router;
