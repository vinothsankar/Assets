import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import { recordAudit, recordHistory } from '../../core/audit.js';
import { AppError } from '../../core/errors.js';
import { paginationShape, parsePagination, parseSort, toPage } from '../../core/pagination.js';
import { zodFields } from '../../core/validate.js';
import { withTx, type Tx } from '../../db/tx.js';
import { allocateAssetTags } from '../../domain/tagAllocator.js';
import { requirePermission } from '../../middleware/requirePermission.js';
import { appPool } from '../../middleware/session.js';
import statusRoutes from './statusRoutes.js';

const router = Router();
router.use(statusRoutes); // POST /bulk-update must be registered before the /:id routes

// ---------- validation (422 for bodies with per-field reasons; 400 for params/query) ----------

const isRealDate = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
const dateStr = (label: string) =>
  z.string(`${label} must be a date (YYYY-MM-DD)`).refine(isRealDate, `${label} must be a valid date (YYYY-MM-DD)`);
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

const CONDITIONS = ['new', 'good', 'fair', 'damaged'] as const;
const STATUSES = ['available', 'assigned', 'reserved', 'under_repair', 'lost', 'retired'] as const;
const version = z.number('Version is required').int().min(1, 'Version is invalid');

const fieldShape = {
  name: text('Name', 200),
  brand: optText('Brand', 100),
  model: optText('Model', 100),
  serialNumber: optText('Serial number', 100),
  specifications: optText('Specifications', 2000),
  description: optText('Description', 2000),
  condition: z.enum(CONDITIONS, 'Condition must be new, good, fair or damaged'),
  officeLocationId: uuid('Office location').nullish(),
  storageLocationId: uuid('Storage location').nullish(),
  warrantyStart: dateStr('Warranty start').nullish(),
  warrantyExpiry: dateStr('Warranty expiry').nullish(),
  remarks: optText('Remarks', 1000),
};

const createBody = z.object({
  ...fieldShape,
  categoryId: uuid('Category'),
  condition: fieldShape.condition.default('new'),
});
const updateBody = z
  .object({ ...fieldShape, version, categoryId: z.unknown().optional() })
  .partial()
  .required({ version: true });
const idParams = z.object({ id: uuid('Asset id') });
const listQuery = z.object({
  ...paginationShape,
  q: z.string().trim().max(100).optional(),
  categoryId: z.string().uuid('Category filter is invalid').optional(),
  vendorId: z.string().uuid('Vendor filter is invalid').optional(),
  locationId: z.string().uuid('Location filter is invalid').optional(),
  status: z.enum(STATUSES, 'Status filter is invalid').optional(),
  purchaseFrom: dateStr('Purchase from').optional(),
  purchaseTo: dateStr('Purchase to').optional(),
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

// ---------- persistence helpers ----------

interface AssetRow {
  id: string;
  asset_tag: string;
  category_id: string;
  category_name: string;
  category_code: string;
  name: string;
  brand: string | null;
  model: string | null;
  serial_number: string | null;
  specifications: string | null;
  description: string | null;
  condition: string;
  status: string;
  status_reason: string | null;
  assigned_employee_id: string | null;
  office_location_id: string | null;
  office_location_name: string | null;
  storage_location_id: string | null;
  storage_location_name: string | null;
  warranty_start: string | null;
  warranty_expiry: string | null;
  remarks: string | null;
  created_at: Date;
  updated_at: Date;
  version: number;
}

const SELECT = `SELECT a.id, a.asset_tag, a.category_id, k.name AS category_name, k.code AS category_code,
       a.name, a.brand, a.model, a.serial_number, a.specifications, a.description, a.condition, a.status,
       a.status_reason, a.assigned_employee_id,
       a.office_location_id, ol.name AS office_location_name,
       a.storage_location_id, sl.name AS storage_location_name,
       to_char(a.warranty_start, 'YYYY-MM-DD') AS warranty_start,
       to_char(a.warranty_expiry, 'YYYY-MM-DD') AS warranty_expiry,
       a.remarks, a.created_at, a.updated_at, a.version
  FROM assets a
  JOIN asset_categories k ON k.id = a.category_id
  LEFT JOIN asset_locations ol ON ol.id = a.office_location_id
  LEFT JOIN asset_locations sl ON sl.id = a.storage_location_id`;

function toDto(r: AssetRow) {
  return {
    id: r.id,
    assetTag: r.asset_tag,
    categoryId: r.category_id,
    category: r.category_name,
    categoryCode: r.category_code,
    name: r.name,
    brand: r.brand,
    model: r.model,
    serialNumber: r.serial_number,
    specifications: r.specifications,
    description: r.description,
    condition: r.condition,
    status: r.status,
    statusReason: r.status_reason,
    assignedEmployeeId: r.assigned_employee_id,
    officeLocationId: r.office_location_id,
    officeLocation: r.office_location_name,
    storageLocationId: r.storage_location_id,
    storageLocation: r.storage_location_name,
    warrantyStart: r.warranty_start,
    warrantyExpiry: r.warranty_expiry,
    remarks: r.remarks,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    version: r.version,
  };
}

const snapshot = (r: AssetRow) => {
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

async function getAsset(tx: Pick<Tx, 'query'>, id: string, lock = false): Promise<AssetRow> {
  const { rows } = await tx.query<AssetRow>(`${SELECT} WHERE a.id = $1${lock ? ' FOR UPDATE OF a' : ''}`, [id]);
  if (!rows[0]) throw AppError.notFound('ASSET_NOT_FOUND', 'Asset not found');
  return rows[0];
}

async function assertLocations(tx: Tx, f: { officeLocationId?: string | null; storageLocationId?: string | null }) {
  const errors: Record<string, string> = {};
  for (const [key, label] of [
    ['officeLocationId', 'Office location'],
    ['storageLocationId', 'Storage location'],
  ] as const) {
    const id = f[key];
    if (!id) continue;
    const { rows } = await tx.query('SELECT 1 FROM asset_locations WHERE id = $1', [id]);
    if (!rows.length) errors[key] = `${label} does not exist`;
  }
  if (Object.keys(errors).length) throw unprocessable(errors);
}

async function assertSerialFree(tx: Tx, serial: string | null | undefined, exceptId?: string) {
  if (!serial) return;
  const { rows } = await tx.query(
    'SELECT 1 FROM assets WHERE lower(serial_number) = lower($1) AND ($2::uuid IS NULL OR id <> $2)',
    [serial, exceptId ?? null],
  );
  if (rows.length) throw duplicateSerial();
}

const duplicateSerial = () =>
  AppError.conflict('DUPLICATE_SERIAL', 'An asset with this serial number already exists', {
    fields: { serialNumber: 'An asset with this serial number already exists' },
  });

/** Maps a race on the serial unique index to the same 409 as the pre-check. */
function mapDbError(err: unknown): unknown {
  const e = err as { code?: string; constraint?: string };
  if (e?.code === '23505' && e.constraint === 'assets_serial_uq') return duplicateSerial();
  return err;
}

function assertWarranty(start: string | null | undefined, expiry: string | null | undefined) {
  if (start && expiry && expiry < start) {
    throw unprocessable({ warrantyExpiry: 'Warranty expiry cannot be earlier than the warranty start' });
  }
}

const staleVersion = () =>
  AppError.conflict('STALE_VERSION', 'The asset was changed by someone else. Reload and try again.');

async function purchaseTablesExist(q: Pick<Tx, 'query'>): Promise<boolean> {
  const { rows } = await q.query<{ ok: boolean }>(
    `SELECT to_regclass('public.purchases') IS NOT NULL AND to_regclass('public.purchase_items') IS NOT NULL AS ok`,
  );
  return rows[0]!.ok;
}

// ---------- routes ----------

const SORTS = {
  assetTag: 'a.asset_tag',
  name: 'lower(a.name)',
  brand: 'lower(a.brand)',
  model: 'lower(a.model)',
  serialNumber: 'lower(a.serial_number)',
  category: 'lower(k.name)',
  status: 'a.status',
  condition: 'a.condition',
  warrantyExpiry: 'a.warranty_expiry',
  createdAt: 'a.created_at',
  updatedAt: 'a.updated_at',
};

router.get('/', requirePermission('assets.view'), check({ query: listQuery }), async (req, res, next) => {
  try {
    const q = req.query as unknown as z.infer<typeof listQuery>;
    const p = parsePagination(q);
    const sort = parseSort(q.sort, SORTS, { field: 'assetTag' }, 'a.id', true);
    const pool = appPool(req);
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (v: unknown) => {
      params.push(v);
      return `$${params.length}`;
    };
    if (q.q) {
      const like = add(`%${q.q.replace(/[\\%_]/g, '\\$&')}%`);
      where.push(
        `(a.asset_tag ILIKE ${like} OR a.serial_number ILIKE ${like} OR a.brand ILIKE ${like} OR a.model ILIKE ${like})`,
      );
    }
    if (q.categoryId) where.push(`a.category_id = ${add(q.categoryId)}`);
    if (q.status) where.push(`a.status = ${add(q.status)}`);
    if (q.locationId) {
      const l = add(q.locationId);
      where.push(`(a.office_location_id = ${l} OR a.storage_location_id = ${l})`);
    }
    // Vendor and purchase-date filters need the purchases tables (task 9.1); skipped until they exist.
    if ((q.vendorId || q.purchaseFrom || q.purchaseTo) && (await purchaseTablesExist(pool))) {
      const conds: string[] = [];
      if (q.vendorId) conds.push(`p.vendor_id = ${add(q.vendorId)}`);
      if (q.purchaseFrom) conds.push(`p.purchase_date >= ${add(q.purchaseFrom)}::date`);
      if (q.purchaseTo) conds.push(`p.purchase_date <= ${add(q.purchaseTo)}::date`);
      where.push(
        `EXISTS (SELECT 1 FROM purchase_items pi JOIN purchases p ON p.id = pi.purchase_id
                  WHERE pi.asset_id = a.id AND ${conds.join(' AND ')})`,
      );
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = await pool.query<{ n: string }>(
      `SELECT count(*) AS n FROM assets a JOIN asset_categories k ON k.id = a.category_id ${clause}`,
      params,
    );
    const { rows } = await pool.query<AssetRow>(
      `${SELECT} ${clause} ORDER BY ${sort.orderBy} LIMIT ${p.limit} OFFSET ${p.offset}`,
      params,
    );
    res.json(toPage(rows.map(toDto), p, Number(total.rows[0]!.n)));
  } catch (err) {
    next(err);
  }
});

router.get('/:id', requirePermission('assets.view'), check({ params: idParams }), async (req, res, next) => {
  try {
    res.json(toDto(await getAsset(appPool(req), req.params.id as string)));
  } catch (err) {
    next(err);
  }
});

interface HistoryRow {
  id: string;
  event_type: string;
  occurred_at: Date;
  actor_id: string | null;
  actor_name: string | null;
  employee_id: string | null;
  from_status: string | null;
  to_status: string | null;
  from_location_id: string | null;
  to_location_id: string | null;
  ref_type: string | null;
  ref_id: string | null;
  summary: string;
  details: unknown;
}

/** Timeline of everything that happened to the asset, newest first. */
router.get(
  '/:id/history',
  requirePermission('assets.view'),
  check({ params: idParams, query: z.object(paginationShape) }),
  async (req, res, next) => {
    try {
      const id = req.params.id as string;
      const p = parsePagination(req.query);
      const pool = appPool(req);
      await getAsset(pool, id);
      const total = await pool.query<{ n: string }>('SELECT count(*) AS n FROM asset_history WHERE asset_id = $1', [id]);
      const { rows } = await pool.query<HistoryRow>(
        `SELECT h.id, h.event_type, h.occurred_at, h.actor_id, u.full_name AS actor_name, h.employee_id,
                h.from_status, h.to_status, h.from_location_id, h.to_location_id, h.ref_type, h.ref_id,
                h.summary, h.details
           FROM asset_history h LEFT JOIN users u ON u.id = h.actor_id
          WHERE h.asset_id = $1
          ORDER BY h.occurred_at DESC, h.id DESC LIMIT ${p.limit} OFFSET ${p.offset}`,
        [id],
      );
      res.json(
        toPage(
          rows.map((h) => ({
            id: h.id,
            eventType: h.event_type,
            occurredAt: h.occurred_at,
            actorId: h.actor_id,
            actor: h.actor_name,
            employeeId: h.employee_id,
            fromStatus: h.from_status,
            toStatus: h.to_status,
            fromLocationId: h.from_location_id,
            toLocationId: h.to_location_id,
            refType: h.ref_type,
            refId: h.ref_id,
            summary: h.summary,
            details: h.details,
          })),
          p,
          Number(total.rows[0]!.n),
        ),
      );
    } catch (err) {
      next(err);
    }
  },
);

router.post('/', requirePermission('assets.create'), check({ body: createBody }), async (req, res, next) => {
  try {
    const b = req.body as z.infer<typeof createBody>;
    assertWarranty(b.warrantyStart, b.warrantyExpiry);
    const created = await withTx(appPool(req), async (tx) => {
      await assertLocations(tx, b);
      // Checked before the allocator so a rejected request never touches the counter.
      await assertSerialFree(tx, b.serialNumber);
      const [tag] = await allocateAssetTags(tx, b.categoryId, 1);
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO assets (asset_tag, category_id, name, brand, model, serial_number, specifications, description,
           condition, status, office_location_id, storage_location_id, warranty_start, warranty_expiry, remarks, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'available', $10, $11, $12, $13, $14, $15) RETURNING id`,
        [
          tag, b.categoryId, b.name, b.brand, b.model, b.serialNumber, b.specifications, b.description,
          b.condition, b.officeLocationId ?? null, b.storageLocationId ?? null,
          b.warrantyStart ?? null, b.warrantyExpiry ?? null, b.remarks, req.auth!.user.id,
        ],
      );
      const row = await getAsset(tx, ins.rows[0]!.id);
      await recordHistory(tx, {
        assetId: row.id,
        eventType: 'created',
        summary: `Asset ${row.asset_tag} created`,
        actorId: req.auth!.user.id,
        toStatus: row.status,
        toLocationId: row.storage_location_id ?? row.office_location_id,
      });
      await recordAudit(tx, {
        ...auditFields(req),
        action: 'asset.create',
        recordType: 'asset',
        recordId: row.id,
        newValue: snapshot(row),
      });
      return row;
    }).catch((err: unknown) => {
      throw mapDbError(err);
    });
    res.status(201).json(toDto(created));
  } catch (err) {
    next(err);
  }
});

router.patch(
  '/:id',
  requirePermission('assets.update'),
  check({ params: idParams, body: updateBody }),
  async (req, res, next) => {
    try {
      const id = req.params.id as string;
      const b = req.body as z.infer<typeof updateBody>;
      if (b.categoryId !== undefined) throw unprocessable({ categoryId: 'Category cannot be changed' });
      const updated = await withTx(appPool(req), async (tx) => {
        const before = await getAsset(tx, id, true);
        if (before.version !== b.version) throw staleVersion();
        const has = <K extends keyof typeof b>(k: K) => b[k] !== undefined;
        assertWarranty(
          has('warrantyStart') ? b.warrantyStart : before.warranty_start,
          has('warrantyExpiry') ? b.warrantyExpiry : before.warranty_expiry,
        );
        await assertLocations(tx, {
          officeLocationId: b.officeLocationId !== before.office_location_id ? b.officeLocationId : undefined,
          storageLocationId: b.storageLocationId !== before.storage_location_id ? b.storageLocationId : undefined,
        });
        if (has('serialNumber') && (b.serialNumber ?? null)?.toLowerCase() !== before.serial_number?.toLowerCase()) {
          await assertSerialFree(tx, b.serialNumber, id);
        }
        await tx.query(
          `UPDATE assets SET
             name = COALESCE($2, name), condition = COALESCE($3, condition),
             brand = CASE WHEN $4::boolean THEN $5 ELSE brand END,
             model = CASE WHEN $6::boolean THEN $7 ELSE model END,
             serial_number = CASE WHEN $8::boolean THEN $9 ELSE serial_number END,
             specifications = CASE WHEN $10::boolean THEN $11 ELSE specifications END,
             description = CASE WHEN $12::boolean THEN $13 ELSE description END,
             office_location_id = CASE WHEN $14::boolean THEN $15::uuid ELSE office_location_id END,
             storage_location_id = CASE WHEN $16::boolean THEN $17::uuid ELSE storage_location_id END,
             warranty_start = CASE WHEN $18::boolean THEN $19::date ELSE warranty_start END,
             warranty_expiry = CASE WHEN $20::boolean THEN $21::date ELSE warranty_expiry END,
             remarks = CASE WHEN $22::boolean THEN $23 ELSE remarks END,
             version = version + 1
           WHERE id = $1`,
          [
            id, b.name ?? null, b.condition ?? null,
            has('brand'), b.brand ?? null,
            has('model'), b.model ?? null,
            has('serialNumber'), b.serialNumber ?? null,
            has('specifications'), b.specifications ?? null,
            has('description'), b.description ?? null,
            has('officeLocationId'), b.officeLocationId ?? null,
            has('storageLocationId'), b.storageLocationId ?? null,
            has('warrantyStart'), b.warrantyStart ?? null,
            has('warrantyExpiry'), b.warrantyExpiry ?? null,
            has('remarks'), b.remarks ?? null,
          ],
        );
        const after = await getAsset(tx, id);
        const prev = snapshot(before) as Record<string, unknown>;
        const next = snapshot(after) as Record<string, unknown>;
        const changed = Object.keys(next).filter(
          (k) => k !== 'version' && JSON.stringify(prev[k]) !== JSON.stringify(next[k]),
        );
        await recordHistory(tx, {
          assetId: id,
          eventType: 'updated',
          summary: changed.length ? `Asset updated: ${changed.join(', ')}` : 'Asset saved without changes',
          actorId: req.auth!.user.id,
          details: { changed },
        });
        await recordAudit(tx, {
          ...auditFields(req),
          action: 'asset.update',
          recordType: 'asset',
          recordId: id,
          previousValue: prev,
          newValue: next,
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

// Assets are never deleted (requirement 3.x): no DELETE route is registered; the database also forbids it.

export default router;
