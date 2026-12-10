import { Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { recordAudit } from '../../core/audit.js';
import { AppError } from '../../core/errors.js';
import { validate } from '../../core/validate.js';
import { withTx } from '../../db/tx.js';
import { requirePermission } from '../../middleware/requirePermission.js';
import { appPool } from '../../middleware/session.js';

/**
 * Typed settings API (requirements 13.2, 10.2, 10.3, 11.9). Each key has a fixed type and range;
 * unknown keys are rejected. Every changed key writes an audit entry in the same transaction.
 */
const router = Router();

const int = (label: string, min: number, max: number) =>
  z
    .number(`${label} must be a whole number`)
    .int(`${label} must be a whole number`)
    .min(min, `${label} must be between ${min} and ${max}`)
    .max(max, `${label} must be between ${min} and ${max}`);

const currency = z
  .string('Currency must be text')
  .regex(/^[A-Za-z]{3}$/, 'Currency must be a 3-letter ISO code')
  .transform((v) => v.toUpperCase());

const patchSchema = z
  .object({
    default_currency: currency,
    supported_currencies: z.array(currency, 'Supported currencies must be a list').min(1, 'Provide at least one currency').max(50),
    app_timezone: z.string('Timezone must be text').trim().min(1, 'Timezone is required').max(64),
    warranty_expiry_days: int('Warranty expiry days', 1, 365),
    low_stock_threshold_default: int('Low-stock threshold', 0, 1000),
    low_stock_thresholds: z.record(
      z.string().uuid('Category id is invalid'),
      int('Low-stock threshold', 0, 1000),
      'Low-stock thresholds must be an object keyed by category id',
    ),
    approval_workflow_enabled: z.boolean('Approval workflow must be true or false'),
    session_idle_minutes: int('Session idle timeout', 1, 1440),
    session_absolute_hours: int('Session absolute lifetime', 1, 168),
    notification_refresh_minutes: int('Notification refresh interval', 1, 1440),
    company_name: z.string('Company name must be text').trim().max(200, 'Company name must be at most 200 characters'),
    receipt_footer: z.string('Receipt footer must be text').trim().max(500, 'Receipt footer must be at most 500 characters'),
  })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one setting to change');

type Patch = z.infer<typeof patchSchema>;

const KEYS = [
  'default_currency', 'supported_currencies', 'app_timezone', 'warranty_expiry_days',
  'low_stock_threshold_default', 'low_stock_thresholds', 'approval_workflow_enabled',
  'session_idle_minutes', 'session_absolute_hours', 'notification_refresh_minutes',
  'company_name', 'receipt_footer',
] as const;

const DEFAULTS: Record<(typeof KEYS)[number], unknown> = {
  default_currency: 'INR',
  supported_currencies: ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD'],
  app_timezone: 'Asia/Kolkata',
  warranty_expiry_days: 30,
  low_stock_threshold_default: 2,
  low_stock_thresholds: {},
  approval_workflow_enabled: false,
  session_idle_minutes: 30,
  session_absolute_hours: 12,
  notification_refresh_minutes: 15,
  company_name: '',
  receipt_footer: '',
};

async function loadAll(db: Pick<pg.Pool, 'query'>): Promise<Record<string, unknown>> {
  const { rows } = await db.query<{ key: string; value: unknown }>(
    `SELECT key, value FROM application_settings WHERE key = ANY($1::text[])`,
    [KEYS],
  );
  const out: Record<string, unknown> = { ...DEFAULTS };
  for (const r of rows) out[r.key] = r.value;
  return out;
}

router.get('/', requirePermission('settings.view'), async (req, res, next) => {
  try {
    res.json({ settings: await loadAll(appPool(req)) });
  } catch (err) {
    next(err);
  }
});

router.patch('/', requirePermission('settings.manage'), validate({ body: patchSchema }), async (req, res, next) => {
  try {
    const patch = req.body as Patch;
    const settings = await withTx(appPool(req), async (tx) => {
      const before = await loadAll(tx);
      const errors: Record<string, string> = {};
      const supported = (patch.supported_currencies ?? before.supported_currencies) as string[];
      const nextDefault = (patch.default_currency ?? before.default_currency) as string;
      if ((patch.default_currency || patch.supported_currencies) && !supported.includes(nextDefault)) {
        errors[patch.default_currency ? 'default_currency' : 'supported_currencies'] =
          'Default currency must be one of the supported currencies';
      }
      if (patch.app_timezone) {
        const tz = await tx.query(`SELECT 1 FROM pg_timezone_names WHERE name = $1`, [patch.app_timezone]);
        if (!tz.rowCount) errors.app_timezone = 'Timezone must be a valid IANA name, for example Asia/Kolkata';
      }
      if (patch.low_stock_thresholds) {
        const ids = Object.keys(patch.low_stock_thresholds);
        if (ids.length) {
          const found = await tx.query<{ id: string }>(`SELECT id FROM asset_categories WHERE id = ANY($1::uuid[])`, [ids]);
          const known = new Set(found.rows.map((r) => r.id));
          const bad = ids.find((i) => !known.has(i));
          if (bad) errors.low_stock_thresholds = `Category ${bad} does not exist`;
        }
      }
      if (Object.keys(errors).length) {
        throw AppError.unprocessable('VALIDATION_ERROR', 'Validation failed', { fields: errors });
      }
      const after = { ...before };
      for (const [key, value] of Object.entries(patch) as [string, unknown][]) {
        if (JSON.stringify(before[key]) === JSON.stringify(value)) continue;
        await tx.query(
          `INSERT INTO application_settings (key, value, updated_by, updated_at) VALUES ($1, $2::jsonb, $3, now())
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
          [key, JSON.stringify(value), req.auth!.user.id],
        );
        after[key] = value;
        await recordAudit(tx, {
          userId: req.auth!.user.id,
          userEmail: req.auth!.user.email,
          ip: req.ip ?? null,
          userAgent: req.get('user-agent')?.slice(0, 500) ?? null,
          requestId: String(req.id),
          action: 'setting.update',
          recordType: 'setting',
          recordId: null,
          previousValue: { key, value: before[key] },
          newValue: { key, value },
        });
      }
      return after;
    });
    res.json({ settings });
  } catch (err) {
    next(err);
  }
});

export default router;
