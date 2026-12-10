import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPost, type Paginated } from '@/api/client';
import { DASHBOARD_KEY } from '@/pages/dashboard/api';

export interface NotificationDto {
  id: string;
  type: string;
  severity: string | null;
  title: string;
  message: string;
  refType: string | null;
  refId: string | null;
  createdAt: string;
  isRead: boolean;
  isDismissed: boolean;
}

export type NotificationPage = Paginated<NotificationDto> & { unreadCount: number };

export const NOTIFICATIONS_KEY = ['notifications'] as const;

/** Latest undismissed notifications for the signed-in user plus the unread badge count. */
export function useNotifications(enabled = true) {
  return useQuery({
    queryKey: [...NOTIFICATIONS_KEY, 'list'],
    queryFn: ({ signal }) => apiGet<NotificationPage>('/notifications', { page: 1, pageSize: 10 }, signal),
    enabled,
    refetchInterval: 60_000,
    retry: false,
  });
}

function useStateMutation(action: 'read' | 'dismiss') {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiPost<NotificationDto>(`/notifications/${encodeURIComponent(id)}/${action}`),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: NOTIFICATIONS_KEY });
      void qc.invalidateQueries({ queryKey: DASHBOARD_KEY });
    },
  });
}

export const useMarkRead = () => useStateMutation('read');
export const useDismiss = () => useStateMutation('dismiss');
