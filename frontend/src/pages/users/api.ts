import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPost, apiPut, type Paginated } from '@/api/client';

export const ROLE_OPTIONS = [
  { key: 'super_admin', name: 'Super Admin' },
  { key: 'it_admin', name: 'IT Admin' },
  { key: 'it_manager', name: 'IT Manager' },
  { key: 'viewer', name: 'Viewer' },
] as const;

export interface UserRow {
  id: string;
  email: string;
  fullName: string;
  roleKey: string;
  roleName: string;
  isActive: boolean;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
}

export const MIN_PASSWORD_LENGTH = 12;

export function validatePassword(p: string): string | null {
  if (p.length < MIN_PASSWORD_LENGTH) return `Password must be at least ${MIN_PASSWORD_LENGTH} characters`;
  if (p.length > 128) return 'Password must be at most 128 characters';
  return null;
}

export function useUserList(page: number, pageSize: number, q: string) {
  return useQuery({
    queryKey: ['users', 'list', page, pageSize, q],
    queryFn: ({ signal }) =>
      apiGet<Paginated<UserRow>>('/users', { page, pageSize, q: q || undefined }, signal),
  });
}

function useUserMutation<V>(fn: (v: V) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries({ queryKey: ['users'] }) });
}

export const useChangeRole = () =>
  useUserMutation(({ id, roleKey }: { id: string; roleKey: string }) => apiPut(`/users/${id}/role`, { roleKey }));

export const useSetActive = () =>
  useUserMutation(({ id, active }: { id: string; active: boolean }) =>
    apiPost(`/users/${id}/${active ? 'activate' : 'deactivate'}`),
  );

export const useResetPassword = () =>
  useUserMutation(({ id, newPassword }: { id: string; newPassword: string }) =>
    apiPost(`/users/${id}/reset-password`, { newPassword }),
  );
