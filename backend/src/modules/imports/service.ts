import type pg from 'pg';
import { recordAudit, recordHistory } from '../../core/audit.js';
import { AppError } from '../../core/errors.js';
import { withTx, type Tx } from '../../db/tx.js';
import { allocateAssetTags } from '../../domain/tagAllocator.js';
import type { ImportKind } from './template.js';
import { validateRows, type RawRow, type RowError, type ValidRow } from './validate.js';

export const BATCH_TTL_MS = 60 * 60 * 1000;

export type CommitMode = 'all_or_nothing' | 'valid_only';

export interface Actor {
  userId: string;
  userEmail: string;
  ip: string | null;
  userAgent: string | null;
  requestId: string;
}

export interface PreviewResult {
  batchId: string;
  kind: ImportKind;
  expiresAt: Date;
  totalRows: number;
  validRows: number;
  errorRows: number;
  errors: RowError[];
  rows: RawRow[];
}

const errorRowCount = (errors: RowError[]) => new Set(errors.map((e) => e.row)).size;

/** Validates the rows and stores only an import_batches row. Assets, employees and counters stay untouched. */
export async function createPreview(
  pool: pg.Pool,
  kind: ImportKind,
  userId: string,
  originalName: string,
  rows: RawRow[],
): Promise<PreviewResult> {
  const { valid, errors } = await validateRows(pool, kind, rows);
  const summary = {
    totalRows: rows.length,
    validRows: valid.length,
    errorRows: errorRowCount(errors),
  };
  const { rows: ins } = await pool.query<{ id: string; expires_at: Date }>(
    `INSERT INTO import_batches (kind, uploaded_by, original_name, rows, errors, summary, expires_at)
     VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb, now() + ($7 || ' milliseconds')::interval)
     RETURNING id, expires_at`,
    [kind, userId, originalName.slice(0, 255), JSON.stringify(rows), JSON.stringify(errors), JSON.stringify(summary), String(BATCH_TTL_MS)],
  );
  return { batchId: ins[0]!.id, kind, expiresAt: ins[0]!.expires_at, ...summary, errors, rows };
}

interface BatchRow {
  id: string;
  kind: ImportKind;
  uploaded_by: string;
  status: string;
  rows: RawRow[];
  expired: boolean;
}

export interface CommitResult {
  batchId: string;
  kind: ImportKind;
  mode: CommitMode;
  savedCount: number;
  skippedCount: number;
  skipped: { row: number; reason: string }[];
  errors: RowError[];
}

export const permissionFor = (kind: ImportKind) => `${kind}.import`;

function skippedFrom(errors: RowError[]): { row: number; reason: string }[] {
  const byRow = new Map<number, string[]>();
  for (const e of errors) byRow.set(e.row, [...(byRow.get(e.row) ?? []), `${e.column}: ${e.reason}`]);
  return [...byRow.entries()].sort((a, b) => a[0] - b[0]).map(([row, reasons]) => ({ row, reason: reasons.join('; ') }));
}

export async function commitBatch(
  pool: pg.Pool,
  batchId: string,
  mode: CommitMode,
  actor: { id: string; email: string; permissions: ReadonlySet<string> },
  audit: Omit<Actor, 'userId' | 'userEmail'>,
): Promise<CommitResult> {
  return withTx(pool, async (tx) => {
    const { rows } = await tx.query<BatchRow>(
      `SELECT id, kind, uploaded_by, status, rows, (expires_at <= now()) AS expired
         FROM import_batches WHERE id = $1 FOR UPDATE`,
      [batchId],
    );
    const batch = rows[0];
    if (!batch || batch.uploaded_by !== actor.id) throw AppError.notFound('BATCH_NOT_FOUND', 'Import batch not found');
    if (!actor.permissions.has(permissionFor(batch.kind))) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to do this', {
        required: permissionFor(batch.kind),
      });
    }
    if (batch.status === 'committed') {
      throw AppError.conflict('ALREADY_COMMITTED', 'This import has already been committed');
    }
    if (batch.status !== 'previewed' || batch.expired) {
      throw new AppError(410, 'BATCH_EXPIRED', 'This import preview has expired. Upload the file again.');
    }

    // Revalidate against the current database state inside the transaction.
    const { valid, errors } = await validateRows(tx, batch.kind, batch.rows);
    if (mode === 'all_or_nothing' && errors.length > 0) {
      throw AppError.unprocessable(
        'IMPORT_HAS_ERRORS',
        'The import was not saved because some rows have errors. Fix them or import the valid rows only.',
        { errors, errorRows: errorRowCount(errors) },
      );
    }

    const ctx = { ...audit, userId: actor.id, userEmail: actor.email };
    if (batch.kind === 'assets') await insertAssets(tx, ctx, batchId, valid);
    else await insertEmployees(tx, ctx, batchId, valid);

    const skipped = skippedFrom(errors);
    const summary = {
      totalRows: batch.rows.length,
      validRows: valid.length,
      errorRows: skipped.length,
      savedCount: valid.length,
      mode,
    };
    await tx.query(
      `UPDATE import_batches SET status = 'committed', committed_at = now(), errors = $2::jsonb, summary = $3::jsonb
        WHERE id = $1`,
      [batchId, JSON.stringify(errors), JSON.stringify(summary)],
    );
    await recordAudit(tx, {
      ...ctx,
      action: `${batch.kind === 'assets' ? 'asset' : 'employee'}.import`,
      recordType: 'import_batch',
      recordId: batchId,
      newValue: summary,
    });
    return {
      batchId,
      kind: batch.kind,
      mode,
      savedCount: valid.length,
      skippedCount: skipped.length,
      skipped,
      errors,
    };
  }).catch((err: unknown) => {
    const e = err as { code?: string; constraint?: string };
    if (e?.code === '23505') {
      throw AppError.conflict('DUPLICATE_VALUE', 'A value in the import already exists. Preview the file again.', {
        constraint: e.constraint,
      });
    }
    throw err;
  });
}

type Ctx = Omit<Actor, never>;

async function insertAssets(tx: Tx, ctx: Ctx, batchId: string, valid: ValidRow[]) {
  // One allocation per category, in file order, so tags follow row order.
  const byCategory = new Map<string, ValidRow[]>();
  for (const r of valid) {
    const id = r.data.categoryId as string;
    byCategory.set(id, [...(byCategory.get(id) ?? []), r]);
  }
  const tagOf = new Map<number, string>();
  for (const [categoryId, list] of byCategory) {
    const tags = await allocateAssetTags(tx, categoryId, list.length);
    list.forEach((r, i) => tagOf.set(r.row, tags[i]!));
  }
  for (const r of valid) {
    const d = r.data as Record<string, any>;
    const tag = tagOf.get(r.row)!;
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO assets (asset_tag, category_id, name, brand, model, serial_number, specifications, condition,
         status, office_location_id, storage_location_id, warranty_start, warranty_expiry, remarks, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'available', $9, $10, $11, $12, $13, $14) RETURNING id`,
      [
        tag, d.categoryId, d.name, d.brand, d.model, d.serialNumber, d.specifications, d.condition,
        d.officeLocationId, d.storageLocationId, d.warrantyStart, d.warrantyExpiry, d.remarks, ctx.userId,
      ],
    );
    const id = rows[0]!.id;
    await recordHistory(tx, {
      assetId: id,
      eventType: 'imported',
      summary: `Asset ${tag} imported from Excel (row ${r.row})`,
      actorId: ctx.userId,
      toStatus: 'available',
      toLocationId: d.storageLocationId ?? d.officeLocationId,
      refType: 'import_batch',
      refId: batchId,
      details: { row: r.row },
    });
    await recordAudit(tx, {
      ...ctx,
      action: 'asset.create',
      recordType: 'asset',
      recordId: id,
      newValue: { assetTag: tag, name: d.name, serialNumber: d.serialNumber, importBatchId: batchId, row: r.row },
    });
  }
}

async function insertEmployees(tx: Tx, ctx: Ctx, batchId: string, valid: ValidRow[]) {
  for (const r of valid) {
    const d = r.data as Record<string, any>;
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO employees (employee_code, full_name, work_email, department_id, designation, location_id,
         joining_date, contact_number, status, remarks, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'active', $9, $10) RETURNING id`,
      [
        d.employeeCode, d.fullName, d.workEmail, d.departmentId, d.designation, d.locationId,
        d.joiningDate, d.contactNumber, d.remarks, ctx.userId,
      ],
    );
    await recordAudit(tx, {
      ...ctx,
      action: 'employee.create',
      recordType: 'employee',
      recordId: rows[0]!.id,
      newValue: { employeeCode: d.employeeCode, fullName: d.fullName, workEmail: d.workEmail, importBatchId: batchId, row: r.row },
    });
  }
}
