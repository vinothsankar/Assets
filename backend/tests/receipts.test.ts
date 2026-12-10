import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createTestApp } from './helpers/appFactory.js';
import { createAssignedAsset, returnAsset } from './helpers/assignments.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { ownerPool, truncateAndReseed } from './helpers/db.js';

// Task 10.13. Requirements 4.8, 5.12.
const owner = ownerPool();
let app: Awaited<ReturnType<typeof createTestApp>>;
let admin: Awaited<ReturnType<typeof authenticatedClient>>;
let viewer: Awaited<ReturnType<typeof authenticatedClient>>;
let adminId: string;
let catId: string;
let empId: string;

const binary = (res: request.Response, cb: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
};

beforeAll(async () => {
  app = await createTestApp();
});
beforeEach(async () => {
  await truncateAndReseed(owner);
  const dept = (await owner.query(`INSERT INTO departments (name) VALUES ('Eng') RETURNING id`)).rows[0].id;
  catId = (await owner.query(`INSERT INTO asset_categories (name, code) VALUES ('RcpCat', 'RCP') RETURNING id`)).rows[0].id;
  empId = (
    await owner.query(
      `INSERT INTO employees (employee_code, full_name, work_email, department_id, designation, joining_date)
       VALUES ('E1', 'Rec Person', 'rec@example.test', $1, 'Eng', '2024-01-01') RETURNING id`,
      [dept],
    )
  ).rows[0].id;
  const u = await createUser(owner, { roleKey: 'it_admin' });
  adminId = u.id;
  admin = await authenticatedClient(app, u);
  viewer = await authenticatedClient(app, await createUser(owner, { roleKey: 'viewer' }));
  await owner.query(`UPDATE application_settings SET value = to_jsonb($2::text) WHERE key = $1`, ['company_name', 'Acme Corp']);
  await owner.query(`UPDATE application_settings SET value = to_jsonb($2::text) WHERE key = $1`, ['receipt_footer', 'Keep this receipt']);
});
afterAll(async () => {
  await owner.end();
});

describe('GET /api/assignments/:id/receipt.pdf', () => {
  it('returns a PDF within 5 seconds with safe headers', async () => {
    const a = await createAssignedAsset(owner, { categoryId: catId, employeeId: empId, assignedBy: adminId });
    const t0 = Date.now();
    const res = await admin.get(`/api/assignments/${a.assignmentId}/receipt.pdf`).buffer(true).parse(binary);
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-disposition']).toMatch(/^attachment/);
    expect((res.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('returns 404 for unknown or malformed ids', async () => {
    expect((await admin.get(`/api/assignments/${randomUUID()}/receipt.pdf`)).status).toBe(404);
    expect((await admin.get('/api/assignments/not-a-uuid/receipt.pdf')).status).toBe(404);
  });

  it('returns 403 without assignments.view and 401 unauthenticated', async () => {
    const a = await createAssignedAsset(owner, { categoryId: catId, employeeId: empId, assignedBy: adminId });
    expect((await viewer.get(`/api/assignments/${a.assignmentId}/receipt.pdf`)).status).toBe(403);
    expect((await request(app).get(`/api/assignments/${a.assignmentId}/receipt.pdf`)).status).toBe(401);
  });
});

describe('GET /api/returns/:id/receipt.pdf', () => {
  it('returns a PDF within 5 seconds with safe headers', async () => {
    const a = await createAssignedAsset(owner, { categoryId: catId, employeeId: empId, assignedBy: adminId });
    const { returnId } = await returnAsset(owner, { assignmentId: a.assignmentId, receivedBy: adminId });
    const t0 = Date.now();
    const res = await admin.get(`/api/returns/${returnId}/receipt.pdf`).buffer(true).parse(binary);
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-disposition']).toMatch(/^attachment/);
    expect((res.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('returns 404 for an unknown id', async () => {
    expect((await admin.get(`/api/returns/${randomUUID()}/receipt.pdf`)).status).toBe(404);
  });

  it('returns 403 without returns.view', async () => {
    expect((await viewer.get(`/api/returns/${randomUUID()}/receipt.pdf`)).status).toBe(403);
  });
});
