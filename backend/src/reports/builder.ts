import ExcelJS from 'exceljs';
import type { ColumnSpec, ReportDefinition, ReportRow, SheetSpec } from './types.js';

export const MAX_COLUMN_WIDTH = 60;
export const MIN_COLUMN_WIDTH = 8;
export const DATE_FORMAT = 'dd-mmm-yyyy';
export const DEFAULT_MAX_EXPORT_ROWS = 50_000;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Parses a Date or YYYY-MM-DD / ISO string to a UTC-midnight Date; null when not a date. */
export function toDate(v: unknown): Date | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  if (typeof v !== 'string' || v === '') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  if (m) return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** DD-MMM-YYYY from the UTC calendar fields. */
export function formatDate(d: Date): string {
  return `${String(d.getUTCDate()).padStart(2, '0')}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()}`;
}

/** "DD-MMM-YYYY HH:mm (Zone)" in the given IANA zone (UTC when the zone is invalid). */
export function formatGenerated(at: Date, timeZone: string): string {
  let tz = timeZone;
  let parts: Intl.DateTimeFormatPart[];
  const make = (z: string) =>
    new Intl.DateTimeFormat('en-GB', {
      timeZone: z,
      year: 'numeric',
      month: 'numeric',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(at);
  try {
    parts = make(tz);
  } catch {
    tz = 'UTC';
    parts = make(tz);
  }
  const p = (t: string) => parts.find((x) => x.type === t)!.value;
  return `${p('day')}-${MONTHS[Number(p('month')) - 1]}-${p('year')} ${p('hour')}:${p('minute')} (${tz})`;
}

/** Excel number format for money. INR uses Indian digit grouping. */
export function moneyFormat(currency: string): string {
  const c = currency.toUpperCase();
  if (c === 'INR') {
    return '[>=10000000]"INR "##\\,##\\,##\\,##0.00;[>=100000]"INR "##\\,##\\,##0.00;"INR "##,##0.00';
  }
  return `"${c} "#,##0.00`;
}

function describeFilterValue(v: unknown): string {
  if (v instanceof Date) return formatDate(v);
  if (Array.isArray(v)) return v.map(describeFilterValue).join(', ');
  return String(v);
}

/** "key: value; ..." for applied filters, or "None". */
export function describeFilters(filters: unknown): string {
  if (!filters || typeof filters !== 'object') return 'None';
  const parts = Object.entries(filters as Record<string, unknown>)
    .filter(([, v]) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0))
    .map(([k, v]) => `${k}: ${describeFilterValue(v)}`);
  return parts.length ? parts.join('; ') : 'None';
}

function cellValue(col: ColumnSpec, raw: unknown): ExcelJS.CellValue {
  if (raw === undefined || raw === null || raw === '') return null;
  switch (col.type) {
    case 'date':
      return toDate(raw);
    case 'money':
    case 'int': {
      const n = typeof raw === 'number' ? raw : Number(raw);
      return Number.isFinite(n) ? n : String(raw);
    }
    default:
      return raw instanceof Date ? formatDate(raw) : String(raw);
  }
}

function displayLength(col: ColumnSpec, v: ExcelJS.CellValue): number {
  if (v === null) return 0;
  if (v instanceof Date) return DATE_FORMAT.length;
  if (typeof v === 'number') return col.type === 'money' ? v.toFixed(2).length + 6 : String(v).length;
  return Math.max(...String(v).split('\n').map((l) => l.length));
}

const HEADER_FILL: ExcelJS.Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9E1F2' } };

/** Writes a header row (bold, filled, frozen, auto-filter) then the rows; sets fitted widths. */
function writeTable(
  ws: ExcelJS.Worksheet,
  columns: ColumnSpec[],
  rows: ReportRow[],
  headerRow: number,
  currency: string,
): void {
  const widths = columns.map((c) => Math.max(c.width ?? 0, MIN_COLUMN_WIDTH, c.header.length + 3));
  const header = ws.getRow(headerRow);
  columns.forEach((c, i) => {
    const cell = header.getCell(i + 1);
    cell.value = c.header;
    cell.font = { bold: true };
    cell.fill = HEADER_FILL;
    cell.alignment = { vertical: 'middle' };
  });

  rows.forEach((row, r) => {
    const xr = ws.getRow(headerRow + 1 + r);
    columns.forEach((c, i) => {
      const v = cellValue(c, row[c.key]);
      const cell = xr.getCell(i + 1);
      cell.value = v;
      if (c.type === 'date') cell.numFmt = DATE_FORMAT;
      else if (c.type === 'money') cell.numFmt = moneyFormat(currency);
      else if (c.type === 'int') cell.numFmt = '0';
      widths[i] = Math.max(widths[i]!, displayLength(c, v) + 2);
    });
  });

  columns.forEach((_c, i) => {
    ws.getColumn(i + 1).width = Math.min(MAX_COLUMN_WIDTH, widths[i]!);
  });
  ws.views = [{ state: 'frozen', ySplit: headerRow, xSplit: 0 }];
  ws.autoFilter = {
    from: { row: headerRow, column: 1 },
    to: { row: headerRow, column: Math.max(columns.length, 1) },
  };
}

export interface BuildOptions {
  generatedAt: Date;
  timeZone: string;
  currency: string;
  generatedBy?: string;
}

/** Builds the workbook buffer from already-fetched rows. */
export async function buildReportWorkbook(
  def: ReportDefinition<any>,
  filters: unknown,
  rows: ReportRow[],
  extraSheets: SheetSpec[],
  opts: BuildOptions,
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'ITAM';
  wb.created = opts.generatedAt;

  const detail = wb.addWorksheet('Detail');
  detail.getCell('A1').value = def.title;
  detail.getCell('A1').font = { bold: true, size: 14 };
  detail.getCell('A2').value = `Filters: ${describeFilters(filters)}`;
  detail.getCell('A3').value = `Generated: ${formatGenerated(opts.generatedAt, opts.timeZone)}${
    opts.generatedBy ? ` by ${opts.generatedBy}` : ''
  }`;
  const HEADER_ROW = 5;
  writeTable(detail, def.columns, rows, HEADER_ROW, opts.currency);

  if (def.summary) {
    const ws = wb.addWorksheet('Summary');
    ws.getCell('A1').value = `${def.title} - Summary`;
    ws.getCell('A1').font = { bold: true, size: 14 };
    const items = def.summary(rows, filters);
    writeTable(
      ws,
      [
        { header: 'Item', key: 'label', type: 'text' },
        { header: 'Value', key: 'value', type: 'text' },
      ],
      items.map((s) => ({ label: s.label, value: s.value })),
      3,
      opts.currency,
    );
  }

  for (const s of extraSheets) {
    const ws = wb.addWorksheet(s.name.slice(0, 31));
    writeTable(ws, s.columns, s.rows, 1, opts.currency);
  }

  return Buffer.from(await wb.xlsx.writeBuffer());
}
