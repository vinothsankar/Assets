import { AppError } from '../core/errors.js';
import { getDefaultCurrency } from '../domain/money.js';
import { buildReportWorkbook, DEFAULT_MAX_EXPORT_ROWS } from './builder.js';
import type { Db, ReportDefinition, ReportRow } from './types.js';

export const DEFAULT_PREVIEW_PAGE_SIZE = 50;
export const MAX_PREVIEW_PAGE_SIZE = 100;

export interface PreviewResult {
  data: ReportRow[];
  page: number;
  pageSize: number;
  total: number;
  columns: { header: string; key: string; type: string }[];
}

/** Runs the same query the export uses; counts every row, keeps only the requested page. */
export async function previewReport(
  db: Db,
  def: ReportDefinition<any>,
  filters: unknown,
  page: number,
  pageSize: number,
  maxRows: number = DEFAULT_MAX_EXPORT_ROWS,
): Promise<PreviewResult> {
  const start = (page - 1) * pageSize;
  const data: ReportRow[] = [];
  let total = 0;
  for await (const row of def.query(db, filters, { limit: maxRows + 1 })) {
    if (total >= start && data.length < pageSize) data.push(row);
    total++;
  }
  return {
    data,
    page,
    pageSize,
    total,
    columns: def.columns.map((c) => ({ header: c.header, key: c.key, type: c.type })),
  };
}

export async function getAppTimezone(db: Db): Promise<string> {
  const { rows } = await db.query<{ value: unknown }>(
    `SELECT value FROM application_settings WHERE key = 'app_timezone'`,
  );
  const v = rows[0]?.value;
  return typeof v === 'string' && v ? v : 'UTC';
}

export async function exportReport(
  db: Db,
  def: ReportDefinition<any>,
  filters: unknown,
  actorEmail: string,
  maxRows: number = DEFAULT_MAX_EXPORT_ROWS,
  now: Date = new Date(),
): Promise<Buffer> {
  const rows: ReportRow[] = [];
  for await (const row of def.query(db, filters, { limit: maxRows + 1 })) {
    rows.push(row);
    if (rows.length > maxRows) {
      throw AppError.unprocessable(
        'EXPORT_TOO_LARGE',
        `This report has more than ${maxRows} rows. Narrow the filters and try again.`,
        { maxRows },
      );
    }
  }
  const [timeZone, currency, extra] = await Promise.all([
    getAppTimezone(db),
    getDefaultCurrency(db),
    def.extraSheets?.(db, filters) ?? Promise.resolve([]),
  ]);
  return buildReportWorkbook(def, filters, rows, extra, {
    generatedAt: now,
    timeZone,
    currency,
    generatedBy: actorEmail,
  });
}
