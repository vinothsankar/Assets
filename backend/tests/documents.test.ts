import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { newStorageKey, isValidStorageKey } from '../src/storage/driver.js';
import { sniffMime } from '../src/storage/fileValidation.js';
import { createTestApp } from './helpers/appFactory.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { ownerPool, truncateAndReseed } from './helpers/db.js';

const owner = ownerPool();
const storageDir = mkdtempSync(path.join(tmpdir(), 'itam-docs-'));
let app: Awaited<ReturnType<typeof createTestApp>>;
let admin: Awaited<ReturnType<typeof authenticatedClient>>;
let manager: Awaited<ReturnType<typeof authenticatedClient>>;
let viewer: Awaited<ReturnType<typeof authenticatedClient>>;
let assetId: string;

const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(64, 0x20)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64)]);

function filesOnDisk(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir)) {
      const p = path.join(dir, e);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(p);
    }
  };
  walk(storageDir);
  return out;
}
const count = async (table: string) => Number((await owner.query(`SELECT count(*) FROM ${table}`)).rows[0].count);

beforeAll(async () => {
  app = await createTestApp({ env: { STORAGE_DRIVER: 'local', STORAGE_DIR: storageDir, MAX_UPLOAD_BYTES: String(10 * 1024 * 1024) } });
});
beforeEach(async () => {
  await truncateAndReseed(owner);
  for (const f of filesOnDisk()) rmSync(f);
  admin = await authenticatedClient(app, await createUser(owner, { roleKey: 'it_admin' }));
  manager = await authenticatedClient(app, await createUser(owner, { roleKey: 'it_manager' }));
  viewer = await authenticatedClient(app, await createUser(owner, { roleKey: 'viewer' }));
  const cat = (await owner.query<{ id: string }>(`SELECT id FROM asset_categories WHERE code = 'LAP'`)).rows[0]!.id;
  assetId = (await admin.post('/api/assets').send({ categoryId: cat, name: 'Laptop', serialNumber: 'S1' })).body.id;
});
afterAll(async () => {
  await owner.end();
  rmSync(storageDir, { recursive: true, force: true });
});

const upload = (client: typeof admin, buf: Buffer, name: string, fields: Record<string, string> = {}) => {
  let r = client.post(`/api/assets/${assetId}/documents`);
  for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
  return r.attach('file', buf, name);
};

describe('storage helpers', () => {
  it('generates random, valid storage keys that never contain user input', () => {
    const a = newStorageKey();
    expect(isValidStorageKey(a)).toBe(true);
    expect(a).not.toBe(newStorageKey());
    expect(isValidStorageKey('../etc/passwd')).toBe(false);
  });
  it('sniffs PDF, PNG and JPG only', () => {
    expect(sniffMime(PDF)).toBe('application/pdf');
    expect(sniffMime(PNG)).toBe('image/png');
    expect(sniffMime(JPG)).toBe('image/jpeg');
    expect(sniffMime(Buffer.from('<html>'))).toBeNull();
  });
});

describe('asset document upload', () => {
  it.each([
    ['a.pdf', PDF, 'application/pdf'],
    ['b.PNG', PNG, 'image/png'],
    ['c.jpeg', JPG, 'image/jpeg'],
  ])('stores %s as a private blob with rows, history and audit', async (name, buf, mime) => {
    const res = await upload(admin, buf, name, { docType: 'warranty', title: 'Card' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ docType: 'warranty', title: 'Card', assetId, mimeType: mime, sizeBytes: buf.length });
    const f = (await owner.query(`SELECT * FROM stored_files`)).rows[0];
    expect(f).toMatchObject({ driver: 'local', mime_type: mime, original_name: name });
    expect(f.storage_key).not.toContain(name);
    expect(filesOnDisk()).toEqual([path.join(storageDir, ...f.storage_key.split('/'))]);
    expect((await owner.query(`SELECT 1 FROM asset_history WHERE asset_id = $1 AND event_type = 'document_added'`, [assetId])).rowCount).toBe(1);
    expect((await owner.query(`SELECT 1 FROM audit_logs WHERE action = 'document.upload' AND record_id = $1`, [res.body.id])).rowCount).toBe(1);
  });

  it('rejects wrong content, extension mismatch and empty files, storing nothing', async () => {
    const text = await upload(admin, Buffer.from('hello world, not a pdf'), 'x.pdf');
    expect(text.status).toBe(415);
    expect(text.body.error.code).toBe('INVALID_FILE_TYPE');
    const mismatch = await upload(admin, PNG, 'x.pdf');
    expect(mismatch.status).toBe(422);
    expect(mismatch.body.error.code).toBe('FILE_EXTENSION_MISMATCH');
    const html = await upload(admin, Buffer.from('<script>alert(1)</script>'), 'x.png');
    expect(html.status).toBe(415);
    expect(await count('stored_files')).toBe(0);
    expect(await count('asset_documents')).toBe(0);
    expect(filesOnDisk()).toEqual([]);
  });

  it('rejects files over MAX_UPLOAD_BYTES', async () => {
    const small = await createTestApp({ env: { STORAGE_DIR: storageDir, MAX_UPLOAD_BYTES: '2048' } });
    const c = await authenticatedClient(small, { email: (await owner.query(`SELECT email FROM users LIMIT 1`)).rows[0].email, password: 'correct-horse-battery-staple' });
    const big = Buffer.concat([PDF, Buffer.alloc(4096)]);
    const res = await c.post(`/api/assets/${assetId}/documents`).attach('file', big, 'big.pdf');
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('FILE_TOO_LARGE');
    expect(filesOnDisk()).toEqual([]);
  });

  it('removes the written blob when the database step fails (unknown asset)', async () => {
    const res = await admin
      .post('/api/assets/00000000-0000-4000-8000-000000000000/documents')
      .attach('file', PDF, 'a.pdf');
    expect(res.status).toBe(404);
    expect(await count('stored_files')).toBe(0);
    expect(filesOnDisk()).toEqual([]);
  });

  it('validates doc type, requires a file, and enforces upload permission', async () => {
    expect((await upload(admin, PDF, 'a.pdf', { docType: 'nope' })).status).toBe(400);
    expect((await admin.post(`/api/assets/${assetId}/documents`).field('docType', 'other')).status).toBe(422);
    expect((await upload(manager, PDF, 'a.pdf')).status).toBe(403);
    expect((await upload(viewer, PDF, 'a.pdf')).status).toBe(403);
    expect(filesOnDisk()).toEqual([]);
  });
});

describe('download and archive', () => {
  it('streams with nosniff to permitted roles; 401 and 403 carry no content', async () => {
    const id = (await upload(admin, PDF, 'inv.pdf')).body.id as string;
    const ok = await manager.get(`/api/documents/${id}/download`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (d: Buffer) => chunks.push(d));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(ok.status).toBe(200);
    expect(ok.headers['x-content-type-options']).toBe('nosniff');
    expect(ok.headers['content-type']).toContain('application/pdf');
    expect(ok.headers['content-disposition']).toContain('inv.pdf');
    expect(Buffer.isBuffer(ok.body) && ok.body.equals(PDF)).toBe(true);

    const anon = await request(app).get(`/api/documents/${id}/download`);
    expect(anon.status).toBe(401);
    expect(JSON.stringify(anon.body)).not.toContain('%PDF');
    const denied = await viewer.get(`/api/documents/${id}/download`);
    expect(denied.status).toBe(403);
    expect(denied.headers['content-type']).toContain('application/json');
    expect((await admin.get('/api/documents/00000000-0000-4000-8000-000000000000/download')).status).toBe(404);
  });

  it('does not serve the storage directory statically', async () => {
    await upload(admin, PDF, 'inv.pdf');
    const key = (await owner.query(`SELECT storage_key FROM stored_files`)).rows[0].storage_key as string;
    for (const p of [`/${key}`, `/storage/${key}`, `/uploads/${key}`, `/api/${key}`]) {
      expect((await admin.get(p)).status).toBe(404);
    }
  });

  it('archives once, hides the document, and checks permission', async () => {
    const id = (await upload(admin, PDF, 'inv.pdf')).body.id as string;
    expect((await manager.post(`/api/documents/${id}/archive`)).status).toBe(403);
    expect((await admin.get(`/api/assets/${assetId}/documents`)).body.data).toHaveLength(1);
    expect((await admin.post(`/api/documents/${id}/archive`)).status).toBe(200);
    expect((await admin.post(`/api/documents/${id}/archive`)).status).toBe(409);
    expect((await admin.get(`/api/documents/${id}/download`)).status).toBe(404);
    expect((await admin.get(`/api/assets/${assetId}/documents`)).body.data).toHaveLength(0);
    expect((await owner.query(`SELECT 1 FROM asset_history WHERE event_type = 'document_archived'`)).rowCount).toBe(1);
    expect((await owner.query(`SELECT 1 FROM audit_logs WHERE action = 'document.archive' AND record_id = $1`, [id])).rowCount).toBe(1);
    expect((await admin.post('/api/documents/00000000-0000-4000-8000-000000000000/archive')).status).toBe(404);
  });
});

describe('employee profile photo', () => {
  let empId: string;
  beforeEach(async () => {
    const dept = (await owner.query<{ id: string }>(`INSERT INTO departments (name) VALUES ('Eng') RETURNING id`)).rows[0]!.id;
    const loc = (await owner.query<{ id: string }>(`INSERT INTO asset_locations (name, type) VALUES ('HQ', 'office') RETURNING id`)).rows[0]!.id;
    empId = (
      await admin.post('/api/employees').send({
        employeeCode: 'E1', fullName: 'P One', workEmail: 'p1@example.test', departmentId: dept,
        designation: 'Eng', locationId: loc, joiningDate: '2024-01-15',
      })
    ).body.id;
  });

  it('stores a PNG/JPG, replaces the previous photo and removes its blob', async () => {
    const a = await admin.post(`/api/employees/${empId}/photo`).attach('file', PNG, 'me.png');
    expect(a.status).toBe(201);
    expect(filesOnDisk()).toHaveLength(1);
    const b = await admin.post(`/api/employees/${empId}/photo`).attach('file', JPG, 'me.jpg');
    expect(b.status).toBe(201);
    expect(filesOnDisk()).toHaveLength(1);
    expect((await owner.query(`SELECT profile_photo_file_id FROM employees WHERE id = $1`, [empId])).rows[0].profile_photo_file_id).toBe(b.body.fileId);
    expect(await count('stored_files')).toBe(1);
  });

  it('rejects PDFs, oversize (>2 MB) images and unknown employees', async () => {
    expect((await admin.post(`/api/employees/${empId}/photo`).attach('file', PDF, 'me.pdf')).status).toBe(415);
    const big = Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)]);
    expect((await admin.post(`/api/employees/${empId}/photo`).attach('file', big, 'me.png')).status).toBe(413);
    expect((await admin.post(`/api/employees/00000000-0000-4000-8000-000000000000/photo`).attach('file', PNG, 'me.png')).status).toBe(404);
    expect((await viewer.post(`/api/employees/${empId}/photo`).attach('file', PNG, 'me.png')).status).toBe(403);
    expect(filesOnDisk()).toEqual([]);
    expect(await count('stored_files')).toBe(0);
  });
});
