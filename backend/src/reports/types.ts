import type pg from 'pg';
import type { z } from 'zod';

export type Db = Pick<pg.Pool, 'query'>;

export type ColumnType = 'text' | 'date' | 'money' | 'int';

export interface ColumnSpec {
  header: string;
  key: string;
  /** Minimum width in characters; the builder widens it to fit the longest value (max 60). */
  width?: number;
  type: ColumnType;
}

export interface SummaryRow {
  label: string;
  value: string | number;
}

export interface SheetSpec {
  name: string;
  columns: ColumnSpec[];
  rows: Record<string, unknown>[];
}

export type ReportRow = Record<string, unknown>;

export interface ReportDefinition<F = unknown> {
  key: string;
  title: string;
  /** `reports.view` for non-financial reports, `reports.financial` for price and purchase reports. */
  permission: 'reports.view' | 'reports.financial';
  filterSchema: z.ZodType<F>;
  /** Streams matching rows. `limit` caps the number of rows produced. */
  query(db: Db, f: F, opts: { limit?: number }): AsyncIterable<ReportRow>;
  columns: ColumnSpec[];
  summary?(rows: ReportRow[], f: F): SummaryRow[];
  extraSheets?(db: Db, f: F): Promise<SheetSpec[]>;
}
