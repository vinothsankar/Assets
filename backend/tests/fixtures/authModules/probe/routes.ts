import { Router } from 'express';
import { requirePermission } from '../../../../src/middleware/requirePermission.js';

const router = Router();
router.get('/ping', requirePermission('users.manage'), (_req, res) => {
  res.json({ ok: true });
});
export default router;
