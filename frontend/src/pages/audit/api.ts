import { useQuery } from '@tanstack/react-query';
import { ApiError, apiGet, buildUrl, type Paginated } from '@/api/client';

export interface AuditSummary {
  id: string;
  occurredAt: string;
  userId: string | null;
  userEmail: string | null;
  action: string;
  recordType: string;
  recordId: string | null;
  remarks: string | null;
}

export interface AuditDetail extends AuditSummary {
  previousValue: unknown;
  newValue: unknown;
  ip: string | null;
  userAgent: string | null;
  requestId: string | null;
}

export interface AuditFilterValues {
  user?: string;
  action?: string;
  recordType?: string;
  from?: string;
  to?: string;
}

export function validateAuditFilters(f: AuditFilterValues): string | null {
  if (f.from && f.to && f.from > f.to) return 'The "From" date must not be after the "To" date.';
  return null;
}

export type DiffKind = 'added' | 'removed' | 'changed' | 'unchanged';
export interface DiffRow {
  path: string;
  kind: DiffKind;
  previous: unknown;
  next: unknown;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

function flatten(v: unknown, prefix: string, out: Map<string, unknown>) {
  if (isObj(v) && Object.keys(v).length > 0) {
    for (const [k, x] of Object.entries(v)) flatten(x, prefix ? `${prefix}.${k}` : k, out);
  } else if (prefix) {
    out.set(prefix, v);
  }
}

/** Field-by-field diff. A field is added when absent before, removed when absent after, changed when both differ. */
export function diffValues(previous: unknown, next: unknown): DiffRow[] {
  const a = new Map<string, unknown>();
  const b = new Map<string, unknown>();
  if (isObj(previous)) flatten(previous, '', a);
  else if (previous !== null && previous !== undefined) a.set('(value)', previous);
  if (isObj(next)) flatten(next, '', b);
  else if (next !== null && next !== undefined) b.set('(value)', next);
  const paths = [...new Set([...a.keys(), ...b.keys()])].sort();
  return paths.map((path) => {
    const inA = a.has(path);
    const inB = b.has(path);
    const p = a.get(path);
    const n = b.get(path);
    const kind: DiffKind = !inA
      ? 'added'
      : !inB
        ? 'removed'
        : JSON.stringify(p) === JSON.stringify(n)
          ? 'unchanged'
          : 'changed';
    return { path, kind, previous: p, next: n };
  });
}

const clean = (f: AuditFilterValues) =>
  Object.fromEntries(Object.entries(f).filter(([, v]) => v)) as Record<string, string>;

export function useAuditList(filters: AuditFilterValues, page: number, pageSize: number) {
  return useQuery({
    queryKey: ['audit-logs', 'list', filters, page, pageSize],
    queryFn: ({ signal }) =>
      apiGet<Paginated<AuditSummary>>('/audit-logs', { ...clean(filters), page, pageSize }, signal),
  });
}

export function useAuditEntry(id: string | null) {
  return useQuery({
    queryKey: ['audit-logs', 'entry', id],
    enabled: !!id,
    queryFn: ({ signal }) => apiGet<AuditDetail>(`/audit-logs/${id}`, undefined, signal),
  });
}

export async function downloadAudit(filters: AuditFilterValues): Promise<void> {
  let res: Response;
  try {
    res = await fetch(buildUrl('/audit-logs/export', clean(filters)), {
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
  a.download = `audit-log-${stamp}.xlsx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
