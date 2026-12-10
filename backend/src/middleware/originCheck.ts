import type { RequestHandler } from 'express';
import { AppError } from '../core/errors.js';
import { UNSAFE_METHODS } from './csrf.js';

function originOf(value: string | undefined): string | null | undefined {
  if (!value) return undefined;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

/**
 * On unsafe methods the Origin header (Referer as fallback) must be in the CORS allowlist or
 * match the request's own host. Requests carrying neither header (non-browser clients) pass
 * here and are still protected by the session CSRF token.
 */
export function originCheck(allowlist: string[]): RequestHandler {
  const allowed = new Set(allowlist);
  return (req, _res, next) => {
    if (!UNSAFE_METHODS.has(req.method)) return next();
    const origin = req.get('origin');
    const candidate = origin !== undefined ? originOf(origin) : originOf(req.get('referer'));
    if (candidate === undefined) return next();
    const own = `${req.protocol}://${req.get('host')}`;
    if (candidate === null || (!allowed.has(candidate) && candidate !== own)) {
      return next(new AppError(403, 'ORIGIN_NOT_ALLOWED', 'Request origin is not allowed'));
    }
    next();
  };
}
