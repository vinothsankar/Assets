import { timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';
import { AppError } from '../core/errors.js';
import { isPublicPath } from './session.js';

export const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Synchronizer-token check for authenticated unsafe requests (403 CSRF_INVALID). */
export const csrf: RequestHandler = (req, _res, next) => {
  if (!UNSAFE_METHODS.has(req.method) || isPublicPath(req) || !req.auth) return next();
  const sent = req.get('x-csrf-token');
  if (!sent || !safeEqual(sent, req.auth.csrfToken)) {
    return next(new AppError(403, 'CSRF_INVALID', 'Invalid or missing CSRF token'));
  }
  next();
};
