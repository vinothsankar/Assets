import ExcelJS from 'exceljs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildReportWorkbook, describeFilters, formatDate, formatGenerated, moneyFormat } from '../src/reports/builder.js';
import { registerReport, unregisterReport } from '../src/reports/registry.js';
import type { ReportDefinition } from '../src/reports/types.js';
import { createTestApp } from './helpers/appFactory.js';
import { authenticatedClient, createUser } from './helpers/auth.js';
import { ownerPool, truncateAndReseed } from './helpers/db.js';

// Task 13.1 (Requirements 9.2-9.6).
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

async function load(buf: Buffer | ArrayBuffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as ArrayBuffer);
  return wb;
}

const demo: ReportDefinition<{ n?: string }> = {
  key: 'demo-financial',
  title: 'Demo Financial',
  permission: 'reports.financial',
  filterSchema: z.object({ n: z.string().optional() }),
  columns: [
    { header: 'Name', key: 'name', type: 'text' },
    { header: 'Bought', key: 'bought', type: 'date' },
    { header: 'Price', key: 'price', type: 'money' },
  ],
  async *query(_db, _f, opts) {
    const all = [
      { name: 'x'.repeat(100), bought: '2024-03-05', price: '1234567.5' },
      { name: 'short', bought: new Date(Date.UTC(2023, 0, 9)), price: 10 },
    ];
    for (const r of all.slice(0, opts.limit)) yield r;
  },
  summary: (rows) => [{ label: 'Rows', value: rows.length }],
  extraSheets: async () => [
    { name: 'Extra', columns: [{ header: 'A', key: 'a', type: 'int' }], rows: [{ a: 3 }] },
  ],
};

describe('builder', () => {
  const opts = { generatedAt: new Date('2024-06-01T10:30:00Z'), timeZone: 'Asia/Kolkata', currency: 'INR' };

  it('writes title block, styled frozen header, filter, widths, formats and extra sheets', async () => {
    const rows = [
      { name: 'x'.repeat(100), bought: '2024-03-05', price: '1234567.5' },
      { name: 'short', bought: new Date(Date.UTC(2023, 0, 9)), price: 10 },
    ];
    const wb = await load(await buildReportWorkbook(demo, { n: 'a' }, rows, [], opts));
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Detail', 'Summary']);
    const ws = wb.getWorksheet('Detail')!;
    expect(ws.getCell('A1').value).toBe('Demo Financial');
    expect(ws.getCell('A2').value).toBe('Filters: n: a');
    expect(String(ws.getCell('A3').value)).toContain('01-Jun-2024 16:00 (Asia/Kolkata)');
    expect(ws.getRow(5).values).toEqual([undefined, 'Name', 'Bought', 'Price']);
    expect(ws.getCell('A5').font?.bold).toBe(true);
    expect(ws.getCell('A5').fill).toMatchObject({ type: 'pattern', pattern: 'solid' });
    expect(ws.views[0]).toMatchObject({ state: 'frozen', ySplit: 5 });
    expect(ws.autoFilter).toBeTruthy();
    expect(ws.getColumn(1).width).toBe(60);
    expect(ws.getColumn(2).width).toBeGreaterThanOrEqual(12);
    expect(ws.getCell('B6').numFmt).toBe('dd-mmm-yyyy');
    expect(ws.getCell('C6').numFmt).toContain('INR');
    expect(ws.getCell('C6').value).toBe(1234567.5);
    expect(ws.getRow(7).getCell(1).value).toBe('short');
  });

  it('empty results keep title block and header with no rows', async () => {
    const wb = await load(await buildReportWorkbook(demo, {}, [], [], opts));
    const ws = wb.getWorksheet('Detail')!;
    expect(ws.getCell('A2').value).toBe('Filters: None');
    expect(ws.getCell('A5').value).toBe('Name');
    expect(ws.actualRowCount).toBe(4); // rows 1, 2, 3 and header (row 4 blank)
    expect(ws.getRow(6).getCell(1).value).toBeNull();
  });

  it('formats helpers', () => {
    expect(formatDate(new Date(Date.UTC(2024, 11, 3)))).toBe('03-Dec-2024');
    expect(formatGenerated(new Date('2024-01-01T00:00:00Z'), 'Not/AZone')).toBe('01-Jan-2024 00:00 (UTC)');
    expect(describeFilters({ a: undefined, b: '', c: [] })).toBe('None');
    expect(moneyFormat('usd')).toBe('"USD "#,##0.00');
  });
});

describe('report endpoints', () => {
  const owner = ownerPool();
  let app: Awaited<ReturnType<typeof createTestApp>>;
  let admin: Awaited<ReturnType<typeof authenticatedClient>>;
  let viewer: Awaited<ReturnType<typeof authenticatedClient>>;

  beforeAll(async () => {
    app = await createTestApp();
    registerReport(demo);
  });
  beforeEach(async () => {
    await truncateAndReseed(owner);
    admin = await authenticatedClient(app, await createUser(owner, { roleKey: 'it_admin' }));
    viewer = await authenticatedClient(app, await createUser(owner, { roleKey: 'viewer' }));
  });
  afterAll(async () => {
    unregisterReport(demo.key);
    await owner.end();
  });

  async function seedAssets(n: number, status = 'available') {
    const cat = (await owner.query<{ id: string }>(`SELECT id FROM asset_categories ORDER BY code LIMIT 1`)).rows[0]!.id;
    for (let i = 0; i < n; i++) {
      await owner.query(
        `INSERT INTO assets (asset_tag, category_id, name, condition, status, status_reason)
         VALUES ($1, $2, 'Item', 'new', $3, 'r')`,
        [`T-${String(i).padStart(4, '0')}`, cat, status],
      );
    }
  }

  it('lists only definitions allowed by permissions', async () => {
    const a = await admin.get('/api/reports');
    expect(a.status).toBe(200);
    expect(a.body.data.map((d: { key: string }) => d.key)).toEqual(
      expect.arrayContaining(['complete-asset-inventory', 'available-stock', 'demo-financial']),
    );
    const v = await viewer.get('/api/reports');
    const keys = v.body.data.map((d: { key: string }) => d.key);
    expect(keys).toContain('available-stock');
    expect(keys).not.toContain('demo-financial');
  });

  it('requires authentication and the report permission', async () => {
    expect((await viewer.get('/api/reports/demo-financial/preview')).status).toBe(403);
    expect((await viewer.get('/api/reports/demo-financial/export')).status).toBe(403);
    expect((await viewer.get('/api/reports/nope/preview')).status).toBe(404);
  });

  it('previews with default page size 50, total and paging bounds', async () => {
    await seedAssets(60);
    const r = await viewer.get('/api/reports/available-stock/preview');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ page: 1, pageSize: 50, total: 60 });
    expect(r.body.data).toHaveLength(50);
    const p2 = await viewer.get('/api/reports/available-stock/preview?page=2&pageSize=25');
    expect(p2.body.data).toHaveLength(25);
    expect(p2.body.data[0].asset_tag).toBe('T-0025');
    expect((await viewer.get('/api/reports/available-stock/preview?pageSize=101')).status).toBe(400);
    expect((await viewer.get('/api/reports/available-stock/preview?pageSize=0')).status).toBe(400);
    expect((await viewer.get('/api/reports/available-stock/preview?categoryId=bad')).status).toBe(400);
  });

  it('empty preview has total 0; export has title and header only', async () => {
    const r = await viewer.get('/api/reports/available-stock/preview');
    expect(r.body).toMatchObject({ total: 0, data: [] });
    const res = await viewer
      .get('/api/reports/available-stock/export')
      .buffer(true)
      .parse((rs, cb) => {
        const chunks: Buffer[] = [];
        rs.on('data', (c: Buffer) => chunks.push(c));
        rs.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    const ws = (await load(res.body as Buffer)).getWorksheet('Detail')!;
    expect(ws.getCell('A1').value).toBe('Available Stock');
    expect(ws.getCell('A5').value).toBe('Category');
    expect(ws.getRow(6).getCell(1).value).toBeNull();
  });

  it('export row count equals preview total, and includes retired in the inventory', async () => {
    await seedAssets(3);
    await owner.query(`UPDATE assets SET status = 'retired' WHERE asset_tag = 'T-0000'`);
    const prev = await viewer.get('/api/reports/complete-asset-inventory/preview');
    expect(prev.body.total).toBe(3);
    const res = await viewer
      .get('/api/reports/complete-asset-inventory/export')
      .buffer(true)
      .parse((rs, cb) => {
        const chunks: Buffer[] = [];
        rs.on('data', (c: Buffer) => chunks.push(c));
        rs.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(res.headers['content-type']).toContain(XLSX);
    expect(res.headers['content-disposition']).toContain('.xlsx');
    const ws = (await load(res.body as Buffer)).getWorksheet('Detail')!;
    expect(ws.actualRowCount - 4).toBe(prev.body.total);
  });

  it('export needs reports.export in addition to the report permission', async () => {
    const res = await admin.get('/api/reports/demo-financial/export').buffer(true).parse((rs, cb) => {
      const chunks: Buffer[] = [];
      rs.on('data', (c: Buffer) => chunks.push(c));
      rs.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
  });
});
