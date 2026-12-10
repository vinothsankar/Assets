import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { apiGet } from '@/api/client';

export const ASSET_STATUSES = ['available', 'assigned', 'reserved', 'under_repair', 'lost', 'retired'] as const;
export const ASSET_CONDITIONS = ['new', 'good', 'fair', 'damaged'] as const;
export type AssetStatus = (typeof ASSET_STATUSES)[number];
export type AssetCondition = (typeof ASSET_CONDITIONS)[number];

export const ASSET_NAME_MAX = 200;

export interface Asset {
  id: string;
  assetTag: string;
  categoryId: string;
  category: string;
  categoryCode: string;
  name: string;
  brand: string | null;
  model: string | null;
  serialNumber: string | null;
  specifications: string | null;
  description: string | null;
  condition: AssetCondition;
  status: AssetStatus;
  statusReason: string | null;
  assignedEmployeeId: string | null;
  officeLocationId: string | null;
  officeLocation: string | null;
  storageLocationId: string | null;
  storageLocation: string | null;
  warrantyStart: string | null;
  warrantyExpiry: string | null;
  remarks: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface AssetHistoryEvent {
  id: string;
  eventType: string;
  occurredAt: string;
  actor: string | null;
  employeeId: string | null;
  fromStatus: string | null;
  toStatus: string | null;
  summary: string;
}

export interface Lookup {
  id: string;
  name: string;
}

export const ASSETS_KEY = ['assets'] as const;

const isRealDate = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

const optText = (label: string, max: number) =>
  z.string().trim().max(max, `${label} must be at most ${max} characters`);
const optDate = (label: string) =>
  z.string().refine((s) => s === '' || isRealDate(s), `${label} must be a valid date (YYYY-MM-DD)`);
const optUuid = (label: string) =>
  z.string().refine((s) => s === '' || z.string().uuid().safeParse(s).success, `${label} is invalid`);

export const assetSchema = z
  .object({
    categoryId: z.string().min(1, 'Category is required').uuid('Category is invalid'),
    name: z
      .string()
      .trim()
      .min(1, 'Name is required')
      .max(ASSET_NAME_MAX, `Name must be at most ${ASSET_NAME_MAX} characters`),
    brand: optText('Brand', 100),
    model: optText('Model', 100),
    serialNumber: optText('Serial number', 100),
    specifications: optText('Specifications', 2000),
    description: optText('Description', 2000),
    condition: z.enum(ASSET_CONDITIONS, { message: 'Condition must be new, good, fair or damaged' }),
    officeLocationId: optUuid('Office location'),
    storageLocationId: optUuid('Storage location'),
    warrantyStart: optDate('Warranty start'),
    warrantyExpiry: optDate('Warranty expiry'),
    remarks: optText('Remarks', 1000),
  })
  .refine((v) => !v.warrantyStart || !v.warrantyExpiry || v.warrantyExpiry >= v.warrantyStart, {
    path: ['warrantyExpiry'],
    message: 'Warranty expiry cannot be earlier than the warranty start',
  });
export type AssetFormValues = z.infer<typeof assetSchema>;

/** Converts form values to the API body: empty optional strings become null so they clear the field. */
export function toAssetBody(v: AssetFormValues) {
  const n = (s: string) => (s === '' ? null : s);
  return {
    name: v.name,
    brand: n(v.brand),
    model: n(v.model),
    serialNumber: n(v.serialNumber),
    specifications: n(v.specifications),
    description: n(v.description),
    condition: v.condition,
    officeLocationId: n(v.officeLocationId),
    storageLocationId: n(v.storageLocationId),
    warrantyStart: n(v.warrantyStart),
    warrantyExpiry: n(v.warrantyExpiry),
    remarks: n(v.remarks),
  };
}

export function useAssetLocations() {
  return useQuery({
    queryKey: ['lookups', 'locations'],
    queryFn: ({ signal }) => apiGet<{ data: Lookup[] }>('/locations', { isActive: true }, signal),
    select: (r) => r.data,
    staleTime: 0,
  });
}

export function useAssetCategories() {
  return useQuery({
    queryKey: ['lookups', 'categories'],
    queryFn: ({ signal }) =>
      apiGet<{ data: Lookup[] }>('/categories', { isActive: true, pageSize: 200 }, signal),
    select: (r) => r.data,
    staleTime: 0,
  });
}
