import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers/appFactory.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { ownerPool, truncateAndReseed } from './helpers/db.js';

// Task 10.1 (Requirements 4.1, 4.3-4.7, 4.10-4.12, 7.6).
const owner = ownerPool();
const storageDir = mkdtempSync(path.join(tmpdir(), 'itam-ack-'));
process.env.STORAGE_LOCAL_DIR = storageDir;
let app: Awaited<ReturnType<typeof createTestApp>>;
let admin: Awaited<ReturnType<typeof authenticatedClient>>;
let adminId: string;
let viewer: Awaited<ReturnType<typeof authenticatedClient>>;
let deptId: string;
let catId: string;
let empId: string;

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);

async function makeEmployee(status = 'active'): Promise<string> {
  const r = await owner.query<{ id: string }>(
    `INSERT INTO employees (employee_code, full_name, work_email, department_id, status)
     VALUES ($1, 'Emp One', $2, $3, $4) RETURNING id`,
    [`E-${randomUUID()}`, `${randomUUID()}@example.test`, deptId, status],
  );
  return r.rows[0]!.id;
}
async function makeAsset(tag: string, status = 'available'): Promise<string> {
  const r = await owner.query<{ id: string }>(
    `INSERT INTO assets (asset_tag, category_id, name, condition, status, status_reason)
     VALUES ($1, $2, 'A', 'good', $3, $4) RETURNING id`,
    [tag, catId, status, status === 'lost' ? 'x' : null],
  );
  return r.rows[0]!.id;
}
const count = async (sql: string, p: unknown[] = []) =>
  Number((await owner.query<{ n: string }>(sql, p)).rows[0]!.n);
const fields = (res: { body: { error: { details: { fields: Record<string, string> } } } }) =>
  Object.keys(res.body.error.details.fields);

beforeAll(async () => {
  app = await createTestApp();
});
beforeEach(async () => {
  await truncateAndReseed(owner);
  deptId = (await owner.query<{ id: string }>(`INSERT INTO departments (name) VALUES ('Eng') RETURNING id`)).rows[0]!.id;
  catId = (await owner.query<{ id: string }>(`SELECT id FROM asset_categories WHERE code = 'LAP'`)).rows[0]!.id;
  const u = await createUser(owner, { roleKey: 'it_admin' });
  adminId = u.id;
  admin = await authenticatedClient(app, u);
  viewer = await authenticatedClient(app, await createUser(owner, { roleKey: 'viewer' }));
  empId = await makeEmployee();
});
afterAll(async () => {
  await owner.end();
  rmSync(storageDir, { recursive: true, force: true });
});

describe('POST /api/assignments', () => {
  it('assigns several assets in one batch with history, audit and consistent asset state', async () => {
    const a1 = await makeAsset('LAP-0001');
    await makeAsset('LAP-0002');
    const res = await admin
      .post('/api/assignments')
      .send({ employeeId: empId, assetTags: ['LAP-0001', 'LAP-0002'], remarks: 'hi' });
    expect(res.status).toBe(201);
    expect(res.body.count).toBe(2);
    const rows = await owner.query(
      `SELECT batch_id, assigned_by, returned_at, assignment_date = current_date AS today_ish, condition_at_assignment
         FROM asset_assignments`,
    );
    expect(rows.rowCount).toBe(2);
    expect(new Set(rows.rows.map((r) => r.batch_id))).toEqual(new Set([res.body.batchId]));
    expect(rows.rows.every((r) => r.assigned_by === adminId && r.returned_at === null)).toBe(true);
    const assets = await owner.query(`SELECT status, assigned_employee_id FROM assets`);
    expect(assets.rows.every((r) => r.status === 'assigned' && r.assigned_employee_id === empId)).toBe(true);
    expect(await count(`SELECT count(*) n FROM asset_history WHERE event_type = 'assigned'`)).toBe(2);
    expect(await count(`SELECT count(*) n FROM audit_logs WHERE action = 'assignment.create' AND record_id = $1`, [a1])).toBe(1);
  });

  it('accepts asset ids and a past date', async () => {
    const id = await makeAsset('LAP-0001');
    const res = await admin
      .post('/api/assignments')
      .send({ employeeId: empId, assetIds: [id], assignmentDate: '2024-01-02' });
    expect(res.status).toBe(201);
    const r = await owner.query(`SELECT to_char(assignment_date,'YYYY-MM-DD') d FROM asset_assignments`);
    expect(r.rows[0].d).toBe('2024-01-02');
  });

  it('returns 409 listing unavailable tags and changes nothing (including reserved assets)', async () => {
    await makeAsset('LAP-0001');
    await makeAsset('LAP-0002', 'reserved');
    const res = await admin.post('/api/assignments').send({ employeeId: empId, assetTags: ['LAP-0001', 'LAP-0002'] });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ASSET_NOT_AVAILABLE');
    expect(res.body.error.details.assetTags).toEqual(['LAP-0002']);
    expect(await count('SELECT count(*) n FROM asset_assignments')).toBe(0);
    expect(await count(`SELECT count(*) n FROM assets WHERE status = 'available'`)).toBe(1);
  });

  it('lets exactly one of two concurrent requests win', async () => {
    await makeAsset('LAP-0001');
    const other = await makeEmployee();
    const results = await Promise.all([
      admin.post('/api/assignments').send({ employeeId: empId, assetTags: ['LAP-0001'] }),
      admin.post('/api/assignments').send({ employeeId: other, assetTags: ['LAP-0001'] }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await count('SELECT count(*) n FROM asset_assignments WHERE returned_at IS NULL')).toBe(1);
  });

  it('rejects inactive employees with 422 and unknown employee/asset with 404', async () => {
    await makeAsset('LAP-0001');
    const gone = await makeEmployee('resigned');
    const r1 = await admin.post('/api/assignments').send({ employeeId: gone, assetTags: ['LAP-0001'] });
    expect(r1.status).toBe(422);
    expect(r1.body.error.code).toBe('EMPLOYEE_NOT_ACTIVE');
    const r2 = await admin.post('/api/assignments').send({ employeeId: randomUUID(), assetTags: ['LAP-0001'] });
    expect([r2.status, r2.body.error.code]).toEqual([404, 'EMPLOYEE_NOT_FOUND']);
    const r3 = await admin.post('/api/assignments').send({ employeeId: empId, assetTags: ['LAP-0001', 'NOPE-1'] });
    expect([r3.status, r3.body.error.code]).toEqual([404, 'ASSET_NOT_FOUND']);
    expect(await count('SELECT count(*) n FROM asset_assignments')).toBe(0);
  });

  it('validates the request body with 422 per field', async () => {
    const tomorrow = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    const cases: [Record<string, unknown>, string][] = [
      [{ employeeId: empId, assetTags: [] }, 'assetTags'],
      [{ employeeId: empId }, 'assetTags'],
      [{ employeeId: empId, assetTags: Array.from({ length: 51 }, (_, i) => `T-${i}`) }, 'assetTags'],
      [{ employeeId: empId, assetTags: ['A-1', 'a-1'] }, 'assetTags.1'],
      [{ employeeId: empId, assetTags: ['A-1'], assignmentDate: tomorrow }, 'assignmentDate'],
      [{ employeeId: empId, assetTags: ['A-1'], acknowledgement: { type: 'typed', name: 'x'.repeat(101) } }, 'acknowledgement.name'],
      [{ employeeId: empId, assetTags: ['A-1'], acknowledgement: { type: 'drawn', imageBase64: 'AAAA' } }, 'acknowledgement.imageBase64'],
      [{ employeeId: 'bad', assetTags: ['A-1'] }, 'employeeId'],
    ];
    await makeAsset('A-1');
    for (const [body, field] of cases) {
      const res = await admin.post('/api/assignments').send(body);
      expect(res.status, JSON.stringify(body)).toBe(422);
      expect(fields(res)).toContain(field);
    }
    expect(await count('SELECT count(*) n FROM asset_assignments')).toBe(0);
  });

  it('rejects a drawn signature over 500 KB', async () => {
    await makeAsset('A-1');
    const big = Buffer.concat([PNG, Buffer.alloc(500 * 1024)]).toString('base64');
    const res = await admin
      .post('/api/assignments')
      .send({ employeeId: empId, assetTags: ['A-1'], acknowledgement: { type: 'drawn', imageBase64: big } });
    expect(res.status).toBe(422);
  });

  it('records the signed-in user as the typed acknowledgement and ignores any name the client sends', async () => {
    await makeAsset('A-1');
    await makeAsset('A-2');
    await owner.query(`UPDATE users SET full_name = 'Admin Person' WHERE id = $1`, [adminId]);
    const who = 'Admin Person';
    expect(who).toBeTruthy();
    // Names sent by the client (including a spoofed one) are ignored; so is omitting the name.
    for (const [tag, ack] of [
      ['A-1', { type: 'typed', name: 'Somebody Else' }],
      ['A-2', { type: 'typed' }],
    ] as const) {
      const res = await admin.post('/api/assignments').send({ employeeId: empId, assetTags: [tag], acknowledgement: ack });
      expect(res.status, tag).toBe(201);
    }
    const r = await owner.query(`SELECT acknowledgement_type t, acknowledgement_name n FROM asset_assignments`);
    expect(r.rows).toHaveLength(2);
    for (const row of r.rows) expect(row).toEqual({ t: 'typed', n: who });
  });
  it('uses each logged-in user\'s own name', async () => {
    await makeAsset('A-1');
    const other = await createUser(owner, { roleKey: 'it_admin' });
    await owner.query(`UPDATE users SET full_name = 'Priya Sharma' WHERE id = $1`, [other.id]);
    const client = await authenticatedClient(app, other);
    const res = await client.post('/api/assignments').send({ employeeId: empId, assetTags: ['A-1'], acknowledgement: { type: 'typed' } });
    expect(res.status).toBe(201);
    const r = await owner.query(`SELECT acknowledgement_name n FROM asset_assignments`);
    expect(r.rows[0].n).toBe('Priya Sharma');
  });  it('stores a drawn PNG once for the batch', async () => {
    await makeAsset('A-1');
    await makeAsset('A-2');
    const res = await admin.post('/api/assignments').send({
      employeeId: empId,
      assetTags: ['A-1', 'A-2'],
      acknowledgement: { type: 'drawn', imageBase64: `data:image/png;base64,${PNG.toString('base64')}` },
    });
    expect(res.status).toBe(201);
    const r = await owner.query(
      `SELECT DISTINCT a.acknowledgement_file_id, f.storage_key, f.size_bytes FROM asset_assignments a
         JOIN stored_files f ON f.id = a.acknowledgement_file_id`,
    );
    expect(r.rowCount).toBe(1);
    expect(r.rows[0].size_bytes).toBe(PNG.length);
    expect(existsSync(path.join(storageDir, r.rows[0].storage_key))).toBe(true);
  });

  it('removes the stored signature when the request fails afterwards', async () => {
    await makeAsset('A-1');
    await makeAsset('A-2', 'reserved');
    const before = existsSync(path.join(storageDir, 'acknowledgements'))
      ? readdirSync(path.join(storageDir, 'acknowledgements')).length
      : 0;
    const res = await admin.post('/api/assignments').send({
      employeeId: empId,
      assetTags: ['A-1'],
      acknowledgement: { type: 'drawn', imageBase64: PNG.toString('base64') },
      assignmentDate: '2999-01-01',
    });
    expect(res.status).toBe(422);
    const after = existsSync(path.join(storageDir, 'acknowledgements'))
      ? readdirSync(path.join(storageDir, 'acknowledgements')).length
      : 0;
    expect(after).toBe(before);
  });

  it('requires assignments.create', async () => {
    const res = await viewer.post('/api/assignments').send({ employeeId: empId, assetTags: ['A-1'] });
    expect(res.status).toBe(403);
  });
});

describe('GET /api/assignments', () => {
  it('filters by employee, asset, status and date range with pagination', async () => {
    const a1 = await makeAsset('A-1');
    await makeAsset('A-2');
    await makeAsset('A-3');
    const other = await makeEmployee();
    await admin.post('/api/assignments').send({ employeeId: empId, assetTags: ['A-1', 'A-2'], assignmentDate: '2024-01-10' });
    await admin.post('/api/assignments').send({ employeeId: other, assetTags: ['A-3'], assignmentDate: '2024-03-10' });
    const c = await owner.connect();
    try {
      await c.query('BEGIN');
      await c.query(`UPDATE asset_assignments SET returned_at = now() WHERE asset_id = $1`, [a1]);
      await c.query(`UPDATE assets SET status = 'available', assigned_employee_id = NULL WHERE id = $1`, [a1]);
      await c.query('COMMIT');
    } finally {
      c.release();
    }

    const all = await admin.get('/api/assignments');
    expect(all.status).toBe(200);
    expect(all.body.total).toBe(3);
    expect((await admin.get(`/api/assignments?employeeId=${empId}`)).body.total).toBe(2);
    expect((await admin.get(`/api/assignments?assetId=${a1}`)).body.data[0].assetTag).toBe('A-1');
    expect((await admin.get('/api/assignments?assetTag=A-3')).body.total).toBe(1);
    expect((await admin.get('/api/assignments?from=2024-02-01&to=2024-12-31')).body.total).toBe(1);
    expect((await admin.get('/api/assignments?from=2024-01-10&to=2024-01-10')).body.total).toBe(2);
    expect((await admin.get('/api/assignments?status=open')).body.total).toBe(2);
    expect((await admin.get('/api/assignments?status=closed')).body.total).toBe(1);
    const page = await admin.get('/api/assignments?pageSize=2&page=2');
    expect([page.body.data.length, page.body.total, page.body.page]).toEqual([1, 3, 2]);
  });

  it('returns 404 for unknown employee or asset filters, 400 for bad query, 403 without permission', async () => {
    const e = await admin.get(`/api/assignments?employeeId=${randomUUID()}`);
    expect([e.status, e.body.error.code]).toEqual([404, 'EMPLOYEE_NOT_FOUND']);
    const a = await admin.get(`/api/assignments?assetId=${randomUUID()}`);
    expect([a.status, a.body.error.code]).toEqual([404, 'ASSET_NOT_FOUND']);
    expect((await admin.get('/api/assignments?status=bogus')).status).toBe(400);
    expect((await admin.get('/api/assignments?pageSize=0')).status).toBe(400);
    expect((await viewer.get('/api/assignments')).status).toBe(403);
  });
});
