import type { RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { Env } from '../config/env.js';
import { AppError } from '../core/errors.js';

function limiter(limit: number, message: string): RequestHandler {
  return rateLimit({
    windowMs: 60_000,
    limit,
    standardHeaders: false,
    legacyHeaders: false,
    validate: false,
    handler: (req, _res, next) => {
      const reset = (req as { rateLimit?: { resetTime?: Date } }).rateLimit?.resetTime;
      const seconds = reset ? Math.max(1, Math.ceil((reset.getTime() - Date.now()) / 1000)) : 60;
      next(
        new AppError(429, 'RATE_LIMITED', message, { retryAfterSeconds: seconds }, {
          'Retry-After': String(seconds),
        }),
      );
    },
  });
}

/** 300 requests/min per IP over the whole API (configurable). */
export const globalRateLimit = (env: Env) =>
  limiter(env.RATE_LIMIT_GLOBAL_PER_MIN, 'Too many requests, please slow down');

/** 10 requests/min per IP on unsafe /api/auth routes (login, forgot, reset, ...). */
export function authRateLimit(env: Env): RequestHandler {
  const lim = limiter(env.RATE_LIMIT_AUTH_PER_MIN, 'Too many attempts, please try again later');
  return (req, res, next) => (req.method === 'POST' ? lim(req, res, next) : next());
}
