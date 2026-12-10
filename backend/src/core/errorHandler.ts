import type { ErrorRequestHandler } from 'express';
import { AppError } from './errors.js';

interface PgLikeError {
  code: string;
  constraint?: string;
  detail?: string;
  column?: string;
  message?: string;
}

function isPgError(err: unknown): err is PgLikeError {
  return (
    typeof err === 'object' &&
    err !== null &&
    typeof (err as { code?: unknown }).code === 'string' &&
    /^[0-9A-Z]{5}$/.test((err as { code: string }).code)
  );
}

function camel(s: string): string {
  return s.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
}

/** Extracts the column name from `Key (lower(col::text))=(...)` without reading the value. */
function fieldFromDetail(detail: string | undefined): string | undefined {
  const m = detail?.match(/^Key \((.+?)\)=\(/);
  if (!m) return undefined;
  const inner = m[1]!.match(/[a-z_][a-z0-9_]*/gi)?.find((w) => !['lower', 'text', 'varchar'].includes(w.toLowerCase()));
  return inner ? camel(inner) : undefined;
}

const UNIQUE_CODES: Record<string, string> = {
  assets_serial_uq: 'DUPLICATE_SERIAL',
  asg_one_active_per_asset: 'ASSET_ALREADY_ASSIGNED',
};

/** Maps a Postgres error to an AppError, or null when it is not one we translate. */
export function mapPgError(err: unknown): AppError | null {
  if (!isPgError(err)) return null;
  const constraint = err.constraint;
  switch (err.code) {
    case '23505': {
      const code = (constraint && UNIQUE_CODES[constraint]) ?? 'DUPLICATE_VALUE';
      const field = fieldFromDetail(err.detail);
      const details: Record<string, unknown> = {};
      if (field) details.field = field;
      if (constraint) details.constraint = constraint;
      return new AppError(409, code, 'A record with the same value already exists', details);
    }
    case '23503':
      return new AppError(409, 'IN_USE', 'The record is referenced by other records');
    case '23514':
      return new AppError(422, 'CONSTRAINT_VIOLATION', 'The data violates a business constraint', constraint ? { constraint } : undefined);
    case '23502':
      return new AppError(422, 'CONSTRAINT_VIOLATION', 'A required value is missing', err.column ? { field: camel(err.column) } : undefined);
    case 'P0001':
      if (err.message === 'ILLEGAL_STATUS_TRANSITION') {
        return new AppError(409, 'ILLEGAL_STATUS_TRANSITION', 'The status change is not allowed');
      }
      if (err.message === 'LAST_SUPER_ADMIN') {
        return new AppError(409, 'LAST_SUPER_ADMIN', 'At least one active Super_Admin is required');
      }
      return null;
    case '42501':
      return new AppError(403, 'FORBIDDEN', 'The operation is not permitted');
    case '40001':
    case '40P01':
    case '55P03':
      return new AppError(503, 'RETRY_LATER', 'The service is busy, please retry', undefined, { 'Retry-After': '1' });
    default:
      if (err.code.startsWith('22')) {
        return new AppError(400, 'BAD_REQUEST', 'Invalid input value');
      }
      return null;
  }
}

function bodyParserError(err: unknown): AppError | null {
  if (typeof err !== 'object' || err === null) return null;
  const e = err as { type?: unknown; status?: unknown };
  if (e.type === 'entity.too.large') return new AppError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large');
  if (e.type === 'entity.parse.failed') return new AppError(400, 'BAD_REQUEST', 'Malformed JSON body');
  if (typeof e.status === 'number' && e.status >= 400 && e.status < 500) {
    return new AppError(e.status, 'BAD_REQUEST', 'Bad request');
  }
  return null;
}

export interface ErrorHandlerOptions {
  /** When true, error responses never include stack traces or internal details. */
  production: boolean;
}

/** Central error handler. Error format: { error: { code, message, details?, requestId } }. */
export function createErrorHandler(opts: ErrorHandlerOptions): ErrorRequestHandler {
  return (err: unknown, req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const mapped = err instanceof AppError ? err : (mapPgError(err) ?? bodyParserError(err));
    if (mapped) {
      if (mapped.status >= 500) req.log?.error({ err }, 'request failed');
      for (const [k, v] of Object.entries(mapped.headers ?? {})) res.setHeader(k, v);
      let details = mapped.details;
      if (details && opts.production && 'constraint' in details) {
        const rest = Object.fromEntries(Object.entries(details).filter(([k]) => k !== 'constraint'));
        details = Object.keys(rest).length ? rest : undefined;
      }
      res.status(mapped.status).json({
        error: {
          code: mapped.code,
          message: mapped.message,
          ...(details ? { details } : {}),
          requestId: req.id,
        },
      });
      return;
    }
    req.log?.error({ err }, 'unhandled error');
    res.status(500).json({
      error: {
        code: 'INTERNAL',
        message: 'Unexpected error',
        requestId: req.id,
        ...(opts.production ? {} : { details: { stack: err instanceof Error ? err.stack : String(err) } }),
      },
    });
  };
}
