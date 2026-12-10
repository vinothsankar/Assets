import { Router } from 'express';
import { requirePermission } from '../../middleware/requirePermission.js';
import { appPool } from '../../middleware/session.js';
import { getDashboard } from './service.js';

const router = Router();

router.get('/', requirePermission('dashboard.view'), async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await getDashboard(appPool(req), req.auth!.user.id));
  } catch (err) {
    next(err);
  }
});

export default router;
