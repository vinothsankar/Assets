import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import { recordAudit } from '../../core/audit.js';
import { AppError } from '../../core/errors.js';
import { paginationShape, parsePagination, parseSort, toPage } from '../../core/pagination.js';
import { zodFields } from '../../core/validate.js';
import { withTx, type Tx } from '../../db/tx.js';
import { formatAmount, getDefaultCurrency } from '../../domain/money.js';
import { requirePermission } from '../../middleware/requirePermission.js';
import { appPool } from '../../middleware/session.js';

const router = Router();

// ---------- validation (422 with per-field reasons, requirements 8.1 and 8.2) ----------

const isRealDate = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

/** 15 alphanumeric characters in GSTIN layout (matches the vendors CHECK constraint). */
export const GST_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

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

const optEmail = z
  .string('Email must be text')
  .trim()
  .max(254, 'Email must be at most 254 characters')
  .nullish()
  .transform((v) => (v ? v : null))
  .refine((v) => v === null || z.string().email().safeParse(v).success, 'Email must be a valid email address');

const optWebsite = z
  .string('Website must be text')
  .trim()
  .max(200, 'Website must be at most 200 characters')
  .nullish()
  .transform((v) => (v ? v : null))
  .refine((v) => {
    if (v === null) return true;
    try {
      const u = new URL(v);
      return u.protocol === 'http:' || u.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Website must be a valid http or https URL');

const optGst = z
  .string('GST number must be text')
  .trim()
  .nullish()
  .transform((v) => (v ? v.toUpperCase() : null))
  .refine(
    (v) => v === null || (v.length === 15 && /^[0-9A-Z]{15}$/.test(v)),
    'GST number must be exactly 15 alphanumeric characters',
  )
  .refine((v) => v === null || v.length !== 15 || GST_PATTERN.test(v), 'GST number is not in a valid GSTIN format');

const fieldShape = {
  name: text('Name', 150),
  contactPerson: optText('Contact person', 100),
  email: optEmail,
  phone: optText('Phone', 20),
  address: optText('Address', 500),
  gstNumber: optGst,
  website: optWebsite,
  remarks: optText('Remarks', 1000),
};

const version = z.number('Version is required').int().min(1, 'Version is invalid');
const createBody = z.object(fieldShape);
const updateBody = z
  .object({ ...fieldShape, isActive: z.boolean('Active flag must be true or false'), version })
  .partial()
  .required({ version: true });
const idParams = z.object({ id: z.string('Vendor id is required').uuid('Vendor id is invalid') });

const dateQuery = (label: string) =>
  z.string().refine(isRealDate, `${label} must be a valid date (YYYY-MM-DD)`).optional();
const listQuery = z.object({
  ...paginationShape,
  q: z.string().trim().max(100).optional(),
  isActive: z.enum(['true', 'false']).optional(),
  sort: z.string().optional(),
});
const spendQuery = z
  .object({
    ...paginationShape,
    pageSize: z.coerce.number().int().min(1).max(200).default(25),
    from: dateQuery('From date'),
    to: dateQuery('To date'),
    sort: z.string().optional(),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { message: 'From date must not be after To date', path: ['from'] });
const assetsQuery = z.object({
  ...paginationShape,
  sort: z.string().optional(),
});

/** Like `validate`, but reports body problems as 422. Params and query problems stay 400. */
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

// ---------- persistence helpers ----------

interface VendorRow {
  id: string;
  name: string;
  contact_person: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  gst_number: string | null;
  website: string | null;
  remarks: string | null;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
  version: number;
}

const COLUMNS = `id, name, contact_person, email, phone, address, gst_number, website, remarks, is_active,
  created_at, updated_at, version`;

function toDto(r: VendorRow) {
  return {
    id: r.id,
    name: r.name,
    contactPerson: r.contact_person,
    email: r.email,
    phone: r.phone,
    address: r.address,
    gstNumber: r.gst_number,
    website: r.website,
    remarks: r.remarks,
    isActive: r.is_active,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    version: r.version,
  };
}

const snapshot = (r: VendorRow) => {
  const { id: _id, createdAt: _c, updatedAt: _u, ...rest } = toDto(r);
  return rest;
};

const auditFields = (req: Request) => ({
  userId: req.auth!.user.id,
  userEmail: req.auth!.user.email,
  ip: req.ip ?? null,
  userAgent: req.get('user-agent')?.slice(0, 500) ?? null,
  requestId: String(req.id),
});

async function getVendor(tx: Pick<Tx, 'query'>, id: string, lock = false): Promise<VendorRow> {
  const { rows } = await tx.query<VendorRow>(`SELECT ${COLUMNS} FROM vendors WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
  if (!rows[0]) throw AppError.notFound('VENDOR_NOT_FOUND', 'Vendor not found');
  return rows[0];
}

async function assertUniqueName(tx: Tx, name: string, exceptId?: string) {
  const { rows } = await tx.query(
    'SELECT 1 FROM vendors WHERE lower(name) = lower($1) AND ($2::uuid IS NULL OR id <> $2)',
    [name, exceptId ?? null],
  );
  if (rows.length) {
    throw AppError.conflict('DUPLICATE_VALUE', 'A vendor with this name already exists', {
      fields: { name: 'A vendor with this name already exists' },
    });
  }
}

const versionConflict = () =>
  AppError.conflict('VERSION_CONFLICT', 'The vendor was changed by someone else. Reload and try again.');

const likeEscape = (s: string) => `%${s.replace(/[\\%_]/g, '\\$&')}%`;

// ---------- routes ----------

const SORTS = {
  name: 'lower(v.name)',
  contactPerson: 'lower(v.contact_person)',
  createdAt: 'v.created_at',
  updatedAt: 'v.updated_at',
};

router.get('/', requirePermission('vendors.view'), check({ query: listQuery }), async (req, res, next) => {
  try {
    const q = req.query as unknown as z.infer<typeof listQuery>;
    const p = parsePagination(q);
    const sort = parseSort(q.sort, SORTS, { field: 'name' }, 'v.id');
    const where: string[] = [];
    const params: unknown[] = [];
    if (q.q) {
      params.push(likeEscape(q.q));
      where.push(`(v.name ILIKE $${params.length} OR v.contact_person ILIKE $${params.length})`);
    }
    if (q.isActive) {
      params.push(q.isActive === 'true');
      where.push(`v.is_active = $${params.length}`);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const pool = appPool(req);
    const total = await pool.query<{ n: string }>(`SELECT count(*) AS n FROM vendors v ${clause}`, params);
    const { rows } = await pool.query<VendorRow>(
      `SELECT v.* FROM vendors v ${clause}
        ORDER BY ${sort.orderBy} LIMIT ${p.limit} OFFSET ${p.offset}`,
      params,
    );
    res.json(toPage(rows.map(toDto), p, Number(total.rows[0]!.n)));
  } catch (err) {
    next(err);
  }
});

const SPEND_SORTS = {
  name: 'lower(v.name)',
  purchaseCount: 'purchase_count',
  totalSpend: 'total_spend',
};

/** Purchase count and spend (sum of unit price x quantity) per vendor and currency. Registered before /:id. */
router.get('/spend', requirePermission('vendors.view'), check({ query: spendQuery }), async (req, res, next) => {
  try {
    const q = req.query as unknown as z.infer<typeof spendQuery>;
    const p = parsePagination(q);
    const sort = parseSort(q.sort, SPEND_SORTS, { field: 'name' }, 'v.id');
    const pool = appPool(req);
    const defaultCurrency = await getDefaultCurrency(pool);
    const params: unknown[] = [defaultCurrency];
    const join: string[] = [];
    if (q.from) {
      params.push(q.from);
      join.push(`p.purchase_date >= $${params.length}::date`);
    }
    if (q.to) {
      params.push(q.to);
      join.push(`p.purchase_date <= $${params.length}::date`);
    }
    const on = ['p.vendor_id = v.id', ...join].join(' AND ');
    const base = `
      FROM vendors v
      LEFT JOIN purchases p ON ${on}
      LEFT JOIN purchase_items pi ON pi.purchase_id = p.id
      GROUP BY v.id, v.name, COALESCE(p.currency, $1::text)`;
    const total = await pool.query<{ n: string }>(`SELECT count(*) AS n FROM (SELECT 1 ${base}) t`, params);
    const { rows } = await pool.query<{
      vendor_id: string;
      vendor_name: string;
      currency: string;
      purchase_count: string;
      total_spend: string;
    }>(
      `SELECT v.id AS vendor_id, v.name AS vendor_name, COALESCE(p.currency, $1::text) AS currency,
              count(DISTINCT p.id) AS purchase_count,
              COALESCE(sum(pi.unit_price), 0)::numeric(18, 2) AS total_spend
       ${base}
       ORDER BY ${sort.orderBy} LIMIT ${p.limit} OFFSET ${p.offset}`,
      params,
    );
    res.json({
      ...toPage(
        rows.map((r) => ({
          vendorId: r.vendor_id,
          vendorName: r.vendor_name,
          currency: r.currency,
          purchaseCount: Number(r.purchase_count),
          totalSpend: r.total_spend,
          totalSpendFormatted: formatAmount(r.total_spend, r.currency),
        })),
        p,
        Number(total.rows[0]!.n),
      ),
      defaultCurrency,
      from: q.from ?? null,
      to: q.to ?? null,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/:id', requirePermission('vendors.view'), check({ params: idParams }), async (req, res, next) => {
  try {
    res.json(toDto(await getVendor(appPool(req), req.params.id as string)));
  } catch (err) {
    next(err);
  }
});

const ASSET_SORTS = {
  assetTag: 'a.asset_tag',
  name: 'lower(a.name)',
  status: 'a.status',
  purchaseDate: 'p.purchase_date',
};

/** Assets bought from this vendor (via purchase items), paginated (default 25, max 200). */
router.get(
  '/:id/assets',
  requirePermission('vendors.view'),
  check({ params: idParams, query: assetsQuery }),
  async (req, res, next) => {
    try {
      const id = req.params.id as string;
      const q = req.query as unknown as z.infer<typeof assetsQuery>;
      const pg = parsePagination(q);
      const sort = parseSort(q.sort, ASSET_SORTS, { field: 'assetTag' }, 'a.id', true);
      const pool = appPool(req);
      await getVendor(pool, id);
      const from = `FROM purchase_items pi
        JOIN purchases p ON p.id = pi.purchase_id
        JOIN assets a ON a.id = pi.asset_id
       WHERE p.vendor_id = $1`;
      const total = await pool.query<{ n: string }>(`SELECT count(*) AS n ${from}`, [id]);
      const { rows } = await pool.query<{
        id: string;
        asset_tag: string;
        name: string;
        brand: string | null;
        model: string | null;
        serial_number: string | null;
        status: string;
        condition: string;
        purchase_id: string;
        purchase_date: string;
        invoice_number: string | null;
        currency: string;
        unit_price: string;
      }>(
        `SELECT a.id, a.asset_tag, a.name, a.brand, a.model, a.serial_number, a.status, a.condition,
                p.id AS purchase_id, to_char(p.purchase_date, 'YYYY-MM-DD') AS purchase_date,
                p.invoice_number, p.currency, pi.unit_price
         ${from} ORDER BY ${sort.orderBy} LIMIT ${pg.limit} OFFSET ${pg.offset}`,
        [id],
      );
      res.json(
        toPage(
          rows.map((r) => ({
            id: r.id,
            assetTag: r.asset_tag,
            name: r.name,
            brand: r.brand,
            model: r.model,
            serialNumber: r.serial_number,
            status: r.status,
            condition: r.condition,
            purchaseId: r.purchase_id,
            purchaseDate: r.purchase_date,
            invoiceNumber: r.invoice_number,
            currency: r.currency,
            unitPrice: r.unit_price,
            unitPriceFormatted: formatAmount(r.unit_price, r.currency),
          })),
          pg,
          Number(total.rows[0]!.n),
        ),
      );
    } catch (err) {
      next(err);
    }
  },
);

router.post('/', requirePermission('vendors.manage'), check({ body: createBody }), async (req, res, next) => {
  try {
    const b = req.body as z.infer<typeof createBody>;
    const created = await withTx(appPool(req), async (tx) => {
      await assertUniqueName(tx, b.name);
      const ins = await tx.query<VendorRow>(
        `INSERT INTO vendors (name, contact_person, email, phone, address, gst_number, website, remarks)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${COLUMNS}`,
        [b.name, b.contactPerson, b.email, b.phone, b.address, b.gstNumber, b.website, b.remarks],
      );
      const row = ins.rows[0]!;
      await recordAudit(tx, {
        ...auditFields(req),
        action: 'vendor.create',
        recordType: 'vendor',
        recordId: row.id,
        newValue: snapshot(row),
      });
      return row;
    });
    res.status(201).json(toDto(created));
  } catch (err) {
    next(err);
  }
});

router.patch(
  '/:id',
  requirePermission('vendors.manage'),
  check({ params: idParams, body: updateBody }),
  async (req, res, next) => {
    try {
      const id = req.params.id as string;
      const b = req.body as z.infer<typeof updateBody>;
      const updated = await withTx(appPool(req), async (tx) => {
        const before = await getVendor(tx, id, true);
        if (before.version !== b.version) throw versionConflict();
        if (b.name !== undefined && b.name.toLowerCase() !== before.name.toLowerCase()) {
          await assertUniqueName(tx, b.name, id);
        }
        const has = <K extends keyof typeof b>(k: K) => b[k] !== undefined;
        const { rows } = await tx.query<VendorRow>(
          `UPDATE vendors SET
             name = COALESCE($2, name),
             contact_person = CASE WHEN $3::boolean THEN $4 ELSE contact_person END,
             email = CASE WHEN $5::boolean THEN $6 ELSE email END,
             phone = CASE WHEN $7::boolean THEN $8 ELSE phone END,
             address = CASE WHEN $9::boolean THEN $10 ELSE address END,
             gst_number = CASE WHEN $11::boolean THEN $12 ELSE gst_number END,
             website = CASE WHEN $13::boolean THEN $14 ELSE website END,
             remarks = CASE WHEN $15::boolean THEN $16 ELSE remarks END,
             is_active = COALESCE($17, is_active),
             version = version + 1
           WHERE id = $1 RETURNING ${COLUMNS}`,
          [
            id, b.name ?? null,
            has('contactPerson'), b.contactPerson ?? null,
            has('email'), b.email ?? null,
            has('phone'), b.phone ?? null,
            has('address'), b.address ?? null,
            has('gstNumber'), b.gstNumber ?? null,
            has('website'), b.website ?? null,
            has('remarks'), b.remarks ?? null,
            b.isActive ?? null,
          ],
        );
        const after = rows[0]!;
        await recordAudit(tx, {
          ...auditFields(req),
          action: 'vendor.update',
          recordType: 'vendor',
          recordId: id,
          previousValue: snapshot(before),
          newValue: snapshot(after),
        });
        return after;
      });
      res.json(toDto(updated));
    } catch (err) {
      next(err);
    }
  },
);

router.delete(
  '/:id',
  requirePermission('vendors.manage'),
  check({ params: idParams }),
  async (req, res, next) => {
    try {
      const id = req.params.id as string;
      await withTx(appPool(req), async (tx) => {
        const before = await getVendor(tx, id, true);
        const { rows } = await tx.query<{ n: string }>('SELECT count(*) AS n FROM purchases WHERE vendor_id = $1', [id]);
        const purchases = Number(rows[0]!.n);
        if (purchases > 0) {
          throw AppError.conflict(
            'VENDOR_HAS_PURCHASES',
            'This vendor has purchases and cannot be deleted. Mark it inactive instead.',
            { purchaseCount: purchases },
          );
        }
        await tx.query('DELETE FROM vendors WHERE id = $1', [id]);
        await recordAudit(tx, {
          ...auditFields(req),
          action: 'vendor.delete',
          recordType: 'vendor',
          recordId: id,
          previousValue: snapshot(before),
        });
      });
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  },
);

export default router;
