import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiDelete, apiGet, apiPatch, apiPost, apiPut, type Paginated } from '@/api/client';

/**
 * What the signed-in user may do to an account. The server decides this (src/domain/userPolicy.ts);
 * the UI only shows or hides controls from these flags and never compares role names itself.
 */
export interface UserCapabilities {
  edit: boolean;
  changeRole: boolean;
  changeStatus: boolean;
  resetPassword: boolean;
  delete: boolean;
}

export interface UserRow {
  id: string;
  email: string;
  fullName: string;
  roleKey: string;
  roleName: string;
  isActive: boolean;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  isSelf: boolean;
  capabilities: UserCapabilities;
}

export interface RoleOption {
  key: string;
  name: string;
}

export interface UserPolicy {
  canCreate: boolean;
  /** Roles the signed-in user may give to a user. */
  assignableRoles: RoleOption[];
  /** Every role, for the list filter. */
  roles: RoleOption[];
}

export type UserList = Paginated<UserRow> & { policy: UserPolicy };

export interface UserFilters {
  q: string;
  roleKey: string;
  isActive: string;
}

export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 128;

export function validatePassword(p: string): string | null {
  if (p.length < MIN_PASSWORD_LENGTH) return `Password must be at least ${MIN_PASSWORD_LENGTH} characters`;
  if (p.length > MAX_PASSWORD_LENGTH) return `Password must be at most ${MAX_PASSWORD_LENGTH} characters`;
  return null;
}

const base = {
  fullName: z.string().trim().min(1, 'Full name is required').max(200, 'Full name must be at most 200 characters'),
  email: z.string().trim().min(1, 'Email is required').max(254, 'Email must be at most 254 characters').email('Email is invalid'),
  roleKey: z.string().min(1, 'Role is required'),
};

export const createUserSchema = z.object({
  ...base,
  password: z
    .string()
    .min(MIN_PASSWORD_LENGTH, `Password must be at least ${MIN_PASSWORD_LENGTH} characters`)
    .max(MAX_PASSWORD_LENGTH, `Password must be at most ${MAX_PASSWORD_LENGTH} characters`),
});
export const editUserSchema = z.object({ fullName: base.fullName, email: base.email, roleKey: base.roleKey });

export const USERS_KEY = ['users'] as const;

export function useUserList(filters: UserFilters, page: number, pageSize: number) {
  return useQuery({
    queryKey: [...USERS_KEY, 'list', filters, page, pageSize],
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) =>
      apiGet<UserList>(
        '/users',
        {
          page,
          pageSize,
          q: filters.q || undefined,
          roleKey: filters.roleKey || undefined,
          isActive: filters.isActive || undefined,
        },
        signal,
      ),
  });
}

function useUserMutation<V, R = unknown>(fn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => qc.invalidateQueries({ queryKey: USERS_KEY }),
  });
}

export const useCreateUser = () =>
  useUserMutation((v: { email: string; fullName: string; roleKey: string; password: string }) =>
    apiPost<UserRow>('/users', v),
  );

/** Saves only what changed: details through PATCH, role through its own endpoint. */
export const useUpdateUser = () =>
  useUserMutation(
    async (v: { id: string; details?: { email?: string; fullName?: string }; roleKey?: string }) => {
      if (v.details) await apiPatch<UserRow>(`/users/${v.id}`, v.details);
      if (v.roleKey) await apiPut<UserRow>(`/users/${v.id}/role`, { roleKey: v.roleKey });
    },
  );

export const useSetActive = () =>
  useUserMutation(({ id, active }: { id: string; active: boolean }) =>
    apiPost<UserRow>(`/users/${id}/${active ? 'activate' : 'deactivate'}`),
  );

export const useResetPassword = () =>
  useUserMutation(({ id, newPassword }: { id: string; newPassword: string }) =>
    apiPost(`/users/${id}/reset-password`, { newPassword }),
  );

export const useDeleteUser = () => useUserMutation((id: string) => apiDelete(`/users/${id}`));