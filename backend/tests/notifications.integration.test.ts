import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { recomputeNotifications } from '../src/modules/notifications/service.js';
import { createTestApp } from './helpers/appFactory.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { appPool, ownerPool, truncateAndReseed } from './helpers/db.js';

// Task 15.4 (Requirements 10.1, 10.4, 10.5, 10.7, 10.8): end-to-end through the API.
const owner = ownerPool();
const pool = appPool();
let app: Awaited<ReturnType<typeof createTestApp>>;
let sa: Awaited<ReturnType<typeof authenticatedClient>>;
let u1: Awaited<ReturnType<typeof authenticatedClient>>;
let u2: Awaited<ReturnType<typeof authenticatedClient>>;
let cat: string;
let n = 0;

const q = async (sql: string, p: unknown[] = []) => (await owner.query(sql, p)).rows;
const setSetting = (k: string, v: unknown) =>
  q(
    `INSERT INTO application_settings (key, value) VALUES ($1, $2::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [k, JSON.stringify(v)],
  );
const dayOffset = async (d: number) =>
  (await q(`SELECT ((now() AT TIME ZONE 'Asia/Kolkata')::date + $1::int)::text AS d`, [d]))[0].d as string;

async function asset(o: { status?: string; expiry?: string | null } = {}) {
  const i = ++n;
  const status = o.status ?? 'available';
  const id = (
    await q(
      `INSERT INTO assets (asset_tag, category_id, name, condition, status, status_reason, serial_number, warranty_expiry)
       VALUES ($1, $2, 'Thing', 'good', $3, $4, $5, $6) RETURNING id`,
      [`I-${i}`, cat, status, status === 'retired' ? 'r' : null, `SN${i}`, o.expiry === undefined ? '2099-01-01' : o.expiry],
    )
  )[0].id as string;
  const vendor = (await q(`INSERT INTO vendors (name) VALUES ($1) RETURNING id`, [`V${i}`]))[0].id;
  const p = (
    await q(`INSERT INTO purchases (vendor_id, purchase_date, currency, total_amount) VALUES ($1, current_date, 'INR', 1) RETURNING id`, [vendor])
  )[0].id;
  await q(`INSERT INTO purchase_items (purchase_id, asset_id, unit_price, line_no) VALUES ($1, $2, 1, 1)`, [p, id]);
  return id;
}

const openKeys = async () =>
  (await q(`SELECT dedupe_key FROM notifications WHERE resolved_at IS NULL ORDER BY 1`)).map((r) => r.dedupe_key as string);
const refresh = async () => (await sa.post('/api/notifications/refresh')).body;

beforeAll(async () => {
  app = await createTestApp();
});
beforeEach(async () => {
  await truncateAndReseed(owner);
  sa = await authenticatedClient(app, await createUser(owner, { roleKey: 'super_admin' }));
  u1 = await authenticatedClient(app, await createUser(owner, { roleKey: 'viewer' }));
  u2 = await authenticatedClient(app, await createUser(owner, { roleKey: 'viewer' }));
  await setSetting('low_stock_threshold_default', 0);
  cat = (await q(`SELECT id FROM asset_categories WHERE code = 'LAP'`))[0].id;
});
afterAll(async () => {
  await pool.end();
  await owner.end();
});

async function seedAllSeven() {
  const dept = (await q(`INSERT INTO departments (name) VALUES ('D') RETURNING id`))[0].id;
  const emp = (
    await q(
      `INSERT INTO employees (employee_code, full_name, work_email, department_id, status)
       VALUES ('E1', 'Ann', 'ann@x.io', $1, 'active') RETURNING id`,
      [dept],
    )
  )[0].id;
  const user = (await q(`SELECT id FROM users LIMIT 1`))[0].id;
  const expiring = await asset({ expiry: await dayOffset(5) });
  const expired = await asset({ expiry: await dayOffset(-5) });
  const repair = await asset({ status: 'under_repair' });
  const noSerial = await asset();
  await q(`UPDATE assets SET serial_number = NULL WHERE id = $1`, [noSerial]);
  const held = await asset();
  const c = await owner.connect();
  try {
    await c.query('BEGIN');
    await c.query(
      `INSERT INTO asset_assignments (batch_id, asset_id, employee_id, assignment_date, assigned_by, condition_at_assignment, exit_flag, exit_flag_at)
       VALUES (gen_random_uuid(), $1, $2, current_date, $3, 'good', 'return_pending', now())`,
      [held, emp, user],
    );
    await c.query(`UPDATE assets SET status = 'assigned', assigned_employee_id = $2 WHERE id = $1`, [held, emp]);
    await c.query('COMMIT');
  } finally {
    c.release();
  }
  await q(`UPDATE employees SET status = 'resigned', exit_date = current_date WHERE id = $1`, [emp]);
  await setSetting('low_stock_threshold_default', 1);
  const mouse = (await q(`SELECT id FROM asset_categories WHERE code = 'MOU'`))[0].id;
  await setSetting('low_stock_thresholds', { [cat]: 0, [mouse]: 1 });
  return { expiring, expired, repair, noSerial, held, emp, mouse };
}

describe('notifications integration', () => {
  it('produces all seven types and exposes them through the API', async () => {
    const s = await seedAllSeven();
    await refresh();
    const res = await u1.get('/api/notifications?pageSize=100');
    expect(res.status).toBe(200);
    const types = new Set(res.body.data.map((d: { type: string }) => d.type));
    for (const t of [
      'warranty_expiring', 'warranty_expired', 'pending_return', 'resigned_with_assets',
      'under_repair', 'low_stock', 'missing_info',
    ]) {
      expect(types.has(t), t).toBe(true);
    }
    const keys = await openKeys();
    expect(keys).toEqual(expect.arrayContaining([
      `warranty_expiring:${s.expiring}`, `warranty_expired:${s.expired}`, `pending_return:${s.held}`,
      `resigned_with_assets:${s.emp}`, `under_repair:${s.repair}`, `low_stock:${s.mouse}`, `missing_info:${s.noSerial}`,
    ]));
    expect(res.body.unreadCount).toBe(res.body.total);
  });

  it('applies the warranty window and low-stock threshold settings on recompute', async () => {
    const a = await asset({ expiry: await dayOffset(45) });
    await refresh();
    expect(await openKeys()).not.toContain(`warranty_expiring:${a}`);
    await setSetting('warranty_expiry_days', 60);
    await refresh();
    expect(await openKeys()).toContain(`warranty_expiring:${a}`);
    await setSetting('warranty_expiry_days', 10);
    await refresh();
    expect(await openKeys()).not.toContain(`warranty_expiring:${a}`);

    await setSetting('low_stock_threshold_default', 2);
    await refresh();
    expect(await openKeys()).toContain(`low_stock:${cat}`); // 1 available < 2
    await setSetting('low_stock_thresholds', { [cat]: 1 });
    await refresh();
    expect(await openKeys()).not.toContain(`low_stock:${cat}`);
  });

  it('resolves on change, hides resolved notifications and does not duplicate on recompute', async () => {
    const a = await asset({ status: 'under_repair' });
    const first = await refresh();
    expect(first.created).toBeGreaterThanOrEqual(1);
    const again = await refresh();
    expect(again).toMatchObject({ created: 0, updated: 0, resolved: 0 });
    expect(await q(`SELECT 1 FROM notifications WHERE dedupe_key = $1`, [`under_repair:${a}`])).toHaveLength(1);

    await q(`UPDATE assets SET status = 'available' WHERE id = $1`, [a]);
    const res = await refresh();
    expect(res.resolved).toBe(1);
    const list = await u1.get('/api/notifications?includeDismissed=true');
    expect(list.body.data.map((d: { refId: string }) => d.refId)).not.toContain(a);
    expect(await q(`SELECT resolved_at FROM notifications WHERE dedupe_key = $1`, [`under_repair:${a}`])).toEqual([
      { resolved_at: expect.any(Date) },
    ]);
  });

  it('keeps read and dismissed state per user across recomputes', async () => {
    const a = await asset({ status: 'under_repair' });
    const b = await asset({ status: 'under_repair' });
    await refresh();
    const ids = (await q(`SELECT id, ref_id FROM notifications WHERE type = 'under_repair'`)) as { id: string; ref_id: string }[];
    const idA = ids.find((r) => r.ref_id === a)!.id;
    const idB = ids.find((r) => r.ref_id === b)!.id;
    await u1.post(`/api/notifications/${idA}/read`).expect(200);
    await u1.post(`/api/notifications/${idB}/dismiss`).expect(200);
    await refresh();
    const l1 = await u1.get('/api/notifications?type=under_repair');
    expect(l1.body.data).toHaveLength(1);
    expect(l1.body.data[0]).toMatchObject({ id: idA, isRead: true });
    const l2 = await u2.get('/api/notifications?type=under_repair');
    expect(l2.body.data).toHaveLength(2);
    expect(l2.body.data.every((d: { isRead: boolean; isDismissed: boolean }) => !d.isRead && !d.isDismissed)).toBe(true);
    expect(l2.body.unreadCount).toBe(2);
  });

  it('keeps existing notifications and states when a recompute fails midway', async () => {
    const a = await asset({ status: 'under_repair' });
    await refresh();
    const id = (await q(`SELECT id FROM notifications WHERE dedupe_key = $1`, [`under_repair:${a}`]))[0].id;
    await u1.post(`/api/notifications/${id}/read`).expect(200);
    await q(`UPDATE assets SET status = 'available' WHERE id = $1`, [a]); // would resolve it

    // Pool whose client fails on the resolve step, after the upsert has run in the transaction.
    const failing = {
      connect: async () => {
        const c = await pool.connect();
        const orig = c.query.bind(c) as (...args: unknown[]) => Promise<unknown>;
        (c as unknown as { query: unknown }).query = (text: unknown, ...rest: unknown[]) => {
          if (typeof text === 'string' && text.includes('SET resolved_at = now()')) {
            return Promise.reject(new Error('simulated failure'));
          }
          return orig(text, ...rest);
        };
        return c;
      },
    } as unknown as pg.Pool;
    await expect(recomputeNotifications(failing)).rejects.toThrow('simulated failure');

    expect(await openKeys()).toEqual([`under_repair:${a}`]);
    const list = await u1.get('/api/notifications?type=under_repair');
    expect(list.body.data[0]).toMatchObject({ id, isRead: true });

    await refresh(); // next run succeeds and resolves
    expect(await openKeys()).toEqual([]);
  });
});
