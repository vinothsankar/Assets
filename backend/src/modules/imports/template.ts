import ExcelJS from 'exceljs';

export type ImportKind = 'assets' | 'employees';
export const IMPORT_KINDS: readonly ImportKind[] = ['assets', 'employees'];

export interface ColumnDef {
  key: string;
  header: string;
  required: boolean;
  note: string;
  sample: string;
  /** Fixed values offered as a dropdown. */
  options?: readonly string[];
  /** Dropdown sourced from a reference list loaded from the database. */
  list?: 'categories' | 'officeLocations' | 'storageLocations' | 'locations' | 'departments';
}

export const MAX_IMPORT_ROWS = 5000;
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
export const CONDITIONS = ['new', 'good', 'fair', 'damaged'] as const;

export const COLUMNS: Record<ImportKind, ColumnDef[]> = {
  assets: [
    { key: 'categoryCode', header: 'Category Code', required: true, note: 'Code of an active category, e.g. LAP', sample: 'LAP', list: 'categories' },
    { key: 'name', header: 'Name', required: true, note: 'Up to 200 characters', sample: 'ThinkPad T14' },
    { key: 'brand', header: 'Brand', required: false, note: 'Up to 100 characters', sample: 'Lenovo' },
    { key: 'model', header: 'Model', required: false, note: 'Up to 100 characters', sample: 'T14 Gen 3' },
    { key: 'serialNumber', header: 'Serial Number', required: false, note: 'Unique, not case-sensitive. Up to 100 characters', sample: 'SN-000123' },
    { key: 'condition', header: 'Condition', required: false, note: 'new, good, fair or damaged. Blank means new', sample: 'new', options: CONDITIONS },
    { key: 'officeLocation', header: 'Office Location', required: false, note: 'Name of an existing office location', sample: '', list: 'officeLocations' },
    { key: 'storageLocation', header: 'Storage Location', required: false, note: 'Name of an existing storage location', sample: '', list: 'storageLocations' },
    { key: 'warrantyStart', header: 'Warranty Start', required: false, note: 'Date as YYYY-MM-DD', sample: '2024-01-15' },
    { key: 'warrantyExpiry', header: 'Warranty Expiry', required: false, note: 'Date as YYYY-MM-DD, not before the start', sample: '2027-01-14' },
    { key: 'specifications', header: 'Specifications', required: false, note: 'Up to 2000 characters', sample: '16 GB RAM, 512 GB SSD' },
    { key: 'remarks', header: 'Remarks', required: false, note: 'Up to 1000 characters', sample: '' },
  ],
  employees: [
    { key: 'employeeCode', header: 'Employee Code', required: true, note: 'Unique, up to 30 characters', sample: 'E-1001' },
    { key: 'fullName', header: 'Full Name', required: true, note: 'Up to 150 characters', sample: 'Asha Rao' },
    { key: 'workEmail', header: 'Work Email', required: true, note: 'Unique, valid email address', sample: 'asha.rao@example.com' },
    { key: 'department', header: 'Department', required: true, note: 'Name of an existing department', sample: '', list: 'departments' },
    { key: 'designation', header: 'Designation', required: true, note: 'Up to 100 characters', sample: 'Engineer' },
    { key: 'location', header: 'Office Location', required: true, note: 'Name of an existing location', sample: '', list: 'locations' },
    { key: 'joiningDate', header: 'Joining Date', required: true, note: 'Date as YYYY-MM-DD', sample: '2024-02-01' },
    { key: 'contactNumber', header: 'Contact Number', required: false, note: 'Up to 20 characters', sample: '+91 90000 00000' },
    { key: 'remarks', header: 'Remarks', required: false, note: 'Up to 1000 characters', sample: '' },
  ],
};

export const SHEET_NAME: Record<ImportKind, string> = { assets: 'Assets', employees: 'Employees' };

export interface Lookups {
  categories: Map<string, { id: string; code: string; active: boolean }>;
  officeLocations: Map<string, string>;
  storageLocations: Map<string, string>;
  locations: Map<string, string>;
  departments: Map<string, { id: string; active: boolean }>;
  names: Record<'categories' | 'officeLocations' | 'storageLocations' | 'locations' | 'departments', string[]>;
}

interface Queryable {
  query: <R = any>(sql: string, params?: unknown[]) => Promise<{ rows: R[] }>;
}

/** Reference data used to resolve names in rows and to fill the template's dropdown lists. */
export async function loadLookups(q: Queryable, kind: ImportKind): Promise<Lookups> {
  const lk: Lookups = {
    categories: new Map(),
    officeLocations: new Map(),
    storageLocations: new Map(),
    locations: new Map(),
    departments: new Map(),
    names: { categories: [], officeLocations: [], storageLocations: [], locations: [], departments: [] },
  };
  if (kind === 'assets') {
    const cats = await q.query<{ id: string; code: string; is_active: boolean }>(
      'SELECT id, code, is_active FROM asset_categories ORDER BY code',
    );
    for (const c of cats.rows) {
      lk.categories.set(c.code.toLowerCase(), { id: c.id, code: c.code, active: c.is_active });
      if (c.is_active) lk.names.categories.push(c.code);
    }
  }
  const locs = await q.query<{ id: string; name: string; type: string; is_active: boolean }>(
    'SELECT id, name, type, is_active FROM asset_locations ORDER BY name',
  );
  for (const l of locs.rows) {
    const key = l.name.toLowerCase();
    lk.locations.set(key, l.id);
    if (l.type === 'office') lk.officeLocations.set(key, l.id);
    else lk.storageLocations.set(key, l.id);
    if (l.is_active) {
      lk.names.locations.push(l.name);
      (l.type === 'office' ? lk.names.officeLocations : lk.names.storageLocations).push(l.name);
    }
  }
  if (kind === 'employees') {
    const deps = await q.query<{ id: string; name: string; is_active: boolean }>(
      'SELECT id, name, is_active FROM departments ORDER BY name',
    );
    for (const d of deps.rows) {
      lk.departments.set(d.name.toLowerCase(), { id: d.id, active: d.is_active });
      if (d.is_active) lk.names.departments.push(d.name);
    }
  }
  return lk;
}

const HEADER_FILL: ExcelJS.Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9E1F2' } };
const LIST_KEYS = ['categories', 'officeLocations', 'storageLocations', 'locations', 'departments'] as const;

export async function buildTemplate(kind: ImportKind, lk: Lookups): Promise<Buffer> {
  const cols = COLUMNS[kind];
  const wb = new ExcelJS.Workbook();
  wb.creator = 'ITAM';
  const ws = wb.addWorksheet(SHEET_NAME[kind]);
  const instructions = wb.addWorksheet('Instructions');
  const lists = wb.addWorksheet('Lists');
  lists.state = 'hidden';

  // Reference lists on the hidden sheet, one column per list.
  const listRange = new Map<string, string>();
  LIST_KEYS.forEach((key, i) => {
    const names = lk.names[key];
    const colLetter = String.fromCharCode(65 + i);
    lists.getCell(`${colLetter}1`).value = key;
    names.forEach((n, r) => {
      lists.getCell(`${colLetter}${r + 2}`).value = n;
    });
    listRange.set(key, `Lists!$${colLetter}$2:$${colLetter}$${Math.max(2, names.length + 1)}`);
  });

  ws.columns = cols.map((c) => ({ header: c.header, key: c.key, width: Math.max(16, c.header.length + 4) }));
  const header = ws.getRow(1);
  header.font = { bold: true };
  header.fill = HEADER_FILL;
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.addRow(Object.fromEntries(cols.map((c) => [c.key, c.sample])));

  cols.forEach((c, i) => {
    const column = ws.getColumn(i + 1);
    if (['warrantyStart', 'warrantyExpiry', 'joiningDate'].includes(c.key)) column.numFmt = '@';
    let formulae: string[] | undefined;
    if (c.options) formulae = [`"${c.options.join(',')}"`];
    else if (c.list) formulae = [listRange.get(c.list)!];
    if (!formulae) return;
    for (let r = 2; r <= MAX_IMPORT_ROWS + 1; r++) {
      ws.getCell(r, i + 1).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae,
        showErrorMessage: true,
        errorStyle: 'warning',
        errorTitle: 'Value not in list',
        error: `Choose a ${c.header} from the list.`,
      };
    }
  });

  instructions.columns = [
    { header: 'Column', key: 'column', width: 22 },
    { header: 'Required', key: 'required', width: 12 },
    { header: 'Rules', key: 'note', width: 70 },
  ];
  instructions.getRow(1).font = { bold: true };
  instructions.getRow(1).fill = HEADER_FILL;
  for (const c of cols) instructions.addRow({ column: c.header, required: c.required ? 'Yes' : 'No', note: c.note });
  instructions.addRow({});
  const notes = [
    `Fill the "${SHEET_NAME[kind]}" sheet. Row 1 holds the column names and must not be changed.`,
    'Row 2 is a sample row. Delete or overwrite it before uploading.',
    `Upload an .xlsx file of at most 5 MB and ${MAX_IMPORT_ROWS} data rows.`,
    'The upload is first checked as a preview. Nothing is saved until you confirm.',
    kind === 'assets'
      ? 'Asset tags are assigned automatically when the import is confirmed. New assets start as Available.'
      : 'New employees are created with status Active.',
  ];
  for (const n of notes) instructions.addRow({ column: n });

  return Buffer.from(await wb.xlsx.writeBuffer());
}
