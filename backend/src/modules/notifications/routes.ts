import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../../core/errors.js';
import { paginationShape, parsePagination, toPage } from '../../core/pagination.js';
import { validate } from '../../core/validate.js';
import { requirePermission } from '../../middleware/requirePermission.js';
import { appPool } from '../../middleware/session.js';
import { recomputeNotifications } from './service.js';

/**
 * Notifications API (requirements 10.4, 10.5, 10.9). Notifications are shared rows; read and
 * dismissed state is stored per user in notification_states and never affects other users.
 */
const router = Router();

const TYPES = [
  'warranty_expiring',
  'warranty_expired',
  'pending_return',
  'resigned_with_assets',
  'under_repair',
  'low_stock',
  'missing_info',
] as const;

const listQuery = z.object({
  ...paginationShape,
  type: z.enum(TYPES).optional(),
  unread: z.enum(['true', 'false']).optional(),
  includeDismissed: z.enum(['true', 'false']).default('false'),
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Row {
  id: string;
  type: string;
  severity: string;
  title: string;
  message: string;
  ref_type: string | null;
  ref_id: string | null;
  created_at: Date;
  updated_at: Date;
  read_at: Date | null;
  dismissed_at: Date | null;
}

const toDto = (r: Row) => ({
  id: r.id,
  type: r.type,
  severity: r.severity,
  title: r.title,
  message: r.message,
  refType: r.ref_type,
  refId: r.ref_id,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  isRead: r.read_at !== null,
  readAt: r.read_at,
  isDismissed: r.dismissed_at !== null,
  dismissedAt: r.dismissed_at,
});

router.get('/', requirePermission('notifications.view'), validate({ query: listQuery }), async (req, res, next) => {
  try {
    const q = req.query as unknown as z.infer<typeof listQuery>;
    const p = parsePagination(q);
    const userId = req.auth!.user.id;
    const where = ['n.resolved_at IS NULL'];
    const params: unknown[] = [userId];
    if (q.type) {
      params.push(q.type);
      where.push(`n.type = $${params.length}`);
    }
    if (q.unread === 'true') where.push('s.read_at IS NULL');
    if (q.unread === 'false') where.push('s.read_at IS NOT NULL');
    if (q.includeDismissed !== 'true') where.push('s.dismissed_at IS NULL');
    const from = `FROM notifications n
      LEFT JOIN notification_states s ON s.notification_id = n.id AND s.user_id = $1`;
    const pool = appPool(req);
    const total = await pool.query<{ n: string }>(`SELECT count(*) AS n ${from} WHERE ${where.join(' AND ')}`, params);
    const { rows } = await pool.query<Row>(
      `SELECT n.id, n.type, n.severity, n.title, n.message, n.ref_type, n.ref_id, n.created_at, n.updated_at,
              s.read_at, s.dismissed_at
         ${from} WHERE ${where.join(' AND ')}
        ORDER BY n.created_at DESC, n.id DESC LIMIT ${p.limit} OFFSET ${p.offset}`,
      params,
    );
    // Unread badge: all open, undismissed, unread notifications for this user, independent of filters.
    const unread = await pool.query<{ n: string }>(
      `SELECT count(*) AS n ${from} WHERE n.resolved_at IS NULL AND s.read_at IS NULL AND s.dismissed_at IS NULL`,
      [userId],
    );
    res.json({ ...toPage(rows.map(toDto), p, Number(total.rows[0]!.n)), unreadCount: Number(unread.rows[0]!.n) });
  } catch (err) {
    next(err);
  }
});

async function setState(req: Parameters<typeof appPool>[0], id: string, column: 'read_at' | 'dismissed_at') {
  const pool = appPool(req);
  if (!UUID.test(id)) throw AppError.notFound('NOTIFICATION_NOT_FOUND', 'Notification not found');
  // Existing timestamps are kept (COALESCE) so repeated calls are idempotent.
  const { rows } = await pool.query<Row>(
    `WITH target AS (
       SELECT id FROM notifications WHERE id = $1 AND resolved_at IS NULL
     ), up AS (
       INSERT INTO notification_states (notification_id, user_id, ${column})
       SELECT id, $2, now() FROM target
       ON CONFLICT (notification_id, user_id) DO UPDATE
         SET ${column} = COALESCE(notification_states.${column}, EXCLUDED.${column})
       RETURNING notification_id, read_at, dismissed_at
     )
     SELECT n.id, n.type, n.severity, n.title, n.message, n.ref_type, n.ref_id, n.created_at, n.updated_at,
            up.read_at, up.dismissed_at
       FROM up JOIN notifications n ON n.id = up.notification_id`,
    [id, req.auth!.user.id],
  );
  if (!rows[0]) throw AppError.notFound('NOTIFICATION_NOT_FOUND', 'Notification not found');
  return toDto(rows[0]);
}

router.post('/refresh', requirePermission('notifications.manage'), async (req, res, next) => {
  try {
    res.json(await recomputeNotifications(appPool(req)));
  } catch (err) {
    next(err);
  }
});

router.post('/:id/read', requirePermission('notifications.view'), async (req, res, next) => {
  try {
    res.json(await setState(req, req.params.id as string, 'read_at'));
  } catch (err) {
    next(err);
  }
});

router.post('/:id/dismiss', requirePermission('notifications.view'), async (req, res, next) => {
  try {
    res.json(await setState(req, req.params.id as string, 'dismissed_at'));
  } catch (err) {
    next(err);
  }
});

export default router;
