import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type pg from 'pg';
import PDFDocument from 'pdfkit';
import type { Env } from '../../config/env.js';
import { FileNotFoundError, getStorageDriver, isValidStorageKey, type DriverName } from '../../storage/driver.js';

export interface Branding {
  companyName: string;
  footer: string;
}

export interface AssignmentReceipt {
  id: string;
  branding: Branding;
  employee: { code: string; name: string };
  assignmentDate: string;
  assets: { tag: string; name: string }[];
  conditionAtAssignment: string;
  accessories: string | null;
  remarks: string | null;
  acknowledgement:
    | { type: 'typed'; name: string }
    | { type: 'drawn' }
    | null;
  signatureFile: { key: string; driver: DriverName } | null;
}

export interface ReturnReceipt {
  id: string;
  branding: Branding;
  employee: { code: string; name: string };
  assetTag: string;
  assetName: string;
  returnedOn: string;
  condition: string;
  damageDetails: string | null;
  accessoriesReturned: string | null;
  missingAccessories: string | null;
  remarks: string | null;
}

async function loadBranding(pool: pg.Pool): Promise<Branding> {
  const { rows } = await pool.query<{ key: string; value: unknown }>(
    `SELECT key, value FROM application_settings WHERE key IN ('company_name', 'receipt_footer')`,
  );
  const get = (k: string) => {
    const v = rows.find((r) => r.key === k)?.value;
    return typeof v === 'string' ? v.trim() : '';
  };
  return { companyName: get('company_name'), footer: get('receipt_footer') };
}

export async function getAssignmentReceipt(pool: pg.Pool, id: string): Promise<AssignmentReceipt | null> {
  const head = await pool.query<{
    id: string;
    batch_id: string;
    employee_code: string;
    full_name: string;
    assignment_date: string;
    condition_at_assignment: string;
    accessories_included: string | null;
    remarks: string | null;
    acknowledgement_type: 'typed' | 'drawn' | null;
    acknowledgement_name: string | null;
    storage_key: string | null;
    driver: DriverName | null;
  }>(
    `SELECT a.id, a.batch_id, e.employee_code, e.full_name,
            to_char(a.assignment_date, 'YYYY-MM-DD') AS assignment_date,
            a.condition_at_assignment, a.accessories_included, a.remarks,
            a.acknowledgement_type, a.acknowledgement_name, f.storage_key, f.driver
       FROM asset_assignments a
       JOIN employees e ON e.id = a.employee_id
       LEFT JOIN stored_files f ON f.id = a.acknowledgement_file_id
      WHERE a.id = $1`,
    [id],
  );
  const h = head.rows[0];
  if (!h) return null;
  const batch = await pool.query<{ asset_tag: string; name: string }>(
    `SELECT s.asset_tag, s.name
       FROM asset_assignments a JOIN assets s ON s.id = a.asset_id
      WHERE a.batch_id = $1 AND a.employee_id = (SELECT employee_id FROM asset_assignments WHERE id = $2)
      ORDER BY s.asset_tag`,
    [h.batch_id, id],
  );
  return {
    id: h.id,
    branding: await loadBranding(pool),
    employee: { code: h.employee_code, name: h.full_name },
    assignmentDate: h.assignment_date,
    assets: batch.rows.map((r) => ({ tag: r.asset_tag, name: r.name })),
    conditionAtAssignment: h.condition_at_assignment,
    accessories: h.accessories_included,
    remarks: h.remarks,
    acknowledgement:
      h.acknowledgement_type === 'typed'
        ? { type: 'typed', name: h.acknowledgement_name ?? '' }
        : h.acknowledgement_type === 'drawn'
          ? { type: 'drawn' }
          : null,
    signatureFile: h.storage_key && h.driver ? { key: h.storage_key, driver: h.driver } : null,
  };
}

export async function getReturnReceipt(pool: pg.Pool, id: string): Promise<ReturnReceipt | null> {
  const { rows } = await pool.query<{
    id: string;
    employee_code: string;
    full_name: string;
    asset_tag: string;
    asset_name: string;
    returned_on: string;
    condition_at_return: string;
    damage_details: string | null;
    accessories_returned: string | null;
    missing_accessories: string | null;
    remarks: string | null;
  }>(
    `SELECT r.id, e.employee_code, e.full_name, s.asset_tag, s.name AS asset_name,
            to_char(r.returned_on, 'YYYY-MM-DD') AS returned_on, r.condition_at_return, r.damage_details,
            r.accessories_returned, r.missing_accessories, r.remarks
       FROM asset_returns r
       JOIN employees e ON e.id = r.employee_id
       JOIN assets s ON s.id = r.asset_id
      WHERE r.id = $1`,
    [id],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id,
    branding: await loadBranding(pool),
    employee: { code: r.employee_code, name: r.full_name },
    assetTag: r.asset_tag,
    assetName: r.asset_name,
    returnedOn: r.returned_on,
    condition: r.condition_at_return,
    damageDetails: r.damage_details,
    accessoriesReturned: r.accessories_returned,
    missingAccessories: r.missing_accessories,
    remarks: r.remarks,
  };
}

const LEGACY_ACK_KEY = /^acknowledgements\/[0-9a-f-]{36}\.png$/;

async function readStream(stream: AsyncIterable<Buffer | string>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(typeof c === 'string' ? Buffer.from(c) : c);
  return Buffer.concat(chunks);
}

/**
 * Loads the drawn-signature PNG through the storage driver. Signatures written by the assignment
 * service's local acknowledgement store use a `acknowledgements/<uuid>.png` key under
 * STORAGE_LOCAL_DIR; those are read directly from disk. Returns null if the file is unavailable,
 * so a missing image never blocks the receipt.
 */
export async function loadSignature(
  env: Env,
  file: { key: string; driver: DriverName },
): Promise<Buffer | null> {
  try {
    if (isValidStorageKey(file.key)) {
      const driver = await getStorageDriver(env, file.driver);
      return await readStream(await driver.get(file.key));
    }
    if (file.driver === 'local' && LEGACY_ACK_KEY.test(file.key)) {
      const root = path.resolve(process.env.STORAGE_LOCAL_DIR ?? path.join(process.cwd(), 'storage', 'uploads'));
      return await readFile(path.join(root, file.key));
    }
  } catch (err) {
    if (!(err instanceof FileNotFoundError) && (err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  return null;
}

const MARGIN = 50;

function build(draw: (doc: PDFKit.PDFDocument) => void): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: MARGIN, info: { Title: 'Receipt' } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    try {
      draw(doc);
      doc.end();
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

function header(doc: PDFKit.PDFDocument, b: Branding, title: string): void {
  if (b.companyName) doc.font('Helvetica-Bold').fontSize(16).text(b.companyName, { align: 'center' });
  doc.font('Helvetica-Bold').fontSize(14).text(title, { align: 'center' }).moveDown();
  doc.font('Helvetica').fontSize(11);
}

function field(doc: PDFKit.PDFDocument, label: string, value: string | null): void {
  if (!value) return;
  doc.font('Helvetica-Bold').text(`${label}: `, { continued: true }).font('Helvetica').text(value);
}

function footer(doc: PDFKit.PDFDocument, b: Branding): void {
  if (!b.footer) return;
  doc.moveDown(2).font('Helvetica-Oblique').fontSize(9).text(b.footer, { align: 'center' });
}

export function renderAssignmentReceipt(d: AssignmentReceipt, signature: Buffer | null): Promise<Buffer> {
  return build((doc) => {
    header(doc, d.branding, 'Asset Handover Receipt');
    field(doc, 'Employee', `${d.employee.name} (${d.employee.code})`);
    field(doc, 'Assignment date', d.assignmentDate);
    field(doc, 'Condition at assignment', d.conditionAtAssignment);
    field(doc, 'Accessories', d.accessories);
    field(doc, 'Remarks', d.remarks);
    doc.moveDown().font('Helvetica-Bold').text('Assets');
    doc.font('Helvetica');
    for (const a of d.assets) doc.text(`${a.tag}  -  ${a.name}`);
    doc.moveDown().font('Helvetica-Bold').text('Acknowledgement');
    doc.font('Helvetica');
    if (d.acknowledgement?.type === 'typed') {
      field(doc, 'Acknowledged by (typed name)', d.acknowledgement.name);
    } else if (d.acknowledgement?.type === 'drawn') {
      if (signature) {
        try {
          doc.image(signature, { fit: [200, 80] });
        } catch {
          doc.text('Signature on file (image could not be rendered).');
        }
      } else {
        doc.text('Signature on file (image unavailable).');
      }
    } else {
      doc.text('No acknowledgement recorded.');
    }
    footer(doc, d.branding);
  });
}

export function renderReturnReceipt(d: ReturnReceipt): Promise<Buffer> {
  return build((doc) => {
    header(doc, d.branding, 'Asset Return Receipt');
    field(doc, 'Employee', `${d.employee.name} (${d.employee.code})`);
    field(doc, 'Asset', `${d.assetTag}  -  ${d.assetName}`);
    field(doc, 'Return date', d.returnedOn);
    field(doc, 'Returned condition', d.condition);
    field(doc, 'Damage details', d.damageDetails);
    field(doc, 'Accessories returned', d.accessoriesReturned);
    field(doc, 'Missing accessories', d.missingAccessories);
    field(doc, 'Remarks', d.remarks);
    footer(doc, d.branding);
  });
}
