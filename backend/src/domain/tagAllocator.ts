import { AppError } from '../core/errors.js';
import { assertTx, type Tx } from '../db/tx.js';

export const MAX_TAGS_PER_REQUEST = 500;
export const MAX_TAG_NUMBER = 9999;

/** `<code>-NNNN`, zero-padded to four digits. */
export const formatAssetTag = (code: string, n: number): string => `${code}-${String(n).padStart(4, '0')}`;

/**
 * Issues n consecutive Asset_Tags for a category inside the caller's transaction.
 * The UPDATE takes a row lock on the category's counter until commit, so concurrent
 * creators in one category serialize and a rollback also rolls the counter back.
 * Nothing is changed when the request is rejected.
 */
export async function allocateAssetTags(tx: Tx, categoryId: string, n: number): Promise<string[]> {
  assertTx(tx);
  if (!Number.isInteger(n) || n < 1 || n > MAX_TAGS_PER_REQUEST) {
    throw AppError.validation({ quantity: `Quantity must be a whole number from 1 to ${MAX_TAGS_PER_REQUEST}` });
  }
  const { rows } = await tx.query<{ last_value: number; code: string }>(
    `UPDATE asset_id_counters c SET last_value = c.last_value + $2
       FROM asset_categories k
      WHERE c.category_id = $1 AND k.id = c.category_id
        AND k.is_active AND c.last_value + $2 <= ${MAX_TAG_NUMBER}
  RETURNING c.last_value, k.code`,
    [categoryId, n],
  );
  const r = rows[0];
  if (r) {
    const first = r.last_value - n + 1;
    return Array.from({ length: n }, (_, i) => formatAssetTag(r.code, first + i));
  }

  // Nothing was updated; work out why (no counter change has happened).
  const { rows: why } = await tx.query<{ is_active: boolean; last_value: number }>(
    `SELECT k.is_active, c.last_value
       FROM asset_categories k JOIN asset_id_counters c ON c.category_id = k.id
      WHERE k.id = $1`,
    [categoryId],
  );
  const w = why[0];
  if (!w) throw AppError.notFound('CATEGORY_NOT_FOUND', 'Category not found');
  if (!w.is_active) throw AppError.unprocessable('CATEGORY_INACTIVE', 'Category is inactive');
  throw AppError.conflict('TAG_LIMIT_REACHED', 'The asset tag limit for this category has been reached', {
    remaining: MAX_TAG_NUMBER - w.last_value,
  });
}
