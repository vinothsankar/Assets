import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers/appFactory.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { ownerPool, truncateAndReseed } from './helpers/db.js';

// Task 9.4 (Requirements 8.4-8.8, 1.5, 1.9).
const owner = ownerPool();
const storageDir = mkdtempSync(path.join(tmpdir(), 'itam-purch-'));
let app: Awaited<ReturnType<typeof createTestApp>>;
let admin: Awaited<ReturnType<typeof authenticatedClient>>;
let manager: Awaited<ReturnType<typeof authenticatedClient>>;
let techUser: Awaited<ReturnType<typeof authenticatedClient>>;
let vendorId: string;
let categoryId: string;

const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(64, 0x20)]);
const today = new Date().toISOString().slice(0, 10);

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
const counter = async () =>
  Number((await owner.query(`SELECT last_value FROM asset_id_counters WHERE category_id = $1`, [categoryId])).rows[0].last_value);
const fields = (res: { body: { error: { details: { fields: Record<string, string> } } } }) => res.body.error.details.fields;

const body = (over: Record<string, unknown> = {}) => ({
  vendorId, categoryId, name: 'ThinkPad', quantity: 3, unitCost: '85000.00', purchaseDate: '2024-03-01', ...over,
});

beforeAll(async () => {
  app = await createTestApp({ env: { STORAGE_DRIVER: 'local', STORAGE_DIR: storageDir } });
});
beforeEach(async () => {
  await truncateAndReseed(owner);
  for (const f of filesOnDisk()) rmSync(f);
  admin = await authenticatedClient(app, await createUser(owner, { roleKey: 'it_admin' }));
  manager = await authenticatedClient(app, await createUser(owner, { roleKey: 'it_manager' }));
  techUser = await authenticatedClient(app, await createUser(owner, { roleKey: 'viewer' }));
  vendorId = (await owner.query(`INSERT INTO vendors (name) VALUES ('Acme') RETURNING id`)).rows[0].id;
  categoryId = (await owner.query<{ id: string }>(`SELECT id FROM asset_categories WHERE code = 'LAP'`)).rows[0]!.id;
});
afterAll(async () => {
  await owner.end();
  rmSync(storageDir, { recursive: true, force: true });
});

describe('create purchase', () => {
  it('creates N available assets with tags, items, purchased history and audit in one go', async () => {
    const res = await admin.post('/api/purchases').send(body({ invoiceNumber: 'INV-1', taxAmount: '100.50' }));
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ vendor: 'Acme', quantity: 3, subtotal: '255000.00', totalAmount: '255100.50', version: 1 });
    expect(res.body.assets.map((a: { assetTag: string }) => a.assetTag)).toEqual(['LAP-0001', 'LAP-0002', 'LAP-0003']);
    const ids = res.body.assets.map((a: { id: string }) => a.id);
    const rows = (await owner.query(`SELECT status FROM assets`)).rows;
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.status === 'available')).toBe(true);
    expect(await count('purchase_items')).toBe(3);
    expect((await owner.query(`SELECT 1 FROM asset_history WHERE event_type = 'purchased' AND asset_id = ANY($1::uuid[])`, [ids])).rowCount).toBe(3);
    expect((await owner.query(`SELECT 1 FROM audit_logs WHERE action = 'asset.create' AND record_id = ANY($1::text[])`, [ids])).rowCount).toBe(3);
    expect((await owner.query(`SELECT 1 FROM audit_logs WHERE action = 'purchase.create' AND record_id = $1`, [res.body.id])).rowCount).toBe(1);
  });

  it('copies brand, model and specifications onto every asset and returns them in the purchase detail', async () => {
    const res = await admin
      .post('/api/purchases')
      .send(body({ quantity: 2, brand: 'Dell', model: 'Latitude 5440', specifications: 'i7, 16 GB, 512 GB SSD' }));
    expect(res.status).toBe(201);
    const rows = (await owner.query(`SELECT brand, model, specifications FROM assets`)).rows;
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r).toEqual({ brand: 'Dell', model: 'Latitude 5440', specifications: 'i7, 16 GB, 512 GB SSD' });
    const detail = await admin.get(`/api/purchases/${res.body.id}`);
    expect(detail.body.items.map((i: { brand: string; model: string }) => [i.brand, i.model])).toEqual([
      ['Dell', 'Latitude 5440'],
      ['Dell', 'Latitude 5440'],
    ]);
  });  it('accepts the boundaries: quantity 1 and 500, cost 0.00 and 999999999.99, today', async () => {
    expect((await admin.post('/api/purchases').send(body({ quantity: 1, unitCost: 0, purchaseDate: today }))).status).toBe(201);
    const big = await admin.post('/api/purchases').send(body({ quantity: 500, unitCost: '999999999.99' }));
    expect(big.status).toBe(201);
    expect(big.body.assets).toHaveLength(500);
    expect(big.body.totalAmount).toBe('499999999995.00');
  });

  it.each([
    ['quantity 0', { quantity: 0 }, 'quantity'],
    ['quantity 501', { quantity: 501 }, 'quantity'],
    ['negative cost', { unitCost: '-0.01' }, 'unitCost'],
    ['cost too large', { unitCost: '1000000000.00' }, 'unitCost'],
    ['cost with 3 decimals', { unitCost: '1.234' }, 'unitCost'],
    ['future date', { purchaseDate: '2999-01-01' }, 'purchaseDate'],
    ['unknown vendor', { vendorId: '00000000-0000-4000-8000-000000000000' }, 'vendorId'],
    ['unknown category', { categoryId: '00000000-0000-4000-8000-000000000000' }, 'categoryId'],
  ])('rejects %s with 422 and creates nothing', async (_n, over, field) => {
    const res = await admin.post('/api/purchases').send(body(over));
    expect(res.status).toBe(422);
    expect(fields(res)).toHaveProperty(field);
    expect(await count('purchases')).toBe(0);
    expect(await count('assets')).toBe(0);
    expect(await counter()).toBe(0);
  });

  it('rolls back everything on a duplicate serial (in the request or already in the database)', async () => {
    const inList = await admin.post('/api/purchases').send(body({ serialNumbers: ['S1', 's1', 'S3'] }));
    expect(inList.status).toBe(409);
    expect(inList.body.error.code).toBe('DUPLICATE_SERIAL');
    expect((await admin.post('/api/purchases').send(body({ quantity: 1, serialNumbers: ['EXIST'] }))).status).toBe(201);
    const before = { assets: await count('assets'), counter: await counter(), purchases: await count('purchases') };
    const dup = await admin.post('/api/purchases').send(body({ serialNumbers: ['N1', 'exist', 'N3'] }));
    expect(dup.status).toBe(409);
    expect(await count('assets')).toBe(before.assets);
    expect(await count('purchases')).toBe(before.purchases);
    expect(await counter()).toBe(before.counter);
    expect((await admin.post('/api/purchases').send(body({ serialNumbers: ['only-one'] }))).status).toBe(422);
  });

  it('rolls back the counter when tag allocation fails (limit reached)', async () => {
    await owner.query(`UPDATE asset_id_counters SET last_value = 9998 WHERE category_id = $1`, [categoryId]);
    const res = await admin.post('/api/purchases').send(body({ quantity: 5 }));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('TAG_LIMIT_REACHED');
    expect(await counter()).toBe(9998);
    expect(await count('purchases')).toBe(0);
  });

  it('rejects a duplicate invoice number per vendor', async () => {
    expect((await admin.post('/api/purchases').send(body({ invoiceNumber: 'A-1', quantity: 1 }))).status).toBe(201);
    const dup = await admin.post('/api/purchases').send(body({ invoiceNumber: 'a-1', quantity: 1 }));
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('DUPLICATE_INVOICE');
    expect(await count('assets')).toBe(1);
  });

  it('enforces purchases.manage', async () => {
    expect((await manager.post('/api/purchases').send(body())).status).toBe(403);
    expect((await techUser.post('/api/purchases').send(body())).status).toBe(403);
    expect(await count('purchases')).toBe(0);
  });
});

describe('invoice upload on create', () => {
  const multipart = (client: typeof admin, buf: Buffer | null, name: string, over: Record<string, string> = {}) => {
    let r = client.post('/api/purchases');
    const f: Record<string, string> = { vendorId, categoryId, name: 'Dock', quantity: '2', unitCost: '10.50', purchaseDate: '2024-03-01', ...over };
    for (const [k, v] of Object.entries(f)) r = r.field(k, v);
    return buf ? r.attach('file', buf, name) : r;
  };

  it('stores a valid invoice through the driver and links it to the purchase', async () => {
    const res = await multipart(admin, PDF, 'inv.pdf');
    expect(res.status).toBe(201);
    expect(res.body.invoice).toMatchObject({ docType: 'invoice', mimeType: 'application/pdf' });
    expect(filesOnDisk()).toHaveLength(1);
    expect((await owner.query(`SELECT 1 FROM asset_documents WHERE purchase_id = $1 AND doc_type = 'invoice'`, [res.body.id])).rowCount).toBe(1);
    const detail = await admin.get(`/api/purchases/${res.body.id}`);
    expect(detail.body.documents).toHaveLength(1);
    expect(detail.body.items).toHaveLength(2);
  });

  it('works without an invoice in multipart form', async () => {
    const res = await multipart(admin, null, '');
    expect(res.status).toBe(201);
    expect(res.body.invoice).toBeNull();
  });

  it('rejects an invalid invoice and creates nothing', async () => {
    const res = await multipart(admin, Buffer.from('not a pdf at all'), 'inv.pdf');
    expect(res.status).toBe(415);
    expect(await count('purchases')).toBe(0);
    expect(await count('assets')).toBe(0);
    expect(await count('stored_files')).toBe(0);
    expect(await counter()).toBe(0);
    expect(filesOnDisk()).toEqual([]);
  });

  it('rejects an invoice over the size limit with 413 and creates nothing', async () => {
    const small = await createTestApp({ env: { STORAGE_DIR: storageDir, MAX_UPLOAD_BYTES: '2048' } });
    const c = await authenticatedClient(small, { email: (await owner.query(`SELECT email FROM users WHERE email LIKE 'user-%' LIMIT 1`)).rows[0].email, password: 'correct-horse-battery-staple' });
    const res = await multipart(c, Buffer.concat([PDF, Buffer.alloc(4096)]), 'big.pdf');
    expect(res.status).toBe(413);
    expect(await count('purchases')).toBe(0);
    expect(filesOnDisk()).toEqual([]);
  });

  it('removes the blob when the purchase fails after the upload (duplicate serial)', async () => {
    const res = await multipart(admin, PDF, 'inv.pdf', { serialNumbers: JSON.stringify(['X', 'x']) });
    expect(res.status).toBe(409);
    expect(filesOnDisk()).toEqual([]);
    expect(await count('purchases')).toBe(0);
  });
});

describe('list, detail, edit', () => {
  it('lists with pagination and filters, and returns detail with items', async () => {
    const a = await admin.post('/api/purchases').send(body({ invoiceNumber: 'L-1', purchaseDate: '2024-01-10', quantity: 2 }));
    await admin.post('/api/purchases').send(body({ invoiceNumber: 'L-2', purchaseDate: '2024-02-10', quantity: 1 }));
    const list = await manager.get('/api/purchases?pageSize=1');
    expect(list.status).toBe(200);
    expect(list.body).toMatchObject({ page: 1, pageSize: 1, total: 2 });
    expect(list.body.data[0].invoiceNumber).toBe('L-2');
    expect((await manager.get('/api/purchases?from=2024-01-01&to=2024-01-31')).body.total).toBe(1);
    expect((await manager.get('/api/purchases?q=l-2')).body.total).toBe(1);
    expect((await manager.get('/api/purchases?pageSize=0')).status).toBe(400);
    expect((await techUser.get('/api/purchases')).status).toBe(403);
    const d = await manager.get(`/api/purchases/${a.body.id}`);
    expect(d.body.items.map((i: { assetTag: string }) => i.assetTag)).toEqual(['LAP-0001', 'LAP-0002']);
    expect((await manager.get('/api/purchases/00000000-0000-4000-8000-000000000000')).status).toBe(404);
  });

  it('edits with version, bumps it, audits, and rejects stale versions', async () => {
    const p = (await admin.post('/api/purchases').send(body({ quantity: 2, unitCost: '10.00' }))).body;
    const ok = await admin.patch(`/api/purchases/${p.id}`).send({ version: 1, poNumber: 'PO-9', taxAmount: '5.00', remarks: 'x' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ poNumber: 'PO-9', taxAmount: '5.00', totalAmount: '25.00', version: 2, remarks: 'x' });
    expect((await owner.query(`SELECT 1 FROM audit_logs WHERE action = 'purchase.update' AND record_id = $1`, [p.id])).rowCount).toBe(1);
    const stale = await admin.patch(`/api/purchases/${p.id}`).send({ version: 1, remarks: 'y' });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('STALE_VERSION');
    expect((await admin.patch(`/api/purchases/${p.id}`).send({ version: 2, purchaseDate: '2999-01-01' })).status).toBe(422);
    expect((await admin.patch(`/api/purchases/${p.id}`).send({ remarks: 'no version' })).status).toBe(422);
    expect((await manager.patch(`/api/purchases/${p.id}`).send({ version: 2, remarks: 'z' })).status).toBe(403);
    expect((await admin.patch('/api/purchases/00000000-0000-4000-8000-000000000000').send({ version: 1 })).status).toBe(404);
  });
});

describe('POST /purchases/:id/documents', () => {
  it('attaches a document (defaulting to invoice) and enforces documents.upload', async () => {
    const p = (await admin.post('/api/purchases').send(body({ quantity: 1 }))).body;
    const res = await admin.post(`/api/purchases/${p.id}/documents`).attach('file', PDF, 'later.pdf');
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ docType: 'invoice', purchaseId: p.id, assetId: null });
    expect((await manager.post(`/api/purchases/${p.id}/documents`).attach('file', PDF, 'a.pdf')).status).toBe(403);
    const missing = await admin.post('/api/purchases/00000000-0000-4000-8000-000000000000/documents').attach('file', PDF, 'a.pdf');
    expect(missing.status).toBe(404);
    expect(filesOnDisk()).toHaveLength(1);
  });
});
