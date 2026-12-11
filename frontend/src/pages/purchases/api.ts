import { z } from 'zod';

export interface Purchase {
  id: string;
  vendorId: string;
  vendor: string;
  invoiceNumber: string | null;
  poNumber: string | null;
  purchaseDate: string;
  currency: string;
  taxAmount: string;
  subtotal: string;
  totalAmount: string;
  quantity: number;
  remarks: string | null;
  version: number;
}

export interface PurchaseItem {
  lineNo: number;
  unitPrice: string;
  assetId: string;
  assetTag: string;
  name: string;
  brand: string | null;
  model: string | null;
  specifications: string | null;
  serialNumber: string | null;
  status: string;
}

export interface PurchaseDocument {
  id: string;
  docType: string;
  title: string | null;
  fileName: string;
  mimeType: string;
  sizeBytes: number | string;
  uploadedAt: string;
}

export interface PurchaseDetail extends Purchase {
  items: PurchaseItem[];
  documents: PurchaseDocument[];
}

export const PURCHASES_KEY = ['purchases'] as const;
export const MAX_QUANTITY = 500;
export const MAX_SERIAL_LENGTH = 100;

const isRealDate = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

function today(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const MONEY = /^\d{1,9}(\.\d{1,2})?$/;

export const purchaseSchema = z
  .object({
    vendorId: z.string().min(1, 'Vendor is required').uuid('Vendor is invalid'),
    categoryId: z.string().min(1, 'Category is required').uuid('Category is invalid'),
    name: z.string().trim().min(1, 'Name is required').max(200, 'Name must be at most 200 characters'),
    quantity: z
      .string()
      .trim()
      .regex(/^\d+$/, 'Quantity must be a whole number from 1 to 500')
      .refine((s) => Number(s) >= 1 && Number(s) <= MAX_QUANTITY, 'Quantity must be a whole number from 1 to 500'),
    unitCost: z
      .string()
      .trim()
      .min(1, 'Unit cost is required')
      .regex(MONEY, 'Unit cost must be between 0.00 and 999,999,999.99 with at most 2 decimals'),
    taxAmount: z
      .string()
      .trim()
      .refine((s) => s === '' || MONEY.test(s), 'Tax amount must be between 0.00 and 999,999,999.99 with at most 2 decimals'),
    purchaseDate: z
      .string()
      .min(1, 'Purchase date is required')
      .refine(isRealDate, 'Purchase date must be a valid date (YYYY-MM-DD)')
      .refine((s) => !isRealDate(s) || s <= today(), 'Purchase date cannot be in the future'),
    invoiceNumber: z.string().trim().max(100, 'Invoice number must be at most 100 characters'),
    poNumber: z.string().trim().max(100, 'PO number must be at most 100 characters'),
    remarks: z.string().trim().max(1000, 'Remarks must be at most 1000 characters'),
    brand: z.string().trim().max(100, 'Brand must be at most 100 characters'),
    model: z.string().trim().max(100, 'Model must be at most 100 characters'),
    specifications: z.string().trim().max(2000, 'Specifications must be at most 2000 characters'),
    serialNumbers: z.array(z.string().max(MAX_SERIAL_LENGTH, `Serial number must be at most ${MAX_SERIAL_LENGTH} characters`).optional()),
  })
  .superRefine((v, ctx) => {
    const qty = /^\d+$/.test(v.quantity) ? Number(v.quantity) : 0;
    const seen = new Map<string, number>();
    v.serialNumbers.slice(0, qty).forEach((raw, i) => {
      const s = (raw ?? '').trim().toLowerCase();
      if (!s) return;
      if (seen.has(s)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['serialNumbers', i],
          message: `Serial number duplicates entry ${seen.get(s)! + 1}`,
        });
      } else {
        seen.set(s, i);
      }
    });
  });
export type PurchaseFormValues = z.infer<typeof purchaseSchema>;

/** Builds the multipart body. Serials are sent as a JSON string, one entry per unit ("" when blank). */
export function toPurchaseFormData(v: PurchaseFormValues, invoice: File | null): FormData {
  const qty = Number(v.quantity);
  const fd = new FormData();
  fd.set('vendorId', v.vendorId);
  fd.set('categoryId', v.categoryId);
  fd.set('name', v.name);
  if (v.brand) fd.set('brand', v.brand);
  if (v.model) fd.set('model', v.model);
  if (v.specifications) fd.set('specifications', v.specifications);
  fd.set('quantity', String(qty));
  fd.set('unitCost', v.unitCost);
  fd.set('purchaseDate', v.purchaseDate);
  if (v.taxAmount) fd.set('taxAmount', v.taxAmount);
  if (v.invoiceNumber) fd.set('invoiceNumber', v.invoiceNumber);
  if (v.poNumber) fd.set('poNumber', v.poNumber);
  if (v.remarks) fd.set('remarks', v.remarks);
  const serials = Array.from({ length: qty }, (_, i) => (v.serialNumbers[i] ?? '').trim());
  if (serials.some((s) => s !== '')) fd.set('serialNumbers', JSON.stringify(serials));
  if (invoice) fd.set('file', invoice);
  return fd;
}

export const FILE_ERROR_CODES = new Set([
  'FILE_TOO_LARGE',
  'INVALID_FILE_TYPE',
  'FILE_EXTENSION_MISMATCH',
  'FILE_EMPTY',
  'INVALID_UPLOAD',
]);

export function documentDownloadUrl(id: string): string {
  return `/api/documents/${id}/download`;
}
