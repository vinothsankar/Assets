import { z } from 'zod';
import type { ReportDefinition } from '../types.js';
import { sqlRows } from './sql.js';

const filterSchema = z.object({
  status: z.enum(['available', 'assigned', 'reserved', 'under_repair', 'lost', 'retired']).optional(),
  categoryId: z.string().uuid().optional(),
});
type Filters = z.infer<typeof filterSchema>;

/** Includes Retired assets unless a status filter is given (requirement 11.8). */
export const completeAssetInventory: ReportDefinition<Filters> = {
  key: 'complete-asset-inventory',
  title: 'Complete Asset Inventory',
  permission: 'reports.view',
  filterSchema,
  columns: [
    { header: 'Asset Tag', key: 'asset_tag', type: 'text' },
    { header: 'Category', key: 'category', type: 'text' },
    { header: 'Name', key: 'name', type: 'text' },
    { header: 'Brand', key: 'brand', type: 'text' },
    { header: 'Model', key: 'model', type: 'text' },
    { header: 'Serial Number', key: 'serial_number', type: 'text' },
    { header: 'Status', key: 'status', type: 'text' },
    { header: 'Condition', key: 'condition', type: 'text' },
    { header: 'Assigned To', key: 'assigned_to', type: 'text' },
    { header: 'Location', key: 'location', type: 'text' },
    { header: 'Warranty Expiry', key: 'warranty_expiry', type: 'date' },
  ],
  query(db, f, opts) {
    const params: unknown[] = [];
    const where: string[] = [];
    if (f.status) {
      params.push(f.status);
      where.push(`a.status = $${params.length}`);
    }
    if (f.categoryId) {
      params.push(f.categoryId);
      where.push(`a.category_id = $${params.length}`);
    }
    return sqlRows(
      db,
      `SELECT a.asset_tag, c.name AS category, a.name, a.brand, a.model, a.serial_number, a.status,
              a.condition, e.full_name AS assigned_to, l.name AS location,
              to_char(a.warranty_expiry, 'YYYY-MM-DD') AS warranty_expiry
         FROM assets a
         JOIN asset_categories c ON c.id = a.category_id
         LEFT JOIN employees e ON e.id = a.assigned_employee_id
         LEFT JOIN asset_locations l ON l.id = COALESCE(a.storage_location_id, a.office_location_id)
         ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY a.asset_tag`,
      params,
      opts,
    );
  },
  summary(rows) {
    const byStatus = new Map<string, number>();
    for (const r of rows) byStatus.set(String(r.status), (byStatus.get(String(r.status)) ?? 0) + 1);
    return [
      { label: 'Total assets', value: rows.length },
      ...[...byStatus.entries()].sort().map(([s, n]) => ({ label: `Status: ${s}`, value: n })),
    ];
  },
};
