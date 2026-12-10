import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPatch, apiPost, type Paginated } from '@/api/client';

export interface AppSettings {
  default_currency: string;
  supported_currencies: string[];
  app_timezone: string;
  warranty_expiry_days: number;
  low_stock_threshold_default: number;
  low_stock_thresholds: Record<string, number>;
  approval_workflow_enabled: boolean;
  session_idle_minutes: number;
  session_absolute_hours: number;
  notification_refresh_minutes: number;
  company_name: string;
  receipt_footer: string;
}

export type SettingsPatch = Partial<AppSettings>;

/** Returns only the keys whose value differs from the saved settings. */
export function diffSettings(saved: AppSettings, draft: AppSettings): SettingsPatch {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(draft) as (keyof AppSettings)[]) {
    if (JSON.stringify(saved[key]) !== JSON.stringify(draft[key])) out[key] = draft[key];
  }
  return out as SettingsPatch;
}

export interface Approval {
  id: string;
  action: 'retire' | 'mark_lost' | 'bulk_update';
  payload: unknown;
  status: 'pending' | 'approved' | 'rejected' | 'failed';
  requestedBy: string;
  requestedByEmail: string | null;
  requestedAt: string;
  decidedByEmail: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
}

export const ACTION_LABELS: Record<Approval['action'], string> = {
  retire: 'Retire asset',
  mark_lost: 'Mark asset lost',
  bulk_update: 'Bulk status update',
};

export function useSettings() {
  return useQuery({
    queryKey: ['settings'],
    queryFn: async ({ signal }) => (await apiGet<{ settings: AppSettings }>('/settings', undefined, signal)).settings,
  });
}

export function useSaveSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (patch: SettingsPatch) => (await apiPatch<{ settings: AppSettings }>('/settings', patch)).settings,
    onSuccess: (s) => qc.setQueryData(['settings'], s),
  });
}

export function usePendingApprovals() {
  return useQuery({
    queryKey: ['approvals', 'pending'],
    queryFn: ({ signal }) =>
      apiGet<Paginated<Approval>>('/approvals', { status: 'pending', page: 1, pageSize: 100 }, signal),
  });
}

export function useDecideApproval() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, decision, note }: { id: string; decision: 'approve' | 'reject'; note?: string }) =>
      apiPost<Approval>(`/approvals/${id}/${decision}`, { note: note || null }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['approvals'] }),
  });
}
