import type { NextFunction, Request, Response } from 'express';

/**
 * In-process change notifier. Code that commits a change to assets, assignments, employees,
 * categories or settings calls `notifyChange()` after the commit; the scheduler (started from
 * server.ts) listens and recomputes notifications shortly afterwards. Without a listener
 * (tests, CLI) the call is a no-op.
 */
type Listener = () => void;
const listeners = new Set<Listener>();

export function onChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function notifyChange(): void {
  for (const l of listeners) {
    try {
      l();
    } catch {
      // A listener must never break the request that triggered it.
    }
  }
}

/** Path prefixes (below /api) whose successful writes can change a notification condition. */
export const WATCHED_PREFIXES = [
  '/assets',
  '/assignments',
  '/returns',
  '/reassignments',
  '/employees',
  '/categories',
  '/settings',
  '/purchases',
  '/stock',
  '/maintenance',
  '/imports',
  '/approvals',
];

/**
 * Express middleware: fires `notifyChange()` once a mutating request to a watched prefix has
 * finished with a 2xx response. Handlers respond only after their transaction committed, so the
 * notification always follows the commit.
 */
export function changeNotifier(req: Request, res: Response, next: NextFunction): void {
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
    const path = req.path;
    if (WATCHED_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`))) {
      res.on('finish', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) notifyChange();
      });
    }
  }
  next();
}
