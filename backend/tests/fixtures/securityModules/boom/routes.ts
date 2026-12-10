import { Router } from 'express';

const router = Router();
router.get('/fail', () => {
  throw new Error('kaboom at C:\\secret\\path SELECT * FROM users');
});

export default router;
