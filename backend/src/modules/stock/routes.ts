import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { AppError } from '../../core/errors.js';
import { paginationShape, parsePagination, toPage } from '../../core/pagination.js';
import { zodFields } from '../../core/validate.js';
import { requirePermission } from '../../middleware/requirePermission.js';
import { appPool } from '../../middleware/session.js';
import { listReservations, moveAsset, releaseReservation, reserveAsset, stockSummary } from './service.js';

const router = Router();

const id = (label: string) => z.string(`${label} is required`).uuid(`${label} is invalid`);
const optText = (label: string, max: number) =>
  z
    .string(`${label} must be text`)
    .max(max, `${label} must be at most ${max} characters`)
    .nullish()
    .transform((v) => (v && v.trim() ? v.trim() : null));

const summaryQuery = z.object({
  categoryId: z.string().uuid('Category filter is invalid').optional(),
  officeLocationId: z.string().uuid('Office location filter is invalid').optional(),
  storageLocationId: z.string().uuid('Storage location filter is invalid').optional(),
});
const reservationsQuery = z.object({
  ...paginationShape,
  open: z.enum(['true', 'false']).optional(),
  assetId: z.string().uuid('Asset filter is invalid').optional(),
});
const reserveBody = z.object({
  assetId: id('Asset'),
  intendedEmployeeId: z.string().uuid('Employee is invalid').nullish(),
  // Length is validated after trimming in the service; allow slack for padding here.
  intendedName: z.string('Name must be text').max(1000, 'Name must be 1-100 characters').nullish(),
  notes: optText('Notes', 1000),
});
const releaseBody = z.object({ reservationId: id('Reservation'), note: optText('Note', 500) });
const moveBody = z.object({ assetId: id('Asset'), toLocationId: id('Location'), note: optText('Note', 500) });

/** Body problems are 422 (like returns); query problems stay 400. */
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

const actorOf = (req: Parameters<RequestHandler>[0]) => ({
  userId: req.auth!.user.id,
  userEmail: req.auth!.user.email,
  ip: req.ip ?? null,
  userAgent: req.get('user-agent')?.slice(0, 500) ?? null,
  requestId: String(req.id),
});

router.get('/summary', requirePermission('stock.view'), check({ query: summaryQuery }), async (req, res, next) => {
  try {
    const rows = await stockSummary(appPool(req), req.query as z.infer<typeof summaryQuery>);
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

router.get(
  '/reservations',
  requirePermission('stock.view'),
  check({ query: reservationsQuery }),
  async (req, res, next) => {
    try {
      const q = req.query as unknown as z.infer<typeof reservationsQuery>;
      const p = parsePagination(q);
      const r = await listReservations(appPool(req), {
        open: q.open === undefined ? undefined : q.open === 'true',
        assetId: q.assetId,
        limit: p.limit,
        offset: p.offset,
      });
      res.json(toPage(r.items, p, r.total));
    } catch (err) {
      next(err);
    }
  },
);

router.post('/reserve', requirePermission('stock.manage'), check({ body: reserveBody }), async (req, res, next) => {
  try {
    res.status(201).json(await reserveAsset(appPool(req), actorOf(req), req.body));
  } catch (err) {
    next(err);
  }
});

router.post('/release', requirePermission('stock.manage'), check({ body: releaseBody }), async (req, res, next) => {
  try {
    res.json(await releaseReservation(appPool(req), actorOf(req), req.body));
  } catch (err) {
    next(err);
  }
});

router.post('/move', requirePermission('stock.manage'), check({ body: moveBody }), async (req, res, next) => {
  try {
    res.json(await moveAsset(appPool(req), actorOf(req), req.body));
  } catch (err) {
    next(err);
  }
});

export default router;
