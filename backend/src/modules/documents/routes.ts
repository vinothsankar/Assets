import { Router, type RequestHandler } from 'express';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import { recordAudit, recordHistory } from '../../core/audit.js';
import { AppError } from '../../core/errors.js';
import { validate } from '../../core/validate.js';
import { withTx } from '../../db/tx.js';
import { requirePermission } from '../../middleware/requirePermission.js';
import { appEnv, appPool } from '../../middleware/session.js';
import { FileNotFoundError, getStorageDriver, type DriverName } from '../../storage/driver.js';
import { DOC_TYPES, storeDocument, storeEmployeePhoto, type DocType } from './service.js';
import { singleFileUpload, storageContext } from './upload.js';

/** Routes are registered with absolute sub-paths so one module serves /assets, /purchases and /documents. */
export const basePath = '/api';

const router = Router();

const idParams = z.object({ id: z.string().uuid('Invalid id') });
const uploadFields = z.object({
  docType: z.enum(DOC_TYPES, 'Document type must be invoice, warranty or other').default('other'),
  title: z.string().trim().max(200, 'Title must be at most 200 characters').optional(),
});

/** Asset document upload handler. Exported for tests and for the purchases module (task 9.4). */
export const uploadAssetDocument: RequestHandler = async (req, res, next) => {
  try {
    const { docType, title } = req.body as z.infer<typeof uploadFields>;
    const doc = await storeDocument(storageContext(req), {
      file: req.upload!,
      docType,
      title,
      assetId: String(req.params.id),
    });
    res.status(201).json(toDto(doc));
  } catch (err) {
    next(err);
  }
};

/** Same fields as the asset upload, but the document type defaults to `invoice`. */
export const purchaseUploadFields = uploadFields.extend({
  docType: z.enum(DOC_TYPES, 'Document type must be invoice, warranty or other').default('invoice'),
});

/**
 * Purchase document upload handler, not mounted here. The purchases module (task 9.4) mounts:
 * `POST /:id/documents` with `requirePermission('documents.upload')`, `validate({ params })`,
 * `singleFileUpload('document')`, `validate({ body: purchaseUploadFields })`, then this handler.
 */
export const uploadPurchaseDocument: RequestHandler = async (req, res, next) => {
  try {
    const { docType, title } = req.body as z.infer<typeof purchaseUploadFields>;
    const doc = await storeDocument(storageContext(req), {
      file: req.upload!,
      docType,
      title,
      purchaseId: String(req.params.id),
    });
    res.status(201).json(toDto(doc));
  } catch (err) {
    next(err);
  }
};
export { singleFileUpload };

function toDto(d: {
  id: string;
  docType: DocType;
  title: string | null;
  assetId: string | null;
  purchaseId: string | null;
  mimeType: string;
  sizeBytes: number;
}) {
  return {
    id: d.id,
    docType: d.docType,
    title: d.title,
    assetId: d.assetId,
    purchaseId: d.purchaseId,
    mimeType: d.mimeType,
    sizeBytes: d.sizeBytes,
  };
}

router.post(
  '/assets/:id/documents',
  requirePermission('documents.upload'),
  validate({ params: idParams }),
  singleFileUpload('document'),
  validate({ body: uploadFields }),
  uploadAssetDocument,
);

router.get(
  '/assets/:id/documents',
  requirePermission('documents.view'),
  validate({ params: idParams }),
  async (req, res, next) => {
    try {
      const assetId = String(req.params.id);
      const pool = appPool(req);
      if ((await pool.query('SELECT 1 FROM assets WHERE id = $1', [assetId])).rowCount === 0) {
        throw AppError.notFound('ASSET_NOT_FOUND', 'Asset not found');
      }
      const { rows } = await pool.query(
        `SELECT d.id, d.doc_type AS "docType", d.title, f.original_name AS "fileName",
                f.mime_type AS "mimeType", f.size_bytes AS "sizeBytes", d.uploaded_at AS "uploadedAt"
           FROM asset_documents d JOIN stored_files f ON f.id = d.file_id
          WHERE d.asset_id = $1 AND d.archived_at IS NULL
          ORDER BY d.uploaded_at DESC, d.id`,
        [assetId],
      );
      res.json({ data: rows });
    } catch (err) {
      next(err);
    }
  },
);

router.get(
  '/documents/:id/download',
  requirePermission('documents.view'),
  validate({ params: idParams }),
  async (req, res, next) => {
    try {
      const { rows } = await appPool(req).query<{
        storage_key: string;
        driver: DriverName;
        original_name: string;
        mime_type: string;
        size_bytes: number;
      }>(
        `SELECT f.storage_key, f.driver, f.original_name, f.mime_type, f.size_bytes
           FROM asset_documents d JOIN stored_files f ON f.id = d.file_id
          WHERE d.id = $1 AND d.archived_at IS NULL`,
        [String(req.params.id)],
      );
      const file = rows[0];
      if (!file) throw AppError.notFound('DOCUMENT_NOT_FOUND', 'Document not found');
      const driver = await getStorageDriver(appEnv(req), file.driver);
      let stream;
      try {
        stream = await driver.get(file.storage_key);
      } catch (err) {
        if (err instanceof FileNotFoundError) throw AppError.notFound('DOCUMENT_NOT_FOUND', 'Document not found');
        throw err;
      }
      res.setHeader('Content-Type', file.mime_type);
      res.setHeader('Content-Length', String(file.size_bytes));
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.attachment(file.original_name);
      await pipeline(stream, res);
    } catch (err) {
      next(err);
    }
  },
);

router.post(
  '/documents/:id/archive',
  requirePermission('documents.archive'),
  validate({ params: idParams }),
  async (req, res, next) => {
    try {
      const id = String(req.params.id);
      const { user } = req.auth!;
      const result = await withTx(appPool(req), async (tx) => {
        const { rows } = await tx.query<{ asset_id: string | null; purchase_id: string | null; archived_at: Date | null }>(
          'SELECT asset_id, purchase_id, archived_at FROM asset_documents WHERE id = $1 FOR UPDATE',
          [id],
        );
        const doc = rows[0];
        if (!doc) throw AppError.notFound('DOCUMENT_NOT_FOUND', 'Document not found');
        if (doc.archived_at) throw AppError.conflict('ALREADY_ARCHIVED', 'The document is already archived');
        await tx.query('UPDATE asset_documents SET archived_at = now(), archived_by = $2 WHERE id = $1', [id, user.id]);
        if (doc.asset_id) {
          await recordHistory(tx, {
            assetId: doc.asset_id,
            eventType: 'document_archived',
            actorId: user.id,
            refType: 'document',
            refId: id,
            summary: 'Document archived',
          });
        }
        await recordAudit(tx, {
          userId: user.id,
          userEmail: user.email,
          action: 'document.archive',
          recordType: 'document',
          recordId: id,
          previousValue: { archived: false },
          newValue: { archived: true },
          ip: req.ip ?? null,
          userAgent: req.get('user-agent')?.slice(0, 500) ?? null,
          requestId: String(req.id),
        });
        return { id, archived: true };
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  },
);

/** Employee profile photo (PNG or JPG, 2 MB). Mounted by the employees module. */
export const employeePhotoHandler: RequestHandler = async (req, res, next) => {
  try {
    const out = await storeEmployeePhoto(storageContext(req), String(req.params.id), req.upload!);
    res.status(201).json(out);
  } catch (err) {
    next(err);
  }
};

export default router;
