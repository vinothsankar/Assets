import { createHash } from 'node:crypto';
import type pg from 'pg';
import type { Env } from '../../config/env.js';
import { recordAudit, recordHistory, type AuditEntry } from '../../core/audit.js';
import { AppError } from '../../core/errors.js';
import { withTx, type Tx } from '../../db/tx.js';
import { getStorageDriver, newStorageKey, type StorageDriver } from '../../storage/driver.js';
import {
  documentRules,
  photoRules,
  safeFileName,
  validateUpload,
  type AllowedMime,
  type UploadRules,
} from '../../storage/fileValidation.js';

export const DOC_TYPES = ['invoice', 'warranty', 'other'] as const;
export type DocType = (typeof DOC_TYPES)[number];

export interface StorageContext {
  pool: pg.Pool;
  env: Env;
  actor: { id: string; email: string };
  /** ip, userAgent and requestId copied onto audit rows. */
  audit?: Pick<AuditEntry, 'ip' | 'userAgent' | 'requestId'>;
}

export interface UploadedFile {
  buffer: Buffer;
  originalName: string;
}

export interface StoredBlob {
  fileId: string;
  storageKey: string;
  mimeType: AllowedMime;
  sizeBytes: number;
}

/** Validates the bytes and writes the blob. Nothing touches the database yet. */
async function writeBlob(
  ctx: StorageContext,
  file: UploadedFile,
  rules: UploadRules,
): Promise<{ driver: StorageDriver; key: string; mime: AllowedMime; sha256: string }> {
  const mime = validateUpload(file, rules);
  const driver = await getStorageDriver(ctx.env);
  const key = newStorageKey();
  await driver.put(key, file.buffer, mime);
  return { driver, key, mime, sha256: createHash('sha256').update(file.buffer).digest('hex') };
}

async function insertStoredFile(
  tx: Tx,
  ctx: StorageContext,
  file: UploadedFile,
  w: { driver: StorageDriver; key: string; mime: AllowedMime; sha256: string },
): Promise<StoredBlob> {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO stored_files (storage_key, driver, original_name, mime_type, size_bytes, sha256, uploaded_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [w.key, w.driver.name, safeFileName(file.originalName), w.mime, file.buffer.length, w.sha256, ctx.actor.id],
  );
  return { fileId: rows[0]!.id, storageKey: w.key, mimeType: w.mime, sizeBytes: file.buffer.length };
}

async function discard(driver: StorageDriver, key: string): Promise<void> {
  try {
    await driver.delete(key);
  } catch {
    // Best effort: an unreferenced random-keyed blob is harmless and not reachable by any route.
  }
}

export interface StoreDocumentInput {
  file: UploadedFile;
  docType: DocType;
  title?: string | null;
  /** Exactly one owner is set by the caller (asset route or purchase route). */
  assetId?: string;
  purchaseId?: string;
}

export interface StoredDocument extends StoredBlob {
  id: string;
  docType: DocType;
  title: string | null;
  assetId: string | null;
  purchaseId: string | null;
}

/**
 * Reusable by the asset and purchase routes: validates the file, writes it, then inserts
 * `stored_files` + `asset_documents` (plus audit and asset history) in one transaction.
 * The blob is removed again if anything fails.
 *
 * Pass `tx` to join a caller-owned transaction (e.g. purchase creation). In that case the
 * caller must call `discardBlob(ctx, result.storageKey)` if its transaction later rolls back.
 */
export async function storeDocument(
  ctx: StorageContext,
  input: StoreDocumentInput,
  tx?: Tx,
): Promise<StoredDocument> {
  if (!input.assetId === !input.purchaseId) {
    throw new Error('storeDocument requires exactly one of assetId or purchaseId');
  }
  const w = await writeBlob(ctx, input.file, documentRules(ctx.env.MAX_UPLOAD_BYTES));
  const run = async (t: Tx): Promise<StoredDocument> => {
    const owner = input.assetId
      ? await t.query('SELECT 1 FROM assets WHERE id = $1 FOR SHARE', [input.assetId])
      : await t.query('SELECT 1 FROM purchases WHERE id = $1 FOR SHARE', [input.purchaseId]);
    if (owner.rowCount === 0) {
      throw AppError.notFound(input.assetId ? 'ASSET_NOT_FOUND' : 'PURCHASE_NOT_FOUND', 'Record not found');
    }
    const blob = await insertStoredFile(t, ctx, input.file, w);
    const title = input.title?.trim() || null;
    const { rows } = await t.query<{ id: string }>(
      `INSERT INTO asset_documents (asset_id, purchase_id, doc_type, file_id, title, uploaded_by)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [input.assetId ?? null, input.purchaseId ?? null, input.docType, blob.fileId, title, ctx.actor.id],
    );
    const id = rows[0]!.id;
    const doc: StoredDocument = {
      ...blob,
      id,
      docType: input.docType,
      title,
      assetId: input.assetId ?? null,
      purchaseId: input.purchaseId ?? null,
    };
    if (input.assetId) {
      await recordHistory(t, {
        assetId: input.assetId,
        eventType: 'document_added',
        actorId: ctx.actor.id,
        refType: 'document',
        refId: id,
        summary: `Document added (${input.docType}): ${safeFileName(input.file.originalName)}`,
      });
    }
    await recordAudit(t, {
      ...ctx.audit,
      userId: ctx.actor.id,
      userEmail: ctx.actor.email,
      action: 'document.upload',
      recordType: 'document',
      recordId: id,
      newValue: {
        docType: input.docType,
        assetId: doc.assetId,
        purchaseId: doc.purchaseId,
        fileName: safeFileName(input.file.originalName),
        mimeType: blob.mimeType,
        sizeBytes: blob.sizeBytes,
      },
    });
    return doc;
  };
  try {
    return tx ? await run(tx) : await withTx(ctx.pool, run);
  } catch (err) {
    await discard(w.driver, w.key);
    throw err;
  }
}

/** Removes a blob written by `storeDocument` when the caller's own transaction rolled back. */
export async function discardBlob(ctx: StorageContext, storageKey: string): Promise<void> {
  await discard(await getStorageDriver(ctx.env), storageKey);
}

/** Replaces an employee's profile photo (PNG or JPG, 2 MB max). Returns the new file id. */
export async function storeEmployeePhoto(
  ctx: StorageContext,
  employeeId: string,
  file: UploadedFile,
): Promise<{ fileId: string }> {
  const w = await writeBlob(ctx, file, photoRules(ctx.env.MAX_UPLOAD_BYTES));
  let oldKey: { key: string; driver: 'local' | 's3' } | null = null;
  try {
    const result = await withTx(ctx.pool, async (tx) => {
      const cur = await tx.query<{ profile_photo_file_id: string | null }>(
        'SELECT profile_photo_file_id FROM employees WHERE id = $1 FOR UPDATE',
        [employeeId],
      );
      if (cur.rowCount === 0) throw AppError.notFound('EMPLOYEE_NOT_FOUND', 'Employee not found');
      const blob = await insertStoredFile(tx, ctx, file, w);
      await tx.query('UPDATE employees SET profile_photo_file_id = $2 WHERE id = $1', [employeeId, blob.fileId]);
      const prev = cur.rows[0]!.profile_photo_file_id;
      if (prev) {
        const old = await tx.query<{ storage_key: string; driver: 'local' | 's3' }>(
          'SELECT storage_key, driver FROM stored_files WHERE id = $1',
          [prev],
        );
        // The old row is no longer referenced; delete it so the blob can be removed too.
        await tx.query('DELETE FROM stored_files WHERE id = $1', [prev]);
        oldKey = old.rows[0] ? { key: old.rows[0].storage_key, driver: old.rows[0].driver } : null;
      }
      await recordAudit(tx, {
        ...ctx.audit,
        userId: ctx.actor.id,
        userEmail: ctx.actor.email,
        action: 'employee.photo_upload',
        recordType: 'employee',
        recordId: employeeId,
        newValue: { fileId: blob.fileId, mimeType: blob.mimeType, sizeBytes: blob.sizeBytes },
      });
      return { fileId: blob.fileId };
    });
    if (oldKey) {
      const prev: { key: string; driver: 'local' | 's3' } = oldKey;
      await discard(await getStorageDriver(ctx.env, prev.driver), prev.key);
    }
    return result;
  } catch (err) {
    await discard(w.driver, w.key);
    throw err;
  }
}
