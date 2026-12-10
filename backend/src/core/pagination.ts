import { z } from 'zod';
import { AppError } from './errors.js';

export const DEFAULT_PAGE_SIZE = 25;
export const MAX_PAGE_SIZE = 200;

/** Zod fragment for list endpoints: spread into a query schema. */
export const paginationShape = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
};
export const paginationQuery = z.object(paginationShape);

export interface Pagination {
  page: number;
  pageSize: number;
  limit: number;
  offset: number;
}

/** Reads page and pageSize from a raw query object; invalid values give a 400. */
export function parsePagination(query: Record<string, unknown>, maxPageSize = MAX_PAGE_SIZE): Pagination {
  const schema = z.object({
    page: paginationShape.page,
    pageSize: z.coerce.number().int().min(1).max(maxPageSize).default(Math.min(DEFAULT_PAGE_SIZE, maxPageSize)),
  });
  const r = schema.safeParse({ page: query.page, pageSize: query.pageSize });
  if (!r.success) {
    const fields: Record<string, string> = {};
    for (const i of r.error.issues) fields[String(i.path[0])] ??= i.message;
    throw AppError.validation(fields);
  }
  const { page, pageSize } = r.data;
  return { page, pageSize, limit: pageSize, offset: (page - 1) * pageSize };
}

export interface Page<T> {
  data: T[];
  page: number;
  pageSize: number;
  total: number;
}

export function toPage<T>(data: T[], p: Pick<Pagination, 'page' | 'pageSize'>, total: number): Page<T> {
  return { data, page: p.page, pageSize: p.pageSize, total };
}

export interface SortSpec {
  column: string;
  direction: 'asc' | 'desc';
  /** Safe to interpolate: built only from whitelisted identifiers. */
  orderBy: string;
}

/**
 * Resolves `sort=field:asc|desc` against a whitelist mapping API field names to SQL
 * expressions. A missing, malformed or non-whitelisted value falls back to the default
 * sort (requirement 17.2); with `strict` (Asset lists, requirement 3.10) it is a 400.
 * `tieBreaker` keeps pagination stable.
 */
export function parseSort(
  raw: unknown,
  whitelist: Readonly<Record<string, string>>,
  fallback: { field: string; direction?: 'asc' | 'desc' },
  tieBreaker?: string,
  strict = false,
): SortSpec {
  let field = fallback.field;
  let direction: 'asc' | 'desc' = fallback.direction ?? 'asc';
  if (raw !== undefined && raw !== '') {
    const parts = typeof raw === 'string' ? raw.split(':') : [];
    const [f, d = 'asc'] = parts;
    const wellFormed = typeof raw === 'string' && parts.length <= 2 && (d === 'asc' || d === 'desc');
    if (wellFormed && Object.prototype.hasOwnProperty.call(whitelist, f ?? '')) {
      field = f!;
      direction = d as 'asc' | 'desc';
    } else if (strict) {
      if (typeof raw !== 'string') throw AppError.validation({ sort: 'Invalid sort value' });
      if (!wellFormed) throw AppError.validation({ sort: 'Sort must be field:asc or field:desc' });
      throw AppError.validation({ sort: `Cannot sort by "${f ?? ''}"` });
    }
  }
  const column = whitelist[field]!;
  const dir = direction.toUpperCase();
  const orderBy = tieBreaker && tieBreaker !== column ? `${column} ${dir}, ${tieBreaker} ${dir}` : `${column} ${dir}`;
  return { column, direction, orderBy };
}
