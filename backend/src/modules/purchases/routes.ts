import { Router, type Request, type RequestHandler } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { recordAudit, recordHistory } from '../../core/audit.js';
import { AppError } from '../../core/errors.js';
import { paginationShape, parsePagination, parseSort, toPage } from '../../core/pagination.js';
import { validate, zodFields } from '../../core/validate.js';
import { withTx, type Tx } from '../../db/tx.js';
import { getDefaultCurrency } from '../../domain/money.js';
import { allocateAssetTags, MAX_TAGS_PER_REQUEST } from '../../domain/tagAllocator.js';
import { requirePermission } from '../../middleware/requirePermission.js';
import { appEnv, appPool } from '../../middleware/session.js';
import { purchaseUploadFields, singleFileUpload, uploadPurchaseDocument } from '../documents/routes.js';
import { discardBlob, storeDocument, type StoredDocument } from '../documents/service.js';
import { storageContext } from '../documents/upload.js';

export const basePath = '/api/purchases';

const router = Router();

// ---------- validation (422 for bodies with per-field reasons; 400 for params/query) ----------

const isRealDate = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
const todayStr = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const dateStr = (label: string) =>
  z.string(`${label} must be a date (YYYY-MM-DD)`).refine(isRealDate, `${label} must be a valid date (YYYY-MM-DD)`);
const pastDate = (label: string) =>
  dateStr(label).refine((s) => s <= todayStr(), `${label} cannot be in the future`);
const text = (label: string, max: number) =>
  z
    .string(`${label} is required`)
    .trim()
    .min(1, `${label} is required`)
    .max(max, `${label} must be at most ${max} characters`);
const optText = (label: string, max: number) =>
  z
    .string(`${label} must be text`)
    .trim()
    .max(max, `${label} must be at most ${max} characters`)
    .nullish()
    .transform((v) => (v ? v : null));
const uuid = (label: string) => z.string(`${label} is required`).uuid(`${label} is invalid`);

/** Decimal with at most 2 places, 0.00-999,999,999.99. Strings (multipart) and numbers (JSON) are accepted. */
const money = (label: string) =>
  z.preprocess(
    (v) => (typeof v === 'number' && Number.isFinite(v) ? String(v) : v),
    z
      .string(`${label} is required`)
      .trim()
      .regex(/^\d{1,9}(\.\d{1,2})?$/, `${label} must be between 0.00 and 999,999,999.99 with at most 2 decimals`),
  );

const CONDITIONS = ['new', 'good', 'fair', 'damaged'] as const;
const version = z.number('Version is required').int().min(1, 'Version is invalid');

const quantity = z.preprocess(
  (v) => (typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v) : v),
  z
    .number('Quantity must be a whole number from 1 to 500')
    .int('Quantity must be a whole number from 1 to 500')
    .min(1, 'Quantity must be a whole number from 1 to 500')
    .max(MAX_TAGS_PER_REQUEST, 'Quantity must be a whole number from 1 to 500'),
);

/** Multipart sends the serial list as a JSON string. */
const serialList = z.preprocess(
  (v) => {
    if (typeof v !== 'string') return v;
    try {
      return JSON.parse(v) as unknown;
    } catch {
      return v;
    }
  },
  z.array(z.string('Serial number must be text').trim().max(100, 'Serial number must be at most 100 characters'), 'Serial numbers must be a list').optional(),
);

const createBody = z.object({
  vendorId: uuid('Vendor'),
  categoryId: uuid('Category'),
  name: text('Name', 200),
  brand: optText('Brand', 100),
  model: optText('Model', 100),
  specifications: optText('Specifications', 2000),
  description: optText('Description', 2000),
  condition: z.enum(CONDITIONS, 'Condition must be new, good, fair or damaged').default('new'),
  quantity,
  unitCost: money('Unit cost'),
  purchaseDate: pastDate('Purchase date'),
  invoiceNumber: optText('Invoice number', 100),
  poNumber: optText('PO number', 100),
  currency: z
    .string('Currency must be a 3-letter code')
    .regex(/^[A-Za-z]{3}$/, 'Currency must be a 3-letter code')
    .transform((v) => v.toUpperCase())
    .optional(),
  taxAmount: money('Tax amount').default('0'),
  remarks: optText('Remarks', 1000),
  officeLocationId: uuid('Office location').nullish(),
  storageLocationId: uuid('Storage location').nullish(),
  warrantyStart: dateStr('Warranty start').nullish(),
  warrantyExpiry: dateStr('Warranty expiry').nullish(),
  serialNumbers: serialList,
});

const updateBody = z
  .object({
    vendorId: uuid('Vendor'),
    invoiceNumber: optText('Invoice number', 100),
    poNumber: optText('PO number', 100),
    purchaseDate: pastDate('Purchase date'),
    taxAmount: money('Tax amount'),
    remarks: optText('Remarks', 1000),
    version,
  })
  .partial()
  .required({ version: true });

const idParams = z.object({ id: uuid('Purchase id') });
const listQuery = z.object({
  ...paginationShape,
  q: z.string().trim().max(100).optional(),
  vendorId: z.string().uuid('Vendor filter is invalid').optional(),
  from: dateStr('From date').optional(),
  to: dateStr('To date').optional(),
  sort: z.string().optional(),
});

/** Like `validate`, but reports body problems as 422. Params/query stay 400. */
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

// ---------- multipart (invoice is optional on create) ----------

/**
 * Accepts JSON, or multipart/form-data with the purchase fields as text parts and an optional
 * invoice in the `file` part. The size cap is enforced while streaming, so an oversized invoice
 * is rejected (413) before anything is created.
 */
const optionalInvoiceUpload: RequestHandler = (req, res, next) => {
  if (!req.is('multipart/form-data')) return next();
  const limit = appEnv(req).MAX_UPLOAD_BYTES;
  const handler = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: limit, files: 1, fields: 40, fieldSize: 128 * 1024, parts: 50 },
  }).single('file');
  handler(req, res, (err?: unknown) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return next(
          new AppError(413, 'FILE_TOO_LARGE', `The file exceeds the ${Math.floor(limit / (1024 * 1024))} MB limit`, {
            maxBytes: limit,
          }),
        );
      }
      return next(AppError.unprocessable('INVALID_UPLOAD', 'Invalid multipart upload', { reason: err.code }));
    }
    if (err) return next(AppError.unprocessable('INVALID_UPLOAD', 'Invalid multipart upload'));
    if (req.file) req.upload = { buffer: req.file.buffer, originalName: req.file.originalname };
    // Empty text parts mean "not provided".
    const body = (req.body ?? {}) as Record<string, unknown>;
    for (const k of Object.keys(body)) if (body[k] === '') delete body[k];
    req.body = body;
    next();
  });
};

// ---------- persistence helpers ----------

interface PurchaseRow {
  id: string;
  vendor_id: string;
  vendor_name: string;
  invoice_number: string | null;
  po_number: string | null;
  purchase_date: string;
  currency: string;
  tax_amount: string;
  total_amount: string;
  remarks: string | null;
  quantity: string;
  subtotal: string;
  created_by: string | null;
  created_at: Date;
  updated_at: Date;
  version: number;
}

const SELECT = `SELECT p.id, p.vendor_id, v.name AS vendor_name, p.invoice_number, p.po_number,
       to_char(p.purchase_date, 'YYYY-MM-DD') AS purchase_date, p.currency, p.tax_amount, p.total_amount,
       p.remarks, p.created_by, p.created_at, p.updated_at, p.version,
       (SELECT count(*) FROM purchase_items i WHERE i.purchase_id = p.id) AS quantity,
       (SELECT COALESCE(sum(i.unit_price), 0) FROM purchase_items i WHERE i.purchase_id = p.id) AS subtotal
  FROM purchases p JOIN vendors v ON v.id = p.vendor_id`;

function toDto(r: PurchaseRow) {
  return {
    id: r.id,
    vendorId: r.vendor_id,
    vendor: r.vendor_name,
    invoiceNumber: r.invoice_number,
    poNumber: r.po_number,
    purchaseDate: r.purchase_date,
    currency: r.currency.trim(),
    taxAmount: r.tax_amount,
    subtotal: r.subtotal,
    totalAmount: r.total_amount,
    quantity: Number(r.quantity),
    remarks: r.remarks,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    version: r.version,
  };
}

const snapshot = (r: PurchaseRow) => {
  const { id: _id, createdAt: _c, updatedAt: _u, createdBy: _b, ...rest } = toDto(r);
  return rest;
};

const auditFields = (req: Request) => ({
  userId: req.auth!.user.id,
  userEmail: req.auth!.user.email,
  ip: req.ip ?? null,
  userAgent: req.get('user-agent')?.slice(0, 500) ?? null,
  requestId: String(req.id),
});

async function getPurchase(tx: Pick<Tx, 'query'>, id: string, lock = false): Promise<PurchaseRow> {
  const { rows } = await tx.query<PurchaseRow>(`${SELECT} WHERE p.id = $1${lock ? ' FOR UPDATE OF p' : ''}`, [id]);
  if (!rows[0]) throw AppError.notFound('PURCHASE_NOT_FOUND', 'Purchase not found');
  return rows[0];
}

const duplicateSerial = (serial?: string) =>
  AppError.conflict('DUPLICATE_SERIAL', 'An asset with this serial number already exists', {
    fields: { serialNumbers: serial ? `Serial number "${serial}" already exists` : 'A serial number already exists' },
  });
const duplicateInvoice = () =>
  AppError.conflict('DUPLICATE_INVOICE', 'This vendor already has a purchase with this invoice number', {
    fields: { invoiceNumber: 'This vendor already has a purchase with this invoice number' },
  });
const staleVersion = () =>
  AppError.conflict('STALE_VERSION', 'The purchase was changed by someone else. Reload and try again.');

/** Maps races on unique indexes to the same 409s as the pre-checks. */
function mapDbError(err: unknown): unknown {
  const e = err as { code?: string; constraint?: string };
  if (e?.code === '23505') {
    if (e.constraint === 'assets_serial_uq') return duplicateSerial();
    if (e.constraint === 'purchases_vendor_invoice_uq') return duplicateInvoice();
  }
  return err;
}

async function assertVendor(tx: Tx, vendorId: string) {
  const { rows } = await tx.query('SELECT 1 FROM vendors WHERE id = $1', [vendorId]);
  if (!rows.length) throw unprocessable({ vendorId: 'Vendor does not exist' });
}

async function assertInvoiceFree(tx: Tx, vendorId: string, invoice: string | null, exceptId?: string) {
  if (!invoice) return;
  const { rows } = await tx.query(
    `SELECT 1 FROM purchases WHERE vendor_id = $1 AND lower(invoice_number) = lower($2)
        AND ($3::uuid IS NULL OR id <> $3)`,
    [vendorId, invoice, exceptId ?? null],
  );
  if (rows.length) throw duplicateInvoice();
}

// ---------- routes ----------

const SORTS = {
  purchaseDate: 'p.purchase_date',
  createdAt: 'p.created_at',
  vendor: 'lower(v.name)',
  invoiceNumber: 'lower(p.invoice_number)',
  totalAmount: 'p.total_amount',
};

router.get('/', requirePermission('purchases.view'), check({ query: listQuery }), async (req, res, next) => {
  try {
    const q = req.query as unknown as z.infer<typeof listQuery>;
    const p = parsePagination(q);
    const sort = parseSort(q.sort, SORTS, { field: 'purchaseDate', direction: 'desc' }, 'p.id');
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (v: unknown) => {
      params.push(v);
      return `$${params.length}`;
    };
    if (q.q) {
      const like = add(`%${q.q.replace(/[\\%_]/g, '\\$&')}%`);
      where.push(`(p.invoice_number ILIKE ${like} OR p.po_number ILIKE ${like} OR v.name ILIKE ${like})`);
    }
    if (q.vendorId) where.push(`p.vendor_id = ${add(q.vendorId)}`);
    if (q.from) where.push(`p.purchase_date >= ${add(q.from)}::date`);
    if (q.to) where.push(`p.purchase_date <= ${add(q.to)}::date`);
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const pool = appPool(req);
    const total = await pool.query<{ n: string }>(
      `SELECT count(*) AS n FROM purchases p JOIN vendors v ON v.id = p.vendor_id ${clause}`,
      params,
    );
    const { rows } = await pool.query<PurchaseRow>(
      `${SELECT} ${clause} ORDER BY ${sort.orderBy} LIMIT ${p.limit} OFFSET ${p.offset}`,
      params,
    );
    res.json(toPage(rows.map(toDto), p, Number(total.rows[0]!.n)));
  } catch (err) {
    next(err);
  }
});

router.get('/:id', requirePermission('purchases.view'), check({ params: idParams }), async (req, res, next) => {
  try {
    const id = req.params.id as string;
    const pool = appPool(req);
    const purchase = await getPurchase(pool, id);
    const items = await pool.query(
      `SELECT i.line_no AS "lineNo", i.unit_price AS "unitPrice", a.id AS "assetId", a.asset_tag AS "assetTag",
              a.name, a.brand, a.model, a.specifications, a.serial_number AS "serialNumber", a.status
         FROM purchase_items i JOIN assets a ON a.id = i.asset_id
        WHERE i.purchase_id = $1 ORDER BY i.line_no`,
      [id],
    );
    const documents = await pool.query(
      `SELECT d.id, d.doc_type AS "docType", d.title, f.original_name AS "fileName",
              f.mime_type AS "mimeType", f.size_bytes AS "sizeBytes", d.uploaded_at AS "uploadedAt"
         FROM asset_documents d JOIN stored_files f ON f.id = d.file_id
        WHERE d.purchase_id = $1 AND d.archived_at IS NULL
        ORDER BY d.uploaded_at DESC, d.id`,
      [id],
    );
    res.json({ ...toDto(purchase), items: items.rows, documents: documents.rows });
  } catch (err) {
    next(err);
  }
});

router.post(
  '/',
  requirePermission('purchases.manage'),
  optionalInvoiceUpload,
  check({ body: createBody }),
  async (req, res, next) => {
    let stored: StoredDocument | null = null;
    const ctx = storageContext(req);
    try {
      const b = req.body as z.infer<typeof createBody>;
      const file = req.upload;
      if (file && !req.auth!.permissions.has('documents.upload')) {
        throw new AppError(403, 'FORBIDDEN', 'You do not have permission to do this', { required: 'documents.upload' });
      }
      if (b.warrantyStart && b.warrantyExpiry && b.warrantyExpiry < b.warrantyStart) {
        throw unprocessable({ warrantyExpiry: 'Warranty expiry cannot be earlier than the warranty start' });
      }
      const serials = b.serialNumbers?.map((s) => (s === '' ? null : s));
      if (serials) {
        if (serials.length !== b.quantity) {
          throw unprocessable({ serialNumbers: `Provide exactly ${b.quantity} serial numbers (use "" to leave one blank)` });
        }
        const seen = new Set<string>();
        for (const s of serials) {
          if (!s) continue;
          const key = s.toLowerCase();
          if (seen.has(key)) throw duplicateSerial(s);
          seen.add(key);
        }
      }
      const pool = appPool(req);
      const currency = b.currency ?? (await getDefaultCurrency(pool));
      const user = req.auth!.user;

      const result = await withTx(pool, async (tx) => {
        stored = null;
        await assertVendor(tx, b.vendorId);
        const cat = await tx.query<{ id: string }>('SELECT id FROM asset_categories WHERE id = $1', [b.categoryId]);
        if (!cat.rowCount) throw unprocessable({ categoryId: 'Category does not exist' });
        const locErrors: Record<string, string> = {};
        for (const [key, label] of [
          ['officeLocationId', 'Office location'],
          ['storageLocationId', 'Storage location'],
        ] as const) {
          const lid = b[key];
          if (lid && !(await tx.query('SELECT 1 FROM asset_locations WHERE id = $1', [lid])).rowCount) {
            locErrors[key] = `${label} does not exist`;
          }
        }
        if (Object.keys(locErrors).length) throw unprocessable(locErrors);
        await assertInvoiceFree(tx, b.vendorId, b.invoiceNumber);
        const given = (serials ?? []).filter((s): s is string => !!s);
        if (given.length) {
          const dup = await tx.query<{ serial_number: string }>(
            'SELECT serial_number FROM assets WHERE lower(serial_number) = ANY($1::text[]) LIMIT 1',
            [given.map((s) => s.toLowerCase())],
          );
          if (dup.rows[0]) throw duplicateSerial(dup.rows[0].serial_number);
        }

        const tags = await allocateAssetTags(tx, b.categoryId, b.quantity);

        const pur = await tx.query<{ id: string }>(
          `INSERT INTO purchases (vendor_id, invoice_number, po_number, purchase_date, currency, tax_amount,
             total_amount, remarks, created_by)
           VALUES ($1, $2, $3, $4, $5, $6::numeric, $7::numeric * $8::int + $6::numeric, $9, $10) RETURNING id`,
          [b.vendorId, b.invoiceNumber, b.poNumber, b.purchaseDate, currency, b.taxAmount, b.unitCost, b.quantity, b.remarks, user.id],
        );
        const purchaseId = pur.rows[0]!.id;

        const ins = await tx.query<{ id: string; asset_tag: string }>(
          `INSERT INTO assets (asset_tag, category_id, name, brand, model, serial_number, specifications, description,
             condition, status, office_location_id, storage_location_id, warranty_start, warranty_expiry, created_by)
           SELECT t.tag, $1, $2, $3, $4, t.serial, $5, $6, $7, 'available', $8, $9, $10, $11, $12
             FROM unnest($13::text[], $14::text[]) WITH ORDINALITY AS t(tag, serial, n)
            ORDER BY t.n
        RETURNING id, asset_tag`,
          [
            b.categoryId, b.name, b.brand, b.model, b.specifications, b.description, b.condition,
            b.officeLocationId ?? null, b.storageLocationId ?? null, b.warrantyStart ?? null, b.warrantyExpiry ?? null,
            user.id, tags, serials ?? tags.map(() => null),
          ],
        );
        const byTag = new Map(ins.rows.map((r) => [r.asset_tag, r.id]));
        const assetIds = tags.map((t) => byTag.get(t)!);

        await tx.query(
          `INSERT INTO purchase_items (purchase_id, asset_id, unit_price, line_no)
           SELECT $1, t.asset_id, $2::numeric, t.n FROM unnest($3::uuid[]) WITH ORDINALITY AS t(asset_id, n)`,
          [purchaseId, b.unitCost, assetIds],
        );

        const purchase = await getPurchase(tx, purchaseId);
        for (let i = 0; i < tags.length; i++) {
          const assetId = assetIds[i]!;
          await recordHistory(tx, {
            assetId,
            eventType: 'purchased',
            actorId: user.id,
            toStatus: 'available',
            toLocationId: b.storageLocationId ?? b.officeLocationId ?? null,
            refType: 'purchase',
            refId: purchaseId,
            summary: `Purchased from ${purchase.vendor_name} on ${purchase.purchase_date} (${tags[i]})`,
            details: { purchaseId, vendorId: b.vendorId, unitPrice: b.unitCost, currency },
          });
          await recordAudit(tx, {
            ...auditFields(req),
            action: 'asset.create',
            recordType: 'asset',
            recordId: assetId,
            newValue: {
              assetTag: tags[i],
              categoryId: b.categoryId,
              name: b.name,
              serialNumber: serials?.[i] ?? null,
              status: 'available',
              purchaseId,
            },
          });
        }
        await recordAudit(tx, {
          ...auditFields(req),
          action: 'purchase.create',
          recordType: 'purchase',
          recordId: purchaseId,
          newValue: { ...snapshot(purchase), assetIds },
        });

        if (file) {
          stored = await storeDocument(ctx, { file, docType: 'invoice', purchaseId }, tx);
        }
        return {
          purchase,
          assets: tags.map((t, i) => ({ id: assetIds[i]!, assetTag: t, serialNumber: serials?.[i] ?? null, status: 'available' })),
          invoice: stored,
        };
      }).catch((err: unknown) => {
        throw mapDbError(err);
      });

      const inv = result.invoice as StoredDocument | null;
      res.status(201).json({
        ...toDto(result.purchase),
        assets: result.assets,
        invoice: inv && {
          id: inv.id,
          docType: inv.docType,
          title: inv.title,
          mimeType: inv.mimeType,
          sizeBytes: inv.sizeBytes,
        },
      });
    } catch (err) {
      // The transaction rolled back; the blob written inside it (if any) must not stay behind.
      const blob = stored as StoredDocument | null;
      if (blob) await discardBlob(ctx, blob.storageKey);
      next(err);
    }
  },
);

router.patch(
  '/:id',
  requirePermission('purchases.manage'),
  check({ params: idParams, body: updateBody }),
  async (req, res, next) => {
    try {
      const id = req.params.id as string;
      const b = req.body as z.infer<typeof updateBody>;
      const has = <K extends keyof typeof b>(k: K) => b[k] !== undefined;
      const updated = await withTx(appPool(req), async (tx) => {
        const before = await getPurchase(tx, id, true);
        if (before.version !== b.version) throw staleVersion();
        const vendorId = b.vendorId ?? before.vendor_id;
        if (b.vendorId && b.vendorId !== before.vendor_id) await assertVendor(tx, b.vendorId);
        const invoice = has('invoiceNumber') ? (b.invoiceNumber ?? null) : before.invoice_number;
        if (vendorId !== before.vendor_id || invoice?.toLowerCase() !== before.invoice_number?.toLowerCase()) {
          await assertInvoiceFree(tx, vendorId, invoice, id);
        }
        await tx.query(
          `UPDATE purchases SET
             vendor_id = $2,
             invoice_number = CASE WHEN $3::boolean THEN $4 ELSE invoice_number END,
             po_number = CASE WHEN $5::boolean THEN $6 ELSE po_number END,
             purchase_date = COALESCE($7::date, purchase_date),
             tax_amount = COALESCE($8::numeric, tax_amount),
             total_amount = (SELECT COALESCE(sum(unit_price), 0) FROM purchase_items WHERE purchase_id = $1)
                            + COALESCE($8::numeric, tax_amount),
             remarks = CASE WHEN $9::boolean THEN $10 ELSE remarks END,
             version = version + 1
           WHERE id = $1`,
          [
            id, vendorId,
            has('invoiceNumber'), b.invoiceNumber ?? null,
            has('poNumber'), b.poNumber ?? null,
            b.purchaseDate ?? null, b.taxAmount ?? null,
            has('remarks'), b.remarks ?? null,
          ],
        );
        const after = await getPurchase(tx, id);
        await recordAudit(tx, {
          ...auditFields(req),
          action: 'purchase.update',
          recordType: 'purchase',
          recordId: id,
          previousValue: snapshot(before),
          newValue: snapshot(after),
        });
        return after;
      }).catch((err: unknown) => {
        throw mapDbError(err);
      });
      res.json(toDto(updated));
    } catch (err) {
      next(err);
    }
  },
);

router.post(
  '/:id/documents',
  requirePermission('documents.upload'),
  validate({ params: z.object({ id: z.string().uuid('Invalid id') }) }),
  singleFileUpload('document'),
  validate({ body: purchaseUploadFields }),
  uploadPurchaseDocument,
);

export default router;
