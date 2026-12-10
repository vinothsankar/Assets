import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startNotificationScheduler } from '../src/jobs/notificationScheduler.js';
import { changeNotifier, notifyChange } from '../src/modules/notifications/changeNotifier.js';
import { recomputeNotifications, resolveThresholds } from '../src/modules/notifications/service.js';
import { appPool, ownerPool, truncateAndReseed } from './helpers/db.js';

// Task 15.1 (Requirements 10.1-10.4, 10.6-10.8).
const owner = ownerPool();
const app = appPool();
let dept: string;
let cat: string;
let userId: string;
let counter = 0;

const q = async (sql: string, p: unknown[] = []) => (await owner.query(sql, p)).rows;

async function asset(o: {
  status?: string; serial?: string | null; expiry?: string | null; purchase?: boolean; cat?: string;
} = {}) {
  const n = ++counter;
  const status = o.status ?? 'available';
  const id = (
    await q(
      `INSERT INTO assets (asset_tag, category_id, name, condition, status, status_reason, serial_number, warranty_expiry)
       VALUES ($1, $2, 'Thing', 'good', $3, $4, $5, $6) RETURNING id`,
      [
        `T-${n}`, o.cat ?? cat, status, status === 'retired' || status === 'lost' ? 'r' : null,
        o.serial === undefined ? `SN${n}` : o.serial,
        o.expiry === undefined ? '2099-01-01' : o.expiry,
      ],
    )
  )[0].id as string;
  if (o.purchase !== false) {
    const vendor = (await q(`INSERT INTO vendors (name) VALUES ($1) RETURNING id`, [`V${n}`]))[0].id;
    const p = (
      await q(
        `INSERT INTO purchases (vendor_id, purchase_date, currency, total_amount) VALUES ($1, current_date, 'INR', 1) RETURNING id`,
        [vendor],
      )
    )[0].id;
    await q(`INSERT INTO purchase_items (purchase_id, asset_id, unit_price, line_no) VALUES ($1, $2, 1, 1)`, [p, id]);
  }
  return id;
}
const dayOffset = async (d: number) => (await q(`SELECT ((now() AT TIME ZONE 'Asia/Kolkata')::date + $1::int)::text AS d`, [d]))[0].d as string;
const open = async () =>
  (await q(`SELECT dedupe_key FROM notifications WHERE resolved_at IS NULL ORDER BY 1`)).map((r) => r.dedupe_key as string);
const setSetting = (k: string, v: unknown) =>
  q(`INSERT INTO application_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [k, JSON.stringify(v)]);

beforeAll(async () => {
  await truncateAndReseed(owner);
});
afterAll(async () => {
  await app.end();
  await owner.end();
});
beforeEach(async () => {
  await truncateAndReseed(owner);
  userId = (await q(
    `INSERT INTO users (email, password_hash, full_name, role_id) SELECT 'u@x.io', 'x', 'U', id FROM roles LIMIT 1 RETURNING id`,
  ))[0].id;
  dept = (await q(`INSERT INTO departments (name) VALUES ('Notif Dept') RETURNING id`))[0].id;
  // Threshold 0 keeps low stock quiet unless a test wants it.
  await setSetting('low_stock_threshold_default', 0);
  cat = (await q(`SELECT id FROM asset_categories WHERE code = 'LAP'`))[0].id;
});

describe('resolveThresholds', () => {
  it('uses defaults for missing or out-of-range values', () => {
    const t = resolveThresholds({ warrantyDays: 0, lowStockDefault: 1001, lowStockByCategory: { a: -1, b: 3 } });
    expect(t.warrantyDays).toBe(30);
    expect(t.lowStockDefault).toBe(2);
    expect([...t.lowStockByCategory]).toEqual([['b', 3]]);
    expect(resolveThresholds({ warrantyDays: 365, lowStockDefault: 0 })).toMatchObject({ warrantyDays: 365, lowStockDefault: 0 });
  });
});

describe('recomputeNotifications', () => {
  it('creates warranty expiring/expired notifications with boundaries and ignores retired for expired', async () => {
    const today = await asset({ expiry: await dayOffset(0) });
    const edge = await asset({ expiry: await dayOffset(30) });
    const beyond = await asset({ expiry: await dayOffset(31) });
    const past = await asset({ expiry: await dayOffset(-1) });
    await asset({ expiry: await dayOffset(-1), status: 'retired' });
    await recomputeNotifications(app);
    expect(await open()).toEqual(
      [`warranty_expiring:${today}`, `warranty_expiring:${edge}`, `warranty_expired:${past}`].sort(),
    );
    expect(await open()).not.toContain(`warranty_expiring:${beyond}`);
  });

  it('honours the configured warranty window', async () => {
    const a = await asset({ expiry: await dayOffset(60) });
    await setSetting('warranty_expiry_days', 90);
    await recomputeNotifications(app);
    expect(await open()).toEqual([`warranty_expiring:${a}`]);
  });

  it('covers pending return, resigned with assets, under repair', async () => {
    const emp = (
      await q(
        `INSERT INTO employees (employee_code, full_name, work_email, department_id, status)
         VALUES ('E1', 'Ann', 'ann@x.io', $1, 'active') RETURNING id`,
        [dept],
      )
    )[0].id;
    const a = await asset();
    const repair = await asset({ status: 'under_repair' });
    const user = userId;
    const c = await owner.connect();
    try {
      await c.query('BEGIN');
      await c.query(
        `INSERT INTO asset_assignments (batch_id, asset_id, employee_id, assignment_date, assigned_by, condition_at_assignment, exit_flag, exit_flag_at)
         VALUES (gen_random_uuid(), $1, $2, current_date, $3, 'good', 'return_pending', now())`,
        [a, emp, user],
      );
      await c.query(`UPDATE assets SET status = 'assigned', assigned_employee_id = $2 WHERE id = $1`, [a, emp]);
      await c.query('COMMIT');
    } finally {
      c.release();
    }
    await q(`UPDATE employees SET status = 'resigned', exit_date = current_date WHERE id = $1`, [emp]);
    await recomputeNotifications(app);
    expect(await open()).toEqual(
      [`pending_return:${a}`, `resigned_with_assets:${emp}`, `under_repair:${repair}`].sort(),
    );
  });

  it('computes low stock per category with a per-category override', async () => {
    const other = (await q(`SELECT id FROM asset_categories WHERE code = 'MOU'`))[0].id;
    await setSetting('low_stock_thresholds', { [cat]: 2, [other]: 5 });
    await asset(); // Laptop: 1 available < 2
    await recomputeNotifications(app);
    expect(await open()).toEqual([`low_stock:${cat}`, `low_stock:${other}`].sort()); // Laptop 1 < 2, Mouse 0 < 5
    await asset();
    await recomputeNotifications(app);
    expect(await open()).toEqual([`low_stock:${other}`]); // Laptop: 2 is not below 2
  });

  it('reports missing information only for non-retired assets', async () => {
    const full = await asset();
    const noSerial = await asset({ serial: null });
    const noExpiry = await asset({ expiry: null });
    const noPurchase = await asset({ purchase: false });
    await asset({ serial: null, status: 'retired' });
    await recomputeNotifications(app);
    const keys = await open();
    expect(keys).toContain(`missing_info:${noSerial}`);
    expect(keys).toContain(`missing_info:${noExpiry}`);
    expect(keys).toContain(`missing_info:${noPurchase}`);
    expect(keys).not.toContain(`missing_info:${full}`);
    expect(keys.filter((k) => k.startsWith('missing_info:'))).toHaveLength(3);
  });

  it('is idempotent, keeps per-user state, and resolves when the condition clears', async () => {
    const a = await asset({ status: 'under_repair' });
    await recomputeNotifications(app);
    const user = userId;
    const id = (await q(`SELECT id FROM notifications WHERE dedupe_key = $1`, [`under_repair:${a}`]))[0].id;
    await q(`INSERT INTO notification_states (notification_id, user_id, read_at) VALUES ($1, $2, now())`, [id, user]);

    const second = await recomputeNotifications(app);
    expect(second).toMatchObject({ created: 0, resolved: 0 });
    expect(await q(`SELECT 1 FROM notifications`)).toHaveLength(1);
    expect(await q(`SELECT 1 FROM notification_states WHERE notification_id = $1 AND read_at IS NOT NULL`, [id])).toHaveLength(1);

    await q(`UPDATE assets SET status = 'available' WHERE id = $1`, [a]);
    await recomputeNotifications(app);
    expect(await open()).not.toContain(`under_repair:${a}`);
    const row = (await q(`SELECT resolved_at FROM notifications WHERE id = $1`, [id]))[0];
    expect(row.resolved_at).not.toBeNull();

    // Condition returns: a new open notification, the resolved record stays.
    await q(`UPDATE assets SET status = 'under_repair' WHERE id = $1`, [a]);
    await recomputeNotifications(app);
    expect(await q(`SELECT 1 FROM notifications WHERE dedupe_key = $1`, [`under_repair:${a}`])).toHaveLength(2);
    expect(await open()).toContain(`under_repair:${a}`);
  });

  it('keeps existing notifications when a recompute fails', async () => {
    const a = await asset({ status: 'under_repair' });
    await recomputeNotifications(app);
    const broken = { connect: async () => { throw new Error('db down'); } } as never;
    await expect(recomputeNotifications(broken)).rejects.toThrow('db down');
    expect(await open()).toEqual([`under_repair:${a}`]);
  });
});

describe('scheduler and change notifier', () => {
  const logger = { debug: vi.fn(), error: vi.fn() } as never;

  it('runs at start, on the interval, debounced after changes, and logs failures without stopping', async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      const recompute = vi.fn(async () => {
        calls++;
        if (calls === 2) throw new Error('boom');
        return { created: 0, updated: 0, resolved: 0, total: 0 };
      });
      const s = startNotificationScheduler({ pool: app, logger, intervalMs: 1000, debounceMs: 100, recompute });
      await vi.advanceTimersByTimeAsync(0);
      expect(recompute).toHaveBeenCalledTimes(1);

      notifyChange();
      notifyChange();
      await vi.advanceTimersByTimeAsync(100);
      expect(recompute).toHaveBeenCalledTimes(2); // failed run is swallowed

      await vi.advanceTimersByTimeAsync(1000);
      expect(recompute.mock.calls.length).toBeGreaterThanOrEqual(3); // retried on the next interval
      s.stop();
      const n = recompute.mock.calls.length;
      notifyChange();
      await vi.advanceTimersByTimeAsync(5000);
      expect(recompute).toHaveBeenCalledTimes(n);
    } finally {
      vi.useRealTimers();
    }
  });

  it('middleware fires only after a successful mutating request to a watched path', async () => {
    const seen = vi.fn();
    const { onChange } = await import('../src/modules/notifications/changeNotifier.js');
    const off = onChange(seen);
    const a = express();
    a.use('/api', changeNotifier);
    a.post('/api/assets', (_req, res) => void res.status(201).json({}));
    a.post('/api/employees', (_req, res) => void res.status(422).json({}));
    a.get('/api/assets', (_req, res) => void res.json({}));
    a.post('/api/other', (_req, res) => void res.json({}));
    await request(a).get('/api/assets');
    await request(a).post('/api/employees');
    await request(a).post('/api/other');
    expect(seen).not.toHaveBeenCalled();
    await request(a).post('/api/assets');
    expect(seen).toHaveBeenCalledTimes(1);
    off();
  });
});

