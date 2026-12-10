import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../../core/validate.js';
import { requireAuth } from '../../middleware/requirePermission.js';
import { appPool } from '../../middleware/session.js';

/** Global search across assets, employees and vendors (requirement 15.2). */
const router = Router();

const LIMIT = 10;
const query = z.object({
  q: z.string('Search text is required').trim().min(2, 'Search text must be at least 2 characters').max(100),
});

/** Escapes LIKE wildcards and lower-cases so the pattern matches the lower(...) expression indexes. */
const pattern = (s: string) => `%${s.toLowerCase().replace(/[\\%_]/g, '\\$&')}%`;

interface Group<T> {
  data: T[];
}

router.get('/', requireAuth, validate({ query }), async (req, res, next) => {
  try {
    const { q } = req.query as unknown as z.infer<typeof query>;
    const like = pattern(q);
    const pool = appPool(req);
    const can = (key: string) => req.auth!.permissions.has(key);

    const [assets, employees, vendors] = await Promise.all([
      can('assets.view')
        ? pool.query(
            `SELECT id, asset_tag AS "assetTag", name, brand, model, serial_number AS "serialNumber", status
               FROM assets
              WHERE lower(asset_tag) LIKE $1 OR lower(serial_number) LIKE $1 OR lower(name) LIKE $1
                 OR lower(brand) LIKE $1 OR lower(model) LIKE $1
              ORDER BY asset_tag LIMIT ${LIMIT}`,
            [like],
          )
        : null,
      can('employees.view')
        ? pool.query(
            `SELECT id, employee_code AS "employeeCode", full_name AS "fullName", work_email AS "workEmail", status
               FROM employees
              WHERE lower(full_name) LIKE $1 OR lower(employee_code) LIKE $1 OR lower(work_email) LIKE $1
              ORDER BY lower(full_name), id LIMIT ${LIMIT}`,
            [like],
          )
        : null,
      can('vendors.view')
        ? pool.query(
            `SELECT id, name, contact_person AS "contactPerson", email, is_active AS "isActive"
               FROM vendors
              WHERE lower(name) LIKE $1 OR lower(contact_person) LIKE $1
              ORDER BY lower(name), id LIMIT ${LIMIT}`,
            [like],
          )
        : null,
    ]);

    const group = (r: { rows: unknown[] } | null): Group<unknown> => ({ data: r ? r.rows : [] });
    res.json({ assets: group(assets), employees: group(employees), vendors: group(vendors) });
  } catch (err) {
    next(err);
  }
});

export default router;
