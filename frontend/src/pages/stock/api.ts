import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { apiGet, type Paginated } from '@/api/client';
import { ASSET_STATUSES, type Asset, type AssetStatus } from '@/pages/assets/api';

export { ASSET_STATUSES };
export type { AssetStatus };

export const STOCK_KEY = ['stock'] as const;
export const INTENDED_NAME_MAX = 100;

export interface StockSummaryRow {
  categoryId: string;
  categoryName: string;
  officeLocationId: string | null;
  officeLocationName: string | null;
  counts: Record<AssetStatus, number>;
  total: number;
  /** Available assets only; retired and other statuses are excluded. */
  availableStock: number;
}

export interface Reservation {
  id: string;
  assetId: string;
  assetTag: string;
  assetName: string;
  intendedEmployeeId: string | null;
  intendedEmployeeName: string | null;
  intendedName: string | null;
  notes: string | null;
  reservedAt: string;
  releasedAt: string | null;
}

export interface Lookup {
  id: string;
  name: string;
}

export interface StockFilters {
  categoryId: string;
  officeLocationId: string;
  storageLocationId: string;
}

export const reserveSchema = z
  .object({
    assetId: z.string().min(1, 'Asset is required'),
    intendedEmployeeId: z.string(),
    intendedName: z.string().trim().max(INTENDED_NAME_MAX, `Name must be 1-${INTENDED_NAME_MAX} characters`),
    notes: z.string().trim().max(1000, 'Notes must be at most 1000 characters'),
  })
  .refine((v) => v.intendedEmployeeId !== '' || v.intendedName !== '', {
    path: ['intendedName'],
    message: 'Provide an intended employee or a name',
  });

export const moveSchema = z.object({
  assetId: z.string().min(1, 'Asset is required'),
  toLocationId: z.string().min(1, 'Office location is required'),
  note: z.string().trim().max(500, 'Note must be at most 500 characters'),
});

export function statusLabel(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ');
}

export function useStockSummary(f: StockFilters) {
  return useQuery({
    queryKey: [...STOCK_KEY, 'summary', f],
    queryFn: ({ signal }) =>
      apiGet<{ data: StockSummaryRow[] }>(
        '/stock/summary',
        { categoryId: f.categoryId, officeLocationId: f.officeLocationId, storageLocationId: f.storageLocationId },
        signal,
      ),
    select: (r) => r.data,
  });
}

export function useOpenReservations(enabled = true) {
  return useQuery({
    queryKey: [...STOCK_KEY, 'reservations'],
    queryFn: ({ signal }) =>
      apiGet<Paginated<Reservation>>('/stock/reservations', { open: true, pageSize: 100 }, signal),
    select: (r) => r.data,
    enabled,
  });
}

export function useAvailableAssets(enabled: boolean) {
  return useQuery({
    queryKey: ['assets', 'available-picker'],
    queryFn: ({ signal }) =>
      apiGet<Paginated<Asset>>('/assets', { status: 'available', pageSize: 100 }, signal),
    select: (r) => r.data,
    enabled,
  });
}

export function useStockCategories() {
  return useQuery({
    queryKey: ['lookups', 'categories'],
    queryFn: ({ signal }) =>
      apiGet<{ data: Lookup[] }>('/categories', { isActive: true, pageSize: 200 }, signal),
    select: (r) => r.data,
    staleTime: 0,
  });
}

export function useLocationsOfType(type: 'office' | 'storage') {
  return useQuery({
    queryKey: ['lookups', 'locations', type],
    queryFn: ({ signal }) =>
      apiGet<{ data: Lookup[] }>('/locations', { isActive: true, type }, signal),
    select: (r) => r.data,
    staleTime: 0,
  });
}

export function useActiveEmployees(enabled: boolean) {
  return useQuery({
    queryKey: ['lookups', 'employees-active'],
    queryFn: ({ signal }) =>
      apiGet<Paginated<{ id: string; fullName: string }>>('/employees', { status: 'active', pageSize: 100 }, signal),
    select: (r) => r.data,
    enabled,
    staleTime: 0,
  });
}
