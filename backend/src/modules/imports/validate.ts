import ExcelJS from 'exceljs';
import { z } from 'zod';
import { AppError } from '../../core/errors.js';
import { employeeCreateSchema } from '../employees/validation.js';
import {
  COLUMNS,
  CONDITIONS,
  loadLookups,
  MAX_IMPORT_ROWS,
  SHEET_NAME,
  type ColumnDef,
  type ImportKind,
  type Lookups,
} from './template.js';

export type RawValues = Record<string, string>;
export interface RawRow {
  row: number;
  values: RawValues;
}
export interface RowError {
  row: number;
  column: string;
  reason: string;
}
export interface ValidRow {
  row: number;
  data: Record<string, unknown>;
}

interface Queryable {
  query: <R = any>(sql: string, params?: unknown[]) => Promise<{ rows: R[] }>;
}

// ---------- reading the workbook ----------

function cellText(cell: ExcelJS.Cell): string {
  const v = cell.value;
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  try {
    return String(cell.text ?? '').trim();
  } catch {
    return '';
  }
}

/** Reads the data rows. Throws 422 for an unreadable file, wrong headers or too many rows. */
export async function readWorkbook(kind: ImportKind, buffer: Buffer): Promise<RawRow[]> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw AppError.unprocessable('INVALID_FILE', 'The file could not be read as an Excel (.xlsx) workbook');
  }
  const ws = wb.getWorksheet(SHEET_NAME[kind]) ?? wb.worksheets[0];
  if (!ws) throw AppError.unprocessable('INVALID_FILE', 'The workbook has no worksheet');

  const cols = COLUMNS[kind];
  const byHeader = new Map(cols.map((c) => [c.header.toLowerCase(), c]));
  const colIndex = new Map<string, number>(); // key -> column number
  ws.getRow(1).eachCell({ includeEmpty: false }, (cell, n) => {
    const def = byHeader.get(cellText(cell).toLowerCase());
    if (def && !colIndex.has(def.key)) colIndex.set(def.key, n);
  });
  const missing = cols.filter((c) => c.required && !colIndex.has(c.key)).map((c) => c.header);
  if (missing.length) {
    throw AppError.unprocessable(
      'INVALID_TEMPLATE',
      `The file does not match the template. Missing column(s): ${missing.join(', ')}`,
      { missing },
    );
  }

  const rows: RawRow[] = [];
  ws.eachRow({ includeEmpty: false }, (r, rowNumber) => {
    if (rowNumber === 1) return;
    const values: RawValues = {};
    let any = false;
    for (const c of cols) {
      const n = colIndex.get(c.key);
      const t = n ? cellText(r.getCell(n)) : '';
      values[c.key] = t;
      if (t) any = true;
    }
    if (any) rows.push({ row: rowNumber, values });
  });
  if (rows.length > MAX_IMPORT_ROWS) {
    throw AppError.unprocessable(
      'TOO_MANY_ROWS',
      `The file contains ${rows.length} data rows. The maximum is ${MAX_IMPORT_ROWS} rows per import.`,
      { rows: rows.length, maxRows: MAX_IMPORT_ROWS },
    );
  }
  return rows;
}

// ---------- validation ----------

const colByKey = (kind: ImportKind) => new Map(COLUMNS[kind].map((c) => [c.key, c]));

const isRealDate = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
const dateField = (label: string) =>
  z
    .string(`${label} must be a date (YYYY-MM-DD)`)
    .refine(isRealDate, `${label} must be a valid date (YYYY-MM-DD)`)
    .nullish();
const textField = (label: string, max: number) =>
  z
    .string(`${label} is required`)
    .trim()
    .min(1, `${label} is required`)
    .max(max, `${label} must be at most ${max} characters`);
const optField = (label: string, max: number) =>
  z
    .string(`${label} must be text`)
    .trim()
    .max(max, `${label} must be at most ${max} characters`)
    .nullish()
    .transform((v) => (v ? v : null));

const assetRowSchema = z.object({
  name: textField('Name', 200),
  brand: optField('Brand', 100),
  model: optField('Model', 100),
  serialNumber: optField('Serial number', 100),
  condition: z.enum(CONDITIONS, 'Condition must be new, good, fair or damaged'),
  specifications: optField('Specifications', 2000),
  remarks: optField('Remarks', 1000),
  warrantyStart: dateField('Warranty start'),
  warrantyExpiry: dateField('Warranty expiry'),
});

const blankToUndefined = (values: RawValues, skip: string[] = []) =>
  Object.fromEntries(Object.entries(values).filter(([k, v]) => v !== '' && !skip.includes(k)));

function addIssues(errors: RowError[], row: number, kind: ImportKind, error: z.ZodError, keyOf: (k: string) => string) {
  const cols = colByKey(kind);
  for (const issue of error.issues) {
    const key = keyOf(String(issue.path[0] ?? ''));
    errors.push({ row, column: cols.get(key)?.header ?? key, reason: issue.message });
  }
}

export interface ValidationResult {
  valid: ValidRow[];
  errors: RowError[];
}

/** Validates all rows against the current database state. Pure reads; safe for preview and for commit. */
export async function validateRows(q: Queryable, kind: ImportKind, rows: RawRow[]): Promise<ValidationResult> {
  const lk = await loadLookups(q, kind);
  const res = kind === 'assets' ? await validateAssets(q, rows, lk) : await validateEmployees(q, rows, lk);
  res.errors.sort((a, b) => a.row - b.row);
  return res;
}

const header = (kind: ImportKind, key: string) => (colByKey(kind).get(key) as ColumnDef).header;

async function validateAssets(q: Queryable, rows: RawRow[], lk: Lookups): Promise<ValidationResult> {
  const errors: RowError[] = [];
  const valid: ValidRow[] = [];
  const err = (row: number, key: string, reason: string) =>
    errors.push({ row, column: header('assets', key), reason });

  // Serials already in the database (case-insensitive).
  const serials = [...new Set(rows.map((r) => r.values.serialNumber!.trim().toLowerCase()).filter(Boolean))];
  const inDb = new Set<string>();
  if (serials.length) {
    const found = await q.query<{ s: string }>(
      'SELECT lower(serial_number) AS s FROM assets WHERE lower(serial_number) = ANY($1::text[])',
      [serials],
    );
    for (const r of found.rows) inDb.add(r.s);
  }
  const firstSeen = new Map<string, number>();

  for (const r of rows) {
    const before = errors.length;
    const v = r.values;

    const code = v.categoryCode!.trim();
    let categoryId: string | null = null;
    let categoryCode: string | null = null;
    if (!code) err(r.row, 'categoryCode', 'Category code is required');
    else {
      const cat = lk.categories.get(code.toLowerCase());
      if (!cat) err(r.row, 'categoryCode', `Category "${code}" does not exist`);
      else if (!cat.active) err(r.row, 'categoryCode', `Category "${code}" is inactive`);
      else {
        categoryId = cat.id;
        categoryCode = cat.code;
      }
    }

    const parsed = assetRowSchema.safeParse({
      ...blankToUndefined(v, ['categoryCode', 'officeLocation', 'storageLocation']),
      condition: (v.condition!.trim() || 'new').toLowerCase(),
    });
    if (!parsed.success) addIssues(errors, r.row, 'assets', parsed.error, (k) => k);

    let officeLocationId: string | null = null;
    let storageLocationId: string | null = null;
    const office = v.officeLocation!.trim();
    if (office) {
      officeLocationId = lk.officeLocations.get(office.toLowerCase()) ?? null;
      if (!officeLocationId) err(r.row, 'officeLocation', `Office location "${office}" does not exist`);
    }
    const storage = v.storageLocation!.trim();
    if (storage) {
      storageLocationId = lk.storageLocations.get(storage.toLowerCase()) ?? null;
      if (!storageLocationId) err(r.row, 'storageLocation', `Storage location "${storage}" does not exist`);
    }

    if (parsed.success) {
      const d = parsed.data;
      if (d.warrantyStart && d.warrantyExpiry && d.warrantyExpiry < d.warrantyStart) {
        err(r.row, 'warrantyExpiry', 'Warranty expiry cannot be earlier than the warranty start');
      }
    }
    const serial = v.serialNumber!.trim().toLowerCase();
    if (serial) {
      const first = firstSeen.get(serial);
      if (first !== undefined) {
        err(r.row, 'serialNumber', `Duplicate serial number: also used on row ${first}`);
      } else {
        firstSeen.set(serial, r.row);
        if (inDb.has(serial)) err(r.row, 'serialNumber', 'An asset with this serial number already exists');
      }
    }
    if (parsed.success) {
      const d = parsed.data;
      if (errors.length === before) {
        valid.push({
          row: r.row,
          data: {
            ...d,
            categoryId,
            categoryCode,
            officeLocationId,
            storageLocationId,
            warrantyStart: d.warrantyStart ?? null,
            warrantyExpiry: d.warrantyExpiry ?? null,
          },
        });
      }
    }
  }
  return { valid, errors };
}

const EMPLOYEE_KEY_MAP: Record<string, string> = {
  departmentId: 'department',
  locationId: 'location',
};

async function validateEmployees(q: Queryable, rows: RawRow[], lk: Lookups): Promise<ValidationResult> {
  const errors: RowError[] = [];
  const valid: ValidRow[] = [];
  const err = (row: number, key: string, reason: string) =>
    errors.push({ row, column: header('employees', key), reason });

  const codes = [...new Set(rows.map((r) => r.values.employeeCode!.trim().toLowerCase()).filter(Boolean))];
  const emails = [...new Set(rows.map((r) => r.values.workEmail!.trim().toLowerCase()).filter(Boolean))];
  const codeInDb = new Set<string>();
  const emailInDb = new Set<string>();
  if (codes.length || emails.length) {
    const found = await q.query<{ c: string; e: string }>(
      `SELECT lower(employee_code) AS c, lower(work_email) AS e FROM employees
        WHERE lower(employee_code) = ANY($1::text[]) OR lower(work_email) = ANY($2::text[])`,
      [codes, emails],
    );
    for (const r of found.rows) {
      codeInDb.add(r.c);
      emailInDb.add(r.e);
    }
  }
  const codeSeen = new Map<string, number>();
  const emailSeen = new Map<string, number>();

  for (const r of rows) {
    const before = errors.length;
    const v = r.values;
    const dept = v.department!.trim();
    const loc = v.location!.trim();
    let departmentId: string | undefined;
    let locationId: string | undefined;
    if (dept) {
      const d = lk.departments.get(dept.toLowerCase());
      if (!d) err(r.row, 'department', `Department "${dept}" does not exist`);
      else departmentId = d.id;
    }
    if (loc) {
      locationId = lk.locations.get(loc.toLowerCase());
      if (!locationId) err(r.row, 'location', `Office location "${loc}" does not exist`);
    }

    // Same field rules as POST /employees. A blank department or location is reported by the shared schema.
    const parsed = employeeCreateSchema.safeParse({
      ...blankToUndefined(v, ['department', 'location']),
      departmentId,
      locationId,
      status: 'active',
    });
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const k = String(issue.path[0] ?? '');
        const key = EMPLOYEE_KEY_MAP[k] ?? k;
        // Skip the generic "invalid" message when the name lookup already reported the problem.
        if ((k === 'departmentId' && dept) || (k === 'locationId' && loc)) continue;
        err(r.row, key, issue.message);
      }
    }
    const code = v.employeeCode!.trim().toLowerCase();
    const email = v.workEmail!.trim().toLowerCase();
    if (code) {
      const first = codeSeen.get(code);
      if (first !== undefined) err(r.row, 'employeeCode', `Duplicate employee code: also used on row ${first}`);
      else {
        codeSeen.set(code, r.row);
        if (codeInDb.has(code)) err(r.row, 'employeeCode', 'An employee with this code already exists');
      }
    }
    if (email) {
      const first = emailSeen.get(email);
      if (first !== undefined) err(r.row, 'workEmail', `Duplicate work email: also used on row ${first}`);
      else {
        emailSeen.set(email, r.row);
        if (emailInDb.has(email)) err(r.row, 'workEmail', 'An employee with this work email already exists');
      }
    }
    if (parsed.success && errors.length === before) valid.push({ row: r.row, data: { ...parsed.data } });
  }
  return { valid, errors };
}
