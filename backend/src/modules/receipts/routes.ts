import { Router, type Response } from 'express';
import { z } from 'zod';
import { AppError } from '../../core/errors.js';
import { requirePermission } from '../../middleware/requirePermission.js';
import { appEnv, appPool } from '../../middleware/session.js';
import {
  getAssignmentReceipt,
  getReturnReceipt,
  loadSignature,
  renderAssignmentReceipt,
  renderReturnReceipt,
} from './service.js';

/** Receipts live next to /api/assignments and /api/returns, so the module mounts at /api. */
export const basePath = '/api';

const router = Router();
const uuid = z.string().uuid();

function sendPdf(res: Response, filename: string, pdf: Buffer): void {
  res.status(200);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Length', String(pdf.length));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.end(pdf);
}

router.get('/assignments/:id/receipt.pdf', requirePermission('assignments.view'), async (req, res, next) => {
  try {
    const id = uuid.safeParse(req.params.id);
    const data = id.success ? await getAssignmentReceipt(appPool(req), id.data) : null;
    if (!data) throw AppError.notFound('ASSIGNMENT_NOT_FOUND', 'Assignment not found');
    const signature = data.signatureFile ? await loadSignature(appEnv(req), data.signatureFile) : null;
    const pdf = await renderAssignmentReceipt(data, signature);
    sendPdf(res, `handover-receipt-${data.id}.pdf`, pdf);
  } catch (err) {
    next(err);
  }
});

router.get('/returns/:id/receipt.pdf', requirePermission('returns.view'), async (req, res, next) => {
  try {
    const id = uuid.safeParse(req.params.id);
    const data = id.success ? await getReturnReceipt(appPool(req), id.data) : null;
    if (!data) throw AppError.notFound('RETURN_NOT_FOUND', 'Return not found');
    const pdf = await renderReturnReceipt(data);
    sendPdf(res, `return-receipt-${data.id}.pdf`, pdf);
  } catch (err) {
    next(err);
  }
});

export default router;
