import { z } from 'zod';
import type { ReportDefinition } from '../types.js';
import { sqlRows } from './sql.js';

const filterSchema = z.object({
  categoryId: z.string().uuid().optional(),
  locationId: z.string().uuid().optional(),
});
type Filters = z.infer<typeof filterSchema>;

export const availableStock: ReportDefinition<Filters> = {
  key: 'available-stock',
  title: 'Available Stock',
  permission: 'reports.view',
  filterSchema,
  columns: [
    { header: 'Category', key: 'category', type: 'text' },
    { header: 'Asset Tag', key: 'asset_tag', type: 'text' },
    { header: 'Name', key: 'name', type: 'text' },
    { header: 'Brand', key: 'brand', type: 'text' },
    { header: 'Model', key: 'model', type: 'text' },
    { header: 'Condition', key: 'condition', type: 'text' },
    { header: 'Office', key: 'office', type: 'text' },
    { header: 'Storage Location', key: 'storage', type: 'text' },
  ],
  query(db, f, opts) {
    const params: unknown[] = [];
    const where = [`a.status = 'available'`];
    if (f.categoryId) {
      params.push(f.categoryId);
      where.push(`a.category_id = $${params.length}`);
    }
    if (f.locationId) {
      params.push(f.locationId);
      where.push(`(a.office_location_id = $${params.length} OR a.storage_location_id = $${params.length})`);
    }
    return sqlRows(
      db,
      `SELECT c.name AS category, a.asset_tag, a.name, a.brand, a.model, a.condition,
              o.name AS office, s.name AS storage
         FROM assets a
         JOIN asset_categories c ON c.id = a.category_id
         LEFT JOIN asset_locations o ON o.id = a.office_location_id
         LEFT JOIN asset_locations s ON s.id = a.storage_location_id
        WHERE ${where.join(' AND ')}
        ORDER BY c.name, a.asset_tag`,
      params,
      opts,
    );
  },
  summary(rows) {
    const byCat = new Map<string, number>();
    for (const r of rows) byCat.set(String(r.category), (byCat.get(String(r.category)) ?? 0) + 1);
    return [
      { label: 'Total available', value: rows.length },
      ...[...byCat.entries()].sort().map(([c, n]) => ({ label: c, value: n })),
    ];
  },
};
