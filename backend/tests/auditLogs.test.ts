import ExcelJS from 'exceljs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { exportAudit, maskSensitive } from '../src/modules/audit-logs/service.js';
import { createTestApp } from './helpers/appFactory.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { ownerPool, truncateAndReseed } from './helpers/db.js';

// Task 18.1 (Requirements 13.6, 13.7, 13.9, 13.10, 13.11).
// audit_logs is append-only and never truncated, so every test scopes itself with a unique record type.
const owner = ownerPool();
let app: Awaited<ReturnType<typeof createTestApp>>;
let superAdmin: Awaited<ReturnType<typeof authenticatedClient>>;
let manager: Awaited<ReturnType<typeof authenticatedClient>>;
let itAdmin: Awaited<ReturnType<typeof authenticatedClient>>;
let RT: string;
let n = 0;

beforeAll(async () => {
  app = await createTestApp();
});
beforeEach(async () => {
  await truncateAndReseed(owner);
  RT = `t18_${Date.now()}_${n++}`;
  superAdmin = await authenticatedClient(app, await createUser(owner, { roleKey: 'super_admin' }));
  manager = await authenticatedClient(app, await createUser(owner, { roleKey: 'it_manager' }));
  itAdmin = await authenticatedClient(app, await createUser(owner, { roleKey: 'it_admin' }));
});
afterAll(async () => {
  await owner.end();
});

async function seed(opts: { action?: string; at?: string; email?: string; prev?: unknown; next?: unknown; type?: string } = {}) {
  const r = await owner.query<{ id: string }>(
    `INSERT INTO audit_logs (occurred_at, user_email, action, record_type, record_id, previous_value, new_value)
     VALUES ($1::timestamptz, $2, $3, $4, 'r1', $5::jsonb, $6::jsonb) RETURNING id`,
    [
      opts.at ?? new Date().toISOString(),
      opts.email ?? 'who@example.test',
      opts.action ?? 'thing.update',
      opts.type ?? RT,
      opts.prev === undefined ? null : JSON.stringify(opts.prev),
      opts.next === undefined ? null : JSON.stringify(opts.next),
    ],
  );
  return r.rows[0]!.id;
}

describe('GET /api/audit-logs', () => {
  it('lists newest first with default page size 25 and filters', async () => {
    await seed({ at: '2024-01-01T10:00:00Z', action: 'a.one' });
    await seed({ at: '2024-03-01T10:00:00Z', action: 'a.two', email: 'other@example.test' });
    await seed({ at: '2024-02-01T10:00:00Z', action: 'a.one' });

    const all = await manager.get(`/api/audit-logs?recordType=${RT}`);
    expect(all.status).toBe(200);
    expect(all.body).toMatchObject({ page: 1, pageSize: 25, total: 3 });
    expect(all.body.data.map((r: { action: string }) => r.action)).toEqual(['a.two', 'a.one', 'a.one']);
    expect(all.body.data[0]).not.toHaveProperty('previousValue');

    expect((await manager.get(`/api/audit-logs?recordType=${RT}&action=a.one`)).body.total).toBe(2);
    expect((await manager.get(`/api/audit-logs?recordType=${RT}&user=OTHER`)).body.total).toBe(1);
    const range = await manager.get(`/api/audit-logs?recordType=${RT}&from=2024-02-01&to=2024-02-01`);
    expect(range.body.total).toBe(1);
    const paged = await manager.get(`/api/audit-logs?recordType=${RT}&pageSize=2&page=2`);
    expect(paged.body.data).toHaveLength(1);
  });

  it('filters by user id', async () => {
    const u = await createUser(owner, { roleKey: 'viewer' });
    const uid = (await owner.query<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [u.email])).rows[0]!.id;
    await owner.query(`INSERT INTO audit_logs (user_id, action, record_type) VALUES ($1, 'x', $2)`, [uid, RT]);
    await seed();
    expect((await manager.get(`/api/audit-logs?recordType=${RT}&userId=${uid}`)).body.total).toBe(1);
  });

  it('validates date range and page size', async () => {
    expect((await manager.get('/api/audit-logs?from=2024-13-01')).status).toBe(400);
    expect((await manager.get('/api/audit-logs?to=nope')).status).toBe(400);
    const swapped = await manager.get('/api/audit-logs?from=2024-05-02&to=2024-05-01');
    expect(swapped.status).toBe(400);
    expect(swapped.body.error.details.fields.from).toBeDefined();
    expect((await manager.get('/api/audit-logs?pageSize=101')).status).toBe(400);
    expect((await manager.get('/api/audit-logs?pageSize=100')).status).toBe(200);
    expect((await manager.get('/api/audit-logs?pageSize=0')).status).toBe(400);
  });

  it('enforces permissions', async () => {
    expect((await itAdmin.get('/api/audit-logs')).status).toBe(403);
    expect((await superAdmin.get('/api/audit-logs')).status).toBe(200);
  });
});

describe('GET /api/audit-logs/:id', () => {
  it('returns previous and new values, masking sensitive keys', async () => {
    const id = await seed({
      prev: { name: 'A', passwordHash: 'x', nested: { apiToken: 't' } },
      next: { name: 'B', password: 'p' },
    });
    const res = await manager.get(`/api/audit-logs/${id}`);
    expect(res.status).toBe(200);
    expect(res.body.previousValue).toEqual({ name: 'A', passwordHash: '[REDACTED]', nested: { apiToken: '[REDACTED]' } });
    expect(res.body.newValue).toEqual({ name: 'B', password: '[REDACTED]' });
  });

  it('returns 404 for unknown id, 400 for malformed id, 403 without permission', async () => {
    expect((await manager.get('/api/audit-logs/999999999999')).status).toBe(404);
    expect((await manager.get('/api/audit-logs/abc')).status).toBe(400);
    const id = await seed();
    expect((await itAdmin.get(`/api/audit-logs/${id}`)).status).toBe(403);
  });
});

describe('GET /api/audit-logs/export', () => {
  it('exports filtered rows as xlsx with a title block', async () => {
    await seed({ action: 'e.one', next: { password: 'secret!' , ok: 1 } });
    await seed({ action: 'e.two' });
    const res = await superAdmin
      .get(`/api/audit-logs/export?recordType=${RT}&action=e.one`)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('spreadsheetml.sheet');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.body as never);
    const ws = wb.getWorksheet('Detail')!;
    expect(ws.getCell('A1').value).toBe('Audit Log');
    expect(String(ws.getCell('A2').value)).toContain(`recordType: ${RT}`);
    expect(ws.getCell('B5').value).toBe('Time (UTC)');
    expect(ws.rowCount).toBe(6);
    expect(String(ws.getCell('H6').value)).toContain('[REDACTED]');
    expect(String(ws.getCell('H6').value)).not.toContain('secret!');
  });

  it('requires audit.export and validates filters', async () => {
    expect((await manager.get('/api/audit-logs/export')).status).toBe(403);
    expect((await superAdmin.get('/api/audit-logs/export?from=2024-05-02&to=2024-05-01')).status).toBe(400);
  });

  it('rejects exports above the row cap with EXPORT_TOO_LARGE', async () => {
    await seed();
    await seed();
    await seed();
    await expect(exportAudit(owner, { recordType: RT }, 'a@b.test', 2)).rejects.toMatchObject({
      status: 422,
      code: 'EXPORT_TOO_LARGE',
    });
    await expect(exportAudit(owner, { recordType: RT }, 'a@b.test', 3)).resolves.toBeInstanceOf(Buffer);
  });
});

describe('maskSensitive', () => {
  it('masks keys at any depth and leaves other values alone', () => {
    expect(maskSensitive({ a: [{ refreshToken: 'x', n: 1 }], secret: null, Password: 'p' })).toEqual({
      a: [{ refreshToken: '[REDACTED]', n: 1 }],
      secret: null,
      Password: '[REDACTED]',
    });
  });
});
