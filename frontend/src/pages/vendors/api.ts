import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { apiGet, type Paginated } from '@/api/client';

export interface Vendor {
  id: string;
  name: string;
  contactPerson: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  gstNumber: string | null;
  website: string | null;
  remarks: string | null;
  isActive: boolean;
  version: number;
}

export interface VendorAsset {
  id: string;
  assetTag: string;
  name: string;
  serialNumber: string | null;
  status: string;
  purchaseId: string;
  purchaseDate: string;
  invoiceNumber: string | null;
  currency: string;
  unitPrice: string;
}

export interface VendorSpend {
  vendorId: string;
  vendorName: string;
  currency: string;
  purchaseCount: number;
  totalSpend: string;
}

export const VENDORS_KEY = ['vendors'] as const;
export const GST_LENGTH = 15;

const optText = (label: string, max: number) =>
  z.string().trim().max(max, `${label} must be at most ${max} characters`);

export const vendorSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(150, 'Name must be at most 150 characters'),
  contactPerson: optText('Contact person', 100),
  email: optText('Email', 254).refine(
    (s) => s === '' || z.string().email().safeParse(s).success,
    'Email must be a valid email address',
  ),
  phone: optText('Phone', 20),
  address: optText('Address', 500),
  gstNumber: z
    .string()
    .trim()
    .refine((s) => s === '' || s.length === GST_LENGTH, 'GST number must be exactly 15 characters')
    .refine((s) => s === '' || /^[0-9A-Za-z]*$/.test(s), 'GST number must be alphanumeric'),
  website: optText('Website', 200).refine((s) => {
    if (s === '') return true;
    try {
      const u = new URL(s);
      return u.protocol === 'http:' || u.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Website must be a valid http or https URL'),
  remarks: optText('Remarks', 1000),
  isActive: z.boolean(),
});
export type VendorFormValues = z.infer<typeof vendorSchema>;

/** Empty optional strings become null so they clear the field; GST is upper-cased. */
export function toVendorBody(v: VendorFormValues) {
  const n = (s: string) => (s === '' ? null : s);
  return {
    name: v.name,
    contactPerson: n(v.contactPerson),
    email: n(v.email),
    phone: n(v.phone),
    address: n(v.address),
    gstNumber: n(v.gstNumber.toUpperCase()),
    website: n(v.website),
    remarks: n(v.remarks),
  };
}

/** Active vendors for selects. */
export function useVendorOptions() {
  return useQuery({
    queryKey: ['lookups', 'vendors'],
    queryFn: ({ signal }) =>
      apiGet<Paginated<Vendor>>('/vendors', { isActive: 'true', pageSize: 200 }, signal),
    select: (r) => r.data,
    staleTime: 0,
  });
}

/** Finds one vendor's spend rows by paging through GET /vendors/spend. */
export async function fetchVendorSpend(vendorId: string, signal?: AbortSignal): Promise<VendorSpend[]> {
  const out: VendorSpend[] = [];
  for (let page = 1; page <= 50; page++) {
    const r = await apiGet<Paginated<VendorSpend>>('/vendors/spend', { page, pageSize: 200 }, signal);
    out.push(...r.data.filter((x) => x.vendorId === vendorId));
    if (page * r.pageSize >= r.total) break;
  }
  return out;
}
