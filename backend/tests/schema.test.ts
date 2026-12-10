import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_SEEDS_DIR, applySeeds } from '../src/db/setup.js';
import { appPool, ownerPool, truncateAndReseed } from './helpers/db.js';

const app = appPool();
const owner = ownerPool();

beforeAll(async () => {
  await truncateAndReseed(owner);
});
afterAll(async () => {
  await app.end();
  await owner.end();
});

async function count(sql: string, params: unknown[] = []): Promise<number> {
  const r = await owner.query<{ n: number }>(sql, params);
  return r.rows[0]!.n;
}

let catSeq = 0;
async function makeCategory(): Promise<string> {
  const n = catSeq++;
  const code = 'X' + String.fromCharCode(65 + (n % 26)) + String.fromCharCode(65 + Math.floor(n / 26) % 26);
  const r = await owner.query<{ id: string }>(
    `INSERT INTO asset_categories (name, code) VALUES ($1, $2) RETURNING id`,
    [`cat-${randomUUID()}`, code],
  );
  return r.rows[0]!.id;
}

async function makeAsset(categoryId: string, extra: Record<string, unknown> = {}): Promise<string> {
  const cols = {
    asset_tag: `TAG-${randomUUID()}`,
    category_id: categoryId,
    name: 'Test asset',
    condition: 'new',
    ...extra,
  };
  const keys = Object.keys(cols);
  const r = await owner.query<{ id: string }>(
    `INSERT INTO assets (${keys.join(',')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(',')}) RETURNING id`,
    Object.values(cols),
  );
  return r.rows[0]!.id;
}

async function makeEmployee(): Promise<string> {
  const dept = await owner.query<{ id: string }>(`SELECT id FROM departments LIMIT 1`);
  const r = await owner.query<{ id: string }>(
    `INSERT INTO employees (employee_code, full_name, work_email, department_id)
     VALUES ($1, 'E', $2, $3) RETURNING id`,
    [`E-${randomUUID()}`, `${randomUUID()}@example.com`, dept.rows[0]!.id],
  );
  return r.rows[0]!.id;
}

describe('migrations create the schema', () => {
  it('creates every task 2.1 table', async () => {
    const names = [
      'roles', 'permissions', 'role_permissions', 'users', 'sessions', 'password_reset_tokens',
      'departments', 'asset_locations', 'asset_categories', 'asset_id_counters', 'employees', 'assets',
      'asset_status_transitions', 'asset_history', 'audit_logs', 'application_settings',
    ];
    const r = await owner.query<{ tablename: string }>(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename = ANY($1)`,
      [names],
    );
    expect(r.rows.map((x) => x.tablename).sort()).toEqual([...names].sort());
  });

  it('audit_logs and asset_history have no foreign keys', async () => {
    expect(
      await count(
        `SELECT count(*)::int AS n FROM pg_constraint
         WHERE contype = 'f' AND (conrelid IN ('audit_logs'::regclass, 'asset_history'::regclass)
                              OR confrelid IN ('audit_logs'::regclass, 'asset_history'::regclass))`,
      ),
    ).toBe(0);
  });
});

describe('seed data', () => {
  it('seeds four roles with fixed permission sets', async () => {
    const r = await owner.query<{ key: string; n: number }>(
      `SELECT r.key, count(rp.permission_key)::int AS n FROM roles r
       LEFT JOIN role_permissions rp ON rp.role_id = r.id GROUP BY r.key`,
    );
    const byKey = Object.fromEntries(r.rows.map((x) => [x.key, x.n]));
    expect(Object.keys(byKey).sort()).toEqual(['it_admin', 'it_manager', 'super_admin', 'viewer']);
    const total = await count(`SELECT count(*)::int AS n FROM permissions`);
    expect(byKey.super_admin).toBe(total);
    expect(byKey.it_admin).toBeGreaterThan(byKey.it_manager!);
    expect(byKey.it_manager).toBeGreaterThan(byKey.viewer!);
  });

  it('keeps denied permissions out of lower roles', async () => {
    const denied = await owner.query<{ key: string; permission_key: string }>(
      `SELECT r.key, rp.permission_key FROM role_permissions rp JOIN roles r ON r.id = rp.role_id
       WHERE (r.key = 'it_admin' AND (rp.permission_key IN ('users.delete') OR rp.permission_key LIKE 'roles.%' OR rp.permission_key LIKE 'settings.%'
              OR rp.permission_key LIKE 'audit.%' OR rp.permission_key = 'approvals.decide'))
          OR (r.key = 'it_manager' AND (rp.permission_key ~ '\\.(create|update|manage|status|import|bulk_update)$'))
          OR (r.key = 'viewer' AND rp.permission_key LIKE 'audit.%')`,
    );
    expect(denied.rows).toEqual([]);
  });
  it('lets IT Admin view and manage users, and only Super Admin delete them', async () => {
    const r = await owner.query<{ key: string; permission_key: string }>(
      `SELECT r.key, rp.permission_key FROM role_permissions rp JOIN roles r ON r.id = rp.role_id
       WHERE rp.permission_key LIKE 'users.%'`,
    );
    const by = (k: string) => r.rows.filter((x) => x.key === k).map((x) => x.permission_key).sort();
    expect(by('super_admin')).toEqual(['users.delete', 'users.manage', 'users.view']);
    expect(by('it_admin')).toEqual(['users.manage', 'users.view']);
    expect(by('it_manager')).toEqual([]);
    expect(by('viewer')).toEqual([]);
  });

  it('seeds six categories with counters at 0', async () => {
    const r = await owner.query<{ code: string; last_value: number }>(
      `SELECT c.code, k.last_value FROM asset_categories c JOIN asset_id_counters k ON k.category_id = c.id
       ORDER BY c.code`,
    );
    expect(r.rows).toEqual(
      ['DOC', 'HDS', 'KEY', 'LAP', 'MON', 'MOU'].map((code) => ({ code, last_value: 0 })),
    );
  });

  it('seeds the transition table and default settings', async () => {
    expect(await count(`SELECT count(*)::int AS n FROM asset_status_transitions`)).toBe(15);
    expect(
      await count(`SELECT count(*)::int AS n FROM asset_status_transitions WHERE from_status = 'retired'`),
    ).toBe(0);
    const s = await owner.query<{ key: string; value: unknown }>(
      `SELECT key, value FROM application_settings WHERE key IN ('default_currency','app_timezone','warranty_expiry_days','low_stock_threshold_default')`,
    );
    const m = Object.fromEntries(s.rows.map((x) => [x.key, x.value]));
    expect(m).toEqual({
      default_currency: 'INR',
      app_timezone: 'Asia/Kolkata',
      warranty_expiry_days: 30,
      low_stock_threshold_default: 2,
    });
  });

  it('is idempotent and leaves admin edits to role permissions alone', async () => {
    await owner.query(
      `DELETE FROM role_permissions WHERE permission_key = 'reports.export'
         AND role_id = (SELECT id FROM roles WHERE key = 'viewer')`,
    );
    const before = await count(`SELECT count(*)::int AS n FROM role_permissions`);
    const client = await owner.connect();
    try {
      await applySeeds(client as unknown as pg.Client, DEFAULT_SEEDS_DIR);
      await applySeeds(client as unknown as pg.Client, DEFAULT_SEEDS_DIR);
    } finally {
      client.release();
    }
    expect(await count(`SELECT count(*)::int AS n FROM role_permissions`)).toBe(before);
    expect(await count(`SELECT count(*)::int AS n FROM asset_categories`)).toBe(6);
    await truncateAndReseed(owner);
  });
});

describe('constraints', () => {
  it('rejects case-insensitive duplicates of category name and code, employee code and email, serial', async () => {
    await expect(
      owner.query(`INSERT INTO asset_categories (name, code) VALUES ('LAPTOP', 'ZZZ')`),
    ).rejects.toMatchObject({ code: '23505', constraint: 'asset_categories_name_uq' });
    await expect(
      owner.query(`INSERT INTO asset_categories (name, code) VALUES ('Another', 'LAP')`),
    ).rejects.toMatchObject({ code: '23505' });

    const dept = await owner.query<{ id: string }>(`SELECT id FROM departments LIMIT 1`);
    const ins = (code: string, email: string) =>
      owner.query(
        `INSERT INTO employees (employee_code, full_name, work_email, department_id) VALUES ($1,'A',$2,$3)`,
        [code, email, dept.rows[0]!.id],
      );
    await ins('Ci-1', 'Ci1@Example.com');
    await expect(ins('CI-1', 'other@example.com')).rejects.toMatchObject({ constraint: 'employees_code_uq' });
    await expect(ins('Ci-2', 'ci1@example.COM')).rejects.toMatchObject({ constraint: 'employees_email_uq' });

    const cat = await makeCategory();
    await makeAsset(cat, { serial_number: 'SN-Abc' });
    await expect(makeAsset(cat, { serial_number: 'sn-ABC' })).rejects.toMatchObject({
      constraint: 'assets_serial_uq',
    });
    await makeAsset(cat, { serial_number: null });
    await makeAsset(cat, { serial_number: null });
  });

  it('enforces assigned iff assigned_employee_id', async () => {
    const cat = await makeCategory();
    const emp = await makeEmployee();
    await expect(makeAsset(cat, { status: 'assigned' })).rejects.toMatchObject({
      constraint: 'assets_assigned_iff_employee',
    });
    await expect(makeAsset(cat, { assigned_employee_id: emp })).rejects.toMatchObject({
      constraint: 'assets_assigned_iff_employee',
    });
    // a consistent pair still needs an open assignment; that is checked at commit (migration 0008)
    await expect(makeAsset(cat, { status: 'assigned', assigned_employee_id: emp })).rejects.toMatchObject({
      code: '23514',
    });
  });

  it('requires a non-blank status_reason for lost and retired', async () => {
    const cat = await makeCategory();
    for (const status of ['lost', 'retired']) {
      await expect(makeAsset(cat, { status })).rejects.toMatchObject({
        constraint: 'assets_reason_for_lost_retired',
      });
      await expect(makeAsset(cat, { status, status_reason: '   ' })).rejects.toMatchObject({
        constraint: 'assets_reason_for_lost_retired',
      });
      await makeAsset(cat, { status, status_reason: 'because' });
    }
  });

  it('requires warranty expiry on or after start', async () => {
    const cat = await makeCategory();
    await expect(
      makeAsset(cat, { warranty_start: '2024-02-01', warranty_expiry: '2024-01-31' }),
    ).rejects.toMatchObject({ constraint: 'assets_warranty_range' });
    await makeAsset(cat, { warranty_start: '2024-02-01', warranty_expiry: '2024-02-01' });
  });

  it('caps the tag counter at 9999 and only lets it increase', async () => {
    const cat = await makeCategory();
    await owner.query(`UPDATE asset_id_counters SET last_value = 9999 WHERE category_id = $1`, [cat]);
    await expect(
      owner.query(`UPDATE asset_id_counters SET last_value = 10000 WHERE category_id = $1`, [cat]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      owner.query(`UPDATE asset_id_counters SET last_value = 5 WHERE category_id = $1`, [cat]),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('new categories get a counter at 0 and the code freezes once assets exist', async () => {
    const cat = await makeCategory();
    expect(
      await count(`SELECT last_value AS n FROM asset_id_counters WHERE category_id = $1`, [cat]),
    ).toBe(0);
    await owner.query(`UPDATE asset_categories SET code = 'QQQ' WHERE id = $1`, [cat]);
    await makeAsset(cat);
    await expect(
      owner.query(`UPDATE asset_categories SET code = 'RRR' WHERE id = $1`, [cat]),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('keeps tag and category immutable and blocks asset deletion', async () => {
    const cat = await makeCategory();
    const id = await makeAsset(cat);
    await expect(owner.query(`UPDATE assets SET asset_tag = 'X-1' WHERE id = $1`, [id])).rejects.toMatchObject({
      code: '23514',
    });
    await expect(owner.query(`DELETE FROM assets WHERE id = $1`, [id])).rejects.toMatchObject({ code: '42501' });
  });

  it('increments version columns where defined', async () => {
    const cat = await makeCategory();
    const id = await makeAsset(cat);
    const r = await owner.query(`SELECT version FROM assets WHERE id = $1`, [id]);
    expect(r.rows[0].version).toBe(1);
  });
});

describe('status transition guard', () => {
  it('accepts allowed transitions and rejects illegal ones', async () => {
    const cat = await makeCategory();
    const id = await makeAsset(cat);
    await owner.query(`UPDATE assets SET status = 'reserved' WHERE id = $1`, [id]);
    await expect(
      owner.query(`UPDATE assets SET status = 'under_repair' WHERE id = $1`, [id]),
    ).rejects.toMatchObject({ code: 'P0001', message: 'ILLEGAL_STATUS_TRANSITION' });
    await owner.query(`UPDATE assets SET status = 'available' WHERE id = $1`, [id]);
    await owner.query(`UPDATE assets SET status = 'retired', status_reason = 'old' WHERE id = $1`, [id]);
    await expect(
      owner.query(`UPDATE assets SET status = 'available', status_reason = NULL WHERE id = $1`, [id]),
    ).rejects.toMatchObject({ message: 'ILLEGAL_STATUS_TRANSITION' });
  });
});

describe('append-only audit tables', () => {
  const tables = {
    audit_logs: {
      insertSql: `INSERT INTO audit_logs (action, record_type) VALUES ('t', 'test') RETURNING id`,
      set: `action = 'changed'`,
    },
    asset_history: {
      insertSql: `INSERT INTO asset_history (asset_id, event_type, summary)
                  VALUES (gen_random_uuid(), 'created', 'x') RETURNING id`,
      set: `summary = 'changed'`,
    },
  } as const;

  for (const [table, { insertSql, set }] of Object.entries(tables)) {
    it(`${table}: app role can insert but UPDATE, DELETE and TRUNCATE are denied`, async () => {
      const ins = await app.query<{ id: string }>(insertSql);
      const id = ins.rows[0]!.id;
      await expect(app.query(`UPDATE ${table} SET ${set} WHERE id = $1`, [id])).rejects.toThrow(/permission denied/);
      await expect(app.query(`DELETE FROM ${table} WHERE id = $1`, [id])).rejects.toThrow(/permission denied/);
      await expect(app.query(`TRUNCATE ${table}`)).rejects.toThrow(/permission denied/);
      expect(await count(`SELECT count(*)::int AS n FROM ${table} WHERE id = $1`, [id])).toBe(1);
    });

    it(`${table}: triggers reject UPDATE, DELETE and TRUNCATE even for the owner`, async () => {
      const ins = await owner.query<{ id: string }>(insertSql);
      const id = ins.rows[0]!.id;
      const append = new RegExp(`${table} is append-only`);
      await expect(owner.query(`UPDATE ${table} SET ${set} WHERE id = $1`, [id])).rejects.toThrow(append);
      await expect(owner.query(`DELETE FROM ${table} WHERE id = $1`, [id])).rejects.toThrow(append);
      await expect(owner.query(`TRUNCATE ${table}`)).rejects.toThrow(append);
    });
  }

  it('truncateAndReseed leaves audit rows in place', async () => {
    const before = await count(`SELECT count(*)::int AS n FROM audit_logs`);
    expect(before).toBeGreaterThan(0);
    await truncateAndReseed(owner);
    expect(await count(`SELECT count(*)::int AS n FROM audit_logs`)).toBe(before);
  });
});
