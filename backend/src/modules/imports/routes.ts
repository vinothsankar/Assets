import { Router, type RequestHandler } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { AppError } from '../../core/errors.js';
import { zodFields } from '../../core/validate.js';
import { requireAuth, requirePermission } from '../../middleware/requirePermission.js';
import { appPool } from '../../middleware/session.js';
import { commitBatch, createPreview, permissionFor } from './service.js';
import {
  buildTemplate,
  IMPORT_KINDS,
  loadLookups,
  MAX_IMPORT_BYTES,
  type ImportKind,
} from './template.js';
import { readWorkbook } from './validate.js';

const router = Router();

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const kindSchema = z.enum(['assets', 'employees'], 'Kind must be assets or employees');

/** Validates `:kind` (400) and then requires `<kind>.import` (401/403). */
const kindGuard: RequestHandler = (req, res, next) => {
  const parsed = kindSchema.safeParse(req.params.kind);
  if (!parsed.success) return next(AppError.validation({ kind: 'Kind must be assets or employees' }));
  if (!IMPORT_KINDS.includes(parsed.data)) return next(AppError.validation({ kind: 'Unknown kind' }));
  return requirePermission(permissionFor(parsed.data))(req, res, next);
};

function xlsxUpload(): RequestHandler {
  const handler = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_IMPORT_BYTES, files: 1, fields: 5, fieldSize: 1024, parts: 6 },
  }).single('file');
  return (req, res, next) => {
    handler(req, res, (err?: unknown) => {
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return next(new AppError(413, 'FILE_TOO_LARGE', 'The file exceeds the 5 MB limit', { maxBytes: MAX_IMPORT_BYTES }));
        }
        return next(AppError.unprocessable('INVALID_UPLOAD', 'Invalid multipart upload', { reason: err.code }));
      }
      if (err) return next(AppError.unprocessable('INVALID_UPLOAD', 'Invalid multipart upload'));
      const file = req.file;
      if (!file) return next(AppError.unprocessable('FILE_REQUIRED', 'A file is required (field "file")'));
      const isZip = file.buffer.length >= 4 && file.buffer[0] === 0x50 && file.buffer[1] === 0x4b;
      if (!/\.xlsx$/i.test(file.originalname) || !isZip) {
        return next(AppError.unprocessable('INVALID_FILE_TYPE', 'Only .xlsx files are accepted'));
      }
      next();
    });
  };
}

router.get('/:kind/template', requireAuth, kindGuard, async (req, res, next) => {
  try {
    const kind = req.params.kind as ImportKind;
    const buf = await buildTemplate(kind, await loadLookups(appPool(req), kind));
    res
      .status(200)
      .set({
        'Content-Type': XLSX_TYPE,
        'Content-Disposition': `attachment; filename="${kind}-import-template.xlsx"`,
        'Content-Length': String(buf.length),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      })
      .end(buf);
  } catch (err) {
    next(err);
  }
});

router.post('/:kind/preview', requireAuth, kindGuard, xlsxUpload(), async (req, res, next) => {
  try {
    const kind = req.params.kind as ImportKind;
    const file = req.file!;
    const rows = await readWorkbook(kind, file.buffer);
    const result = await createPreview(appPool(req), kind, req.auth!.user.id, file.originalname, rows);
    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
});

const commitParams = z.object({ batchId: z.string('Batch id is required').uuid('Batch id is invalid') });
const commitBody = z.object({
  mode: z.enum(['all_or_nothing', 'valid_only'], 'Mode must be all_or_nothing or valid_only'),
});

router.post('/:batchId/commit', requireAuth, async (req, res, next) => {
  try {
    const p = commitParams.safeParse(req.params);
    if (!p.success) throw AppError.validation(zodFields(p.error, 'params'));
    const b = commitBody.safeParse(req.body ?? {});
    if (!b.success) {
      throw AppError.unprocessable('VALIDATION_ERROR', 'Validation failed', { fields: zodFields(b.error, 'body') });
    }
    const { user, permissions } = req.auth!;
    const result = await commitBatch(
      appPool(req),
      p.data.batchId,
      b.data.mode,
      { id: user.id, email: user.email, permissions },
      { ip: req.ip ?? null, userAgent: req.get('user-agent')?.slice(0, 500) ?? null, requestId: String(req.id) },
    );
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
});

export default router;
