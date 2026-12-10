import { z } from 'zod';
import type { ReportDefinition } from '../types.js';
import { isoDate, sumMoney, uuid, Where } from './common.js';
import { sqlRows } from './sql.js';

const D = (col: string) => `to_char(${col}, 'YYYY-MM-DD')`;

// ---------------------------------------------------------------- Vendor-wise Purchase

const vendorFilter = z.object({
  vendorId: uuid.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
});

export const vendorWisePurchases: ReportDefinition<z.infer<typeof vendorFilter>> = {
  key: 'vendor-wise-purchases',
  title: 'Vendor-wise Purchase',
  permission: 'reports.financial',
  filterSchema: vendorFilter,
  columns: [
    { header: 'Vendor', key: 'vendor', type: 'text' },
    { header: 'Currency', key: 'currency', type: 'text' },
    { header: 'Purchases', key: 'purchases', type: 'int' },
    { header: 'Assets', key: 'assets', type: 'int' },
    { header: 'Tax', key: 'tax', type: 'money' },
    { header: 'Total Amount', key: 'total', type: 'money' },
  ],
  query(db, f, opts) {
    const w = new Where()
      .add('p.vendor_id = ?', f.vendorId)
      .add('p.purchase_date >= ?::date', f.from)
      .add('p.purchase_date <= ?::date', f.to);
    return sqlRows(
      db,
      `SELECT v.name AS vendor, p.currency, count(*)::int AS purchases,
              sum((SELECT count(*) FROM purchase_items i WHERE i.purchase_id = p.id))::int AS assets,
              sum(p.tax_amount) AS tax, sum(p.total_amount) AS total
         FROM purchases p
         JOIN vendors v ON v.id = p.vendor_id
         ${w.sql}
         GROUP BY v.id, v.name, p.currency
         ORDER BY v.name, p.currency`,
      w.params,
      opts,
    );
  },
  summary: (rows) => [
    { label: 'Vendors', value: new Set(rows.map((r) => r.vendor)).size },
    { label: 'Purchases', value: rows.reduce((s, r) => s + Number(r.purchases), 0) },
    { label: 'Total amount (all currencies)', value: sumMoney(rows, 'total') },
  ],
};

// ---------------------------------------------------------------- Purchase History

const historyFilter = z.object({
  vendorId: uuid.optional(),
  categoryId: uuid.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
});

/** One row per purchased asset, with its unit price. */
export const purchaseHistory: ReportDefinition<z.infer<typeof historyFilter>> = {
  key: 'purchase-history',
  title: 'Purchase History',
  permission: 'reports.financial',
  filterSchema: historyFilter,
  columns: [
    { header: 'Purchase Date', key: 'purchase_date', type: 'date' },
    { header: 'Vendor', key: 'vendor', type: 'text' },
    { header: 'Invoice Number', key: 'invoice_number', type: 'text' },
    { header: 'PO Number', key: 'po_number', type: 'text' },
    { header: 'Asset Tag', key: 'asset_tag', type: 'text' },
    { header: 'Category', key: 'category', type: 'text' },
    { header: 'Asset', key: 'name', type: 'text' },
    { header: 'Status', key: 'status', type: 'text' },
    { header: 'Currency', key: 'currency', type: 'text' },
    { header: 'Unit Price', key: 'unit_price', type: 'money' },
  ],
  query(db, f, opts) {
    const w = new Where()
      .add('p.vendor_id = ?', f.vendorId)
      .add('a.category_id = ?', f.categoryId)
      .add('p.purchase_date >= ?::date', f.from)
      .add('p.purchase_date <= ?::date', f.to);
    return sqlRows(
      db,
      `SELECT ${D('p.purchase_date')} AS purchase_date, v.name AS vendor, p.invoice_number, p.po_number,
              a.asset_tag, c.name AS category, a.name, a.status, p.currency, i.unit_price
         FROM purchase_items i
         JOIN purchases p ON p.id = i.purchase_id
         JOIN vendors v ON v.id = p.vendor_id
         JOIN assets a ON a.id = i.asset_id
         JOIN asset_categories c ON c.id = a.category_id
         ${w.sql}
         ORDER BY p.purchase_date DESC, p.invoice_number, i.line_no`,
      w.params,
      opts,
    );
  },
  summary: (rows) => [
    { label: 'Assets purchased', value: rows.length },
    { label: 'Total unit price', value: sumMoney(rows, 'unit_price') },
  ],
};

// ---------------------------------------------------------------- Monthly Asset Purchase

const monthlyFilter = z.object({
  vendorId: uuid.optional(),
  year: z.coerce.number().int().min(1990).max(2200).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
});

export const monthlyAssetPurchases: ReportDefinition<z.infer<typeof monthlyFilter>> = {
  key: 'monthly-asset-purchases',
  title: 'Monthly Asset Purchase',
  permission: 'reports.financial',
  filterSchema: monthlyFilter,
  columns: [
    { header: 'Month', key: 'month', type: 'text' },
    { header: 'Currency', key: 'currency', type: 'text' },
    { header: 'Purchases', key: 'purchases', type: 'int' },
    { header: 'Assets', key: 'assets', type: 'int' },
    { header: 'Total Amount', key: 'total', type: 'money' },
  ],
  query(db, f, opts) {
    const w = new Where()
      .add('p.vendor_id = ?', f.vendorId)
      .add('extract(year FROM p.purchase_date) = ?', f.year)
      .add('p.purchase_date >= ?::date', f.from)
      .add('p.purchase_date <= ?::date', f.to);
    return sqlRows(
      db,
      `SELECT to_char(p.purchase_date, 'YYYY-MM') AS month, p.currency, count(*)::int AS purchases,
              sum((SELECT count(*) FROM purchase_items i WHERE i.purchase_id = p.id))::int AS assets,
              sum(p.total_amount) AS total
         FROM purchases p
         ${w.sql}
         GROUP BY 1, p.currency
         ORDER BY 1, p.currency`,
      w.params,
      opts,
    );
  },
  summary: (rows) => [
    { label: 'Months', value: new Set(rows.map((r) => r.month)).size },
    { label: 'Assets purchased', value: rows.reduce((s, r) => s + Number(r.assets), 0) },
  ],
};
