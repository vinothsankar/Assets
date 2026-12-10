import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../../core/errors.js';
import { zodFields } from '../../core/validate.js';
import { requireAuth } from '../../middleware/requirePermission.js';
import { appPool } from '../../middleware/session.js';
import { getReport, listReportsFor } from '../../reports/index.js';
import { DEFAULT_PREVIEW_PAGE_SIZE, exportReport, MAX_PREVIEW_PAGE_SIZE, previewReport } from '../../reports/service.js';
import type { ReportDefinition } from '../../reports/types.js';
import type { Request } from 'express';

const router = Router();

const pagingSchema = z.object({
  page: z.coerce.number('Page must be a number').int('Page must be a whole number').min(1, 'Page must be at least 1').default(1),
  pageSize: z.coerce
    .number('Page size must be a number')
    .int('Page size must be a whole number')
    .min(1, `Page size must be between 1 and ${MAX_PREVIEW_PAGE_SIZE}`)
    .max(MAX_PREVIEW_PAGE_SIZE, `Page size must be between 1 and ${MAX_PREVIEW_PAGE_SIZE}`)
    .default(DEFAULT_PREVIEW_PAGE_SIZE),
});

/** Resolves the definition (404 when unknown) and enforces its permission (403). */
function resolve(req: Request, extra?: string): ReportDefinition<any> {
  if (!req.auth) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
  const def = getReport(String(req.params.key));
  if (!def) throw AppError.notFound('REPORT_NOT_FOUND', 'Report not found');
  for (const key of [def.permission, ...(extra ? [extra] : [])]) {
    if (!req.auth.permissions.has(key)) {
      req.log?.warn({ userId: req.auth.user.id, required: key, report: def.key }, 'permission denied');
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to do this', { required: key });
    }
  }
  return def;
}

function parseFilters(def: ReportDefinition<any>, query: Record<string, unknown>) {
  const { page: _p, pageSize: _s, ...raw } = query;
  const r = def.filterSchema.safeParse(raw);
  if (!r.success) throw AppError.validation(zodFields(r.error, 'filters'));
  return r.data;
}

router.get('/', requireAuth, (req, res) => {
  res.json({
    data: listReportsFor(req.auth!.permissions).map((d) => ({
      key: d.key,
      title: d.title,
      permission: d.permission,
      canExport: req.auth!.permissions.has('reports.export'),
      columns: d.columns.map((c) => ({ header: c.header, key: c.key, type: c.type })),
    })),
  });
});

router.get('/:key/preview', requireAuth, async (req, res, next) => {
  try {
    const def = resolve(req);
    const paging = pagingSchema.safeParse(req.query);
    if (!paging.success) throw AppError.validation(zodFields(paging.error));
    const filters = parseFilters(def, req.query as Record<string, unknown>);
    res.json(await previewReport(appPool(req), def, filters, paging.data.page, paging.data.pageSize));
  } catch (err) {
    next(err);
  }
});

router.get('/:key/export', requireAuth, async (req, res, next) => {
  try {
    const def = resolve(req, 'reports.export');
    const filters = parseFilters(def, req.query as Record<string, unknown>);
    const buf = await exportReport(appPool(req), def, filters, req.auth!.user.email);
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    res
      .status(200)
      .set({
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${def.key}-${stamp}.xlsx"`,
        'Content-Length': String(buf.length),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      })
      .end(buf);
  } catch (err) {
    next(err);
  }
});

export default router;
