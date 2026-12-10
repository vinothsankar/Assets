import { useQuery } from '@tanstack/react-query';
import { ApiError, apiGet, buildUrl, type Paginated } from '@/api/client';

export interface ReportColumn {
  header: string;
  key: string;
  type: 'text' | 'date' | 'money' | 'int' | string;
}

export interface ReportSummary {
  key: string;
  title: string;
  permission: string;
  canExport: boolean;
  columns: ReportColumn[];
}

export interface ReportPreview {
  data: Record<string, unknown>[];
  page: number;
  pageSize: number;
  total: number;
  columns: ReportColumn[];
}

export type FilterField =
  | 'status'
  | 'categoryId'
  | 'locationId'
  | 'departmentId'
  | 'employeeId'
  | 'employeeStatus'
  | 'assetId'
  | 'vendorId'
  | 'condition'
  | 'from'
  | 'to'
  | 'expiringWithinDays'
  | 'year';

export type ReportFilters = Partial<Record<FilterField, string>>;

const ALL_STATUS = ['available', 'assigned', 'reserved', 'under_repair', 'lost', 'retired'];

export interface FilterSpec {
  label: string;
  kind: 'select' | 'text' | 'date' | 'number';
  options?: { value: string; label: string }[];
  /** Lookup source for `select` fields whose options come from the API. */
  lookup?: 'categories' | 'locations' | 'departments' | 'employees' | 'vendors';
  min?: number;
  max?: number;
}

const opts = (values: string[]) =>
  values.map((v) => ({ value: v, label: v.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) }));

export const FILTER_SPECS: Record<FilterField, FilterSpec> = {
  status: { label: 'Status', kind: 'select', options: opts(ALL_STATUS) },
  categoryId: { label: 'Category', kind: 'select', lookup: 'categories' },
  locationId: { label: 'Location', kind: 'select', lookup: 'locations' },
  departmentId: { label: 'Department', kind: 'select', lookup: 'departments' },
  employeeId: { label: 'Employee', kind: 'select', lookup: 'employees' },
  employeeStatus: { label: 'Employee status', kind: 'select', options: opts(['active', 'inactive', 'resigned']) },
  assetId: { label: 'Asset ID', kind: 'text' },
  vendorId: { label: 'Vendor', kind: 'select', lookup: 'vendors' },
  condition: { label: 'Condition', kind: 'select', options: opts(['new', 'good', 'fair', 'damaged', 'lost']) },
  from: { label: 'From', kind: 'date' },
  to: { label: 'To', kind: 'date' },
  expiringWithinDays: { label: 'Expiring within (days)', kind: 'number', min: 0, max: 3650 },
  year: { label: 'Year', kind: 'number', min: 1990, max: 2200 },
};

/** Filter fields accepted by each report's server-side filter schema. */
export const REPORT_FILTERS: Record<string, FilterField[]> = {
  'complete-asset-inventory': ['status', 'categoryId'],
  'available-stock': ['categoryId', 'locationId'],
  'assigned-assets': ['categoryId', 'departmentId', 'employeeId'],
  'employee-wise-assets': ['categoryId', 'departmentId', 'employeeId', 'employeeStatus'],
  'asset-assignment-history': ['categoryId', 'departmentId', 'employeeId', 'assetId', 'from', 'to'],
  'asset-return-history': ['categoryId', 'departmentId', 'employeeId', 'condition', 'from', 'to'],
  'asset-reassignment-history': ['categoryId', 'employeeId', 'from', 'to'],
  'category-wise-assets': ['categoryId', 'status'],
  'vendor-wise-purchases': ['vendorId', 'from', 'to'],
  'purchase-history': ['vendorId', 'categoryId', 'from', 'to'],
  'warranty-expiry': ['categoryId', 'status', 'from', 'to', 'expiringWithinDays'],
  'damaged-repair-assets': ['categoryId', 'status'],
  'lost-retired-assets': ['categoryId', 'status'],
  'department-wise-assets': ['departmentId', 'categoryId'],
  'monthly-asset-purchases': ['vendorId', 'year', 'from', 'to'],
  'employee-exit-pending-returns': ['departmentId', 'employeeId', 'categoryId'],
};

/** Field-specific option overrides (the lost/retired report only accepts two statuses). */
export function fieldSpec(reportKey: string, field: FilterField): FilterSpec {
  if (reportKey === 'lost-retired-assets' && field === 'status') {
    return { ...FILTER_SPECS.status, options: opts(['lost', 'retired']) };
  }
  return FILTER_SPECS[field];
}

export function filtersFor(reportKey: string): FilterField[] {
  return REPORT_FILTERS[reportKey] ?? [];
}

/** Returns a message when the date range is inverted, otherwise null. */
export function validateFilters(f: ReportFilters): string | null {
  if (f.from && f.to && f.from > f.to) return 'The "From" date must not be after the "To" date.';
  return null;
}

export const REPORTS_KEY = ['reports'] as const;

export function useReportList() {
  return useQuery({
    queryKey: [...REPORTS_KEY, 'list'],
    queryFn: ({ signal }) => apiGet<{ data: ReportSummary[] }>('/reports', undefined, signal),
    select: (r) => r.data,
  });
}

export function useReportPreview(key: string | null, filters: ReportFilters, page: number, pageSize: number) {
  return useQuery({
    queryKey: [...REPORTS_KEY, 'preview', key, filters, page, pageSize],
    enabled: !!key,
    queryFn: ({ signal }) => apiGet<ReportPreview>(`/reports/${key}/preview`, { ...filters, page, pageSize }, signal),
  });
}

interface Lookup {
  id: string;
  name: string;
}

export function useLookupOptions(kind: NonNullable<FilterSpec['lookup']> | undefined) {
  return useQuery({
    queryKey: ['lookups', 'reports', kind],
    enabled: !!kind,
    staleTime: 0,
    queryFn: async ({ signal }): Promise<{ value: string; label: string }[]> => {
      switch (kind) {
        case 'categories':
        case 'locations':
        case 'departments': {
          const r = await apiGet<{ data: Lookup[] }>(`/${kind}`, { pageSize: 200 }, signal);
          return r.data.map((x) => ({ value: x.id, label: x.name }));
        }
        case 'vendors': {
          const r = await apiGet<Paginated<Lookup>>('/vendors', { pageSize: 200 }, signal);
          return r.data.map((x) => ({ value: x.id, label: x.name }));
        }
        default: {
          const r = await apiGet<Paginated<{ id: string; fullName: string }>>('/employees', { pageSize: 100 }, signal);
          return r.data.map((x) => ({ value: x.id, label: x.fullName }));
        }
      }
    },
  });
}

/** Downloads the .xlsx for the given filters. Throws ApiError with the server message on failure. */
export async function downloadReport(key: string, filters: ReportFilters): Promise<void> {
  let res: Response;
  try {
    res = await fetch(buildUrl(`/reports/${key}/export`, filters), {
      credentials: 'include',
      headers: { Accept: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Network error. Check your connection and try again.');
  }
  if (!res.ok) {
    let e: { code?: string; message?: string } = {};
    try {
      e = (await res.json())?.error ?? {};
    } catch {
      /* non-JSON body */
    }
    throw new ApiError(res.status, e.code ?? 'UNKNOWN_ERROR', e.message ?? `Export failed (${res.status})`);
  }
  const blob = await res.blob();
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${key}-${stamp}.xlsx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
