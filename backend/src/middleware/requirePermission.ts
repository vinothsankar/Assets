import type { RequestHandler } from 'express';
import { AppError } from '../core/errors.js';

/** 401 without a session, 403 FORBIDDEN (details.required) when the role lacks the key. */
export function requirePermission(key: string): RequestHandler {
  return Object.assign(permissionGuard(key), { permissionKey: key });
}

function permissionGuard(key: string): RequestHandler {
  return (req, _res, next) => {
    if (!req.auth) {
      return next(new AppError(401, 'UNAUTHENTICATED', 'Authentication required'));
    }
    if (!req.auth.permissions.has(key)) {
      req.log?.warn(
        { userId: req.auth.user.id, role: req.auth.user.roleKey, required: key, path: req.path },
        'permission denied',
      );
      return next(new AppError(403, 'FORBIDDEN', 'You do not have permission to do this', { required: key }));
    }
    next();
  };
}

/** Any authenticated user. */
export const requireAuth: RequestHandler = (req, _res, next) => {
  if (!req.auth) return next(new AppError(401, 'UNAUTHENTICATED', 'Authentication required'));
  next();
};
