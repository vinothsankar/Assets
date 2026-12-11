import { useState } from 'react';
import { ApiError } from '@/api/client';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { DataTable, DEFAULT_PAGE_SIZE } from '@/components/DataTable';
import { FilterBar, useFilterState, type FilterField } from '@/components/FilterBar';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { toast } from '@/lib/toast';
import { Field, control } from '@/pages/lifecycle/shared';
import {
  useDeleteUser,
  useResetPassword,
  useSetActive,
  useUserList,
  validatePassword,
  type UserPolicy,
  type UserRow,
} from './api';
import { UserFormDialog } from './UserFormDialog';

const errMsg = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : 'Request failed');
const EMPTY_POLICY: UserPolicy = { canCreate: false, assignableRoles: [], roles: [] };

function ResetPasswordDialog({ user, onClose }: { user: UserRow | null; onClose: () => void }) {
  const reset = useResetPassword();
  const [pw, setPw] = useState('');
  const [error, setError] = useState<string | null>(null);

  function close() {
    setPw('');
    setError(null);
    onClose();
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const err = validatePassword(pw);
    setError(err);
    if (err || !user) return;
    try {
      await reset.mutateAsync({ id: user.id, newPassword: pw });
      toast.success(`Password reset for ${user.email}. They must change it at next sign-in.`);
      close();
    } catch (ex) {
      setError(errMsg(ex));
    }
  }

  return (
    <Dialog open={!!user} onOpenChange={(o) => !o && !reset.isPending && close()}>
      <DialogContent>
        <DialogTitle className="text-lg font-semibold">Reset password</DialogTitle>
        <DialogDescription className="mt-1 text-sm text-muted-foreground">
          Set a temporary password for {user?.email}. Their current sessions end and they must change it at next sign-in.
        </DialogDescription>
        <form onSubmit={submit} className="mt-4 space-y-3" noValidate>
          <Field id="reset-pw" label="New password" error={error ?? undefined}>
            <input
              id="reset-pw"
              type="password"
              autoComplete="new-password"
              className={control}
              maxLength={128}
              value={pw}
              onChange={(e) => setPw(e.target.value)}
              aria-invalid={!!error}
            />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={close} disabled={reset.isPending}>Cancel</Button>
            <Button type="submit" disabled={reset.isPending}>Reset password</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const STATUS_OPTIONS = [
  { value: 'true', label: 'Active' },
  { value: 'false', label: 'Inactive' },
];

export function UsersPage() {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const filters = useFilterState({ q: '', roleKey: '', isActive: '' }, () => setPage(1));
  const list = useUserList(filters.values, page, pageSize);
  const policy = list.data?.policy ?? EMPTY_POLICY;
  const setActive = useSetActive();
  const remove = useDeleteUser();

  const [form, setForm] = useState<UserRow | 'new' | null>(null);
  const [toggle, setToggle] = useState<UserRow | null>(null);
  const [resetFor, setResetFor] = useState<UserRow | null>(null);
  const [deleting, setDeleting] = useState<UserRow | null>(null);

  const fields: FilterField[] = [
    { key: 'q', id: 'user-search', label: 'Search', type: 'search', placeholder: 'Name or email' },
    { key: 'roleKey', id: 'user-role-filter', label: 'Role', type: 'select', allLabel: 'All roles', options: policy.roles.map((r) => ({ value: r.key, label: r.name })) },
    { key: 'isActive', id: 'user-status-filter', label: 'Status', type: 'select', allLabel: 'All statuses', options: STATUS_OPTIONS },
  ];

  const columns = [
    {
      id: 'fullName',
      header: 'Name',
      cell: ({ row }: { row: { original: UserRow } }) => (
        <span>
          {row.original.fullName}
          {row.original.isSelf && <span className="ml-2 whitespace-nowrap rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">You</span>}
        </span>
      ),
    },
    { id: 'email', header: 'Email', cell: ({ row }: { row: { original: UserRow } }) => row.original.email },
    {
      id: 'role',
      header: 'Role',
      cell: ({ row }: { row: { original: UserRow } }) => (
        <span className="whitespace-nowrap rounded-full bg-blue-100 px-2 py-0.5 text-xs font-medium text-blue-800 dark:bg-blue-900/40 dark:text-blue-300">
          {row.original.roleName}
        </span>
      ),
    },
    {
      id: 'status',
      header: 'Status',
      cell: ({ row }: { row: { original: UserRow } }) =>
        row.original.isActive ? (
          <span className="whitespace-nowrap rounded-full bg-green-100 px-2 py-0.5 text-xs font-medium text-green-800 dark:bg-green-900/40 dark:text-green-300">Active</span>
        ) : (
          <span className="whitespace-nowrap rounded-full bg-gray-200 px-2 py-0.5 text-xs font-medium text-gray-800 dark:bg-gray-700 dark:text-gray-200">Inactive</span>
        ),
    },
    {
      id: 'lastLogin',
      header: 'Last sign-in',
      cell: ({ row }: { row: { original: UserRow } }) =>
        row.original.lastLoginAt ? new Date(row.original.lastLoginAt).toLocaleString() : 'Never',
    },
    {
      id: 'actions',
      header: '',
      cell: ({ row }: { row: { original: UserRow } }) => {
        const u = row.original;
        const c = u.capabilities;
        if (!Object.values(c).some(Boolean)) return <span className="text-sm text-muted-foreground">No actions</span>;
        return (
          <div className="flex flex-wrap gap-2">
            {c.edit && <Button variant="outline" size="sm" aria-label={`Edit ${u.email}`} onClick={() => setForm(u)}>Edit</Button>}
            {c.resetPassword && (
              <Button variant="outline" size="sm" aria-label={`Reset password for ${u.email}`} onClick={() => setResetFor(u)}>Reset password</Button>
            )}
            {c.changeStatus && (
              <Button variant="outline" size="sm" aria-label={`${u.isActive ? 'Deactivate' : 'Activate'} ${u.email}`} onClick={() => setToggle(u)}>
                {u.isActive ? 'Deactivate' : 'Activate'}
              </Button>
            )}
            {c.delete && (
              <Button variant="outline" size="sm" className="text-red-600" aria-label={`Delete ${u.email}`} onClick={() => setDeleting(u)}>Delete</Button>
            )}
          </div>
        );
      },
    },
  ];

  return (
    <div className="space-y-4">
      <div className="page-header">
        <h1 className="text-2xl font-semibold">User Management</h1>
        {policy.canCreate && <Button onClick={() => setForm('new')}>Create user</Button>}
      </div>

      <FilterBar fields={fields} values={filters.values} onChange={filters.set} onClear={filters.clear} />

      {list.error && (
        <p role="alert" className="text-sm text-red-600">
          {errMsg(list.error) || 'Could not load users.'}
        </p>
      )}
      <DataTable<UserRow>
        columns={columns}
        data={list.data?.data ?? []}
        total={list.data?.total ?? 0}
        page={page}
        pageSize={pageSize}
        isLoading={list.isLoading}
        emptyMessage={filters.active ? 'No users match your filters.' : 'No users yet.'}
        onPageChange={setPage}
        onPageSizeChange={(s) => {
          setPageSize(s);
          setPage(1);
        }}
      />

      <UserFormDialog
        open={form !== null}
        onOpenChange={(o) => !o && setForm(null)}
        user={form === 'new' ? null : form}
        assignableRoles={policy.assignableRoles}
      />
      <ResetPasswordDialog user={resetFor} onClose={() => setResetFor(null)} />

      <ConfirmDialog
        open={!!toggle}
        onOpenChange={(o) => !o && setToggle(null)}
        title={toggle?.isActive ? 'Deactivate user' : 'Activate user'}
        description={
          toggle &&
          (toggle.isActive
            ? `Deactivate ${toggle.email}? Their sessions end immediately and they cannot sign in until you activate the account again.`
            : `Activate ${toggle.email}? They will be able to sign in again.`)
        }
        confirmLabel={toggle?.isActive ? 'Deactivate' : 'Activate'}
        destructive={!!toggle?.isActive}
        onConfirm={async () => {
          if (!toggle) return;
          try {
            await setActive.mutateAsync({ id: toggle.id, active: !toggle.isActive });
            toast.success(toggle.isActive ? 'User deactivated' : 'User activated');
          } catch (e) {
            toast.error(errMsg(e));
          }
        }}
      />
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title="Delete user"
        description={
          deleting &&
          `Permanently delete ${deleting.email}? This cannot be undone. Accounts that have recorded activity cannot be deleted; deactivate those instead.`
        }
        confirmLabel="Delete user"
        destructive
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await remove.mutateAsync(deleting.id);
            toast.success('User deleted');
          } catch (e) {
            toast.error(errMsg(e));
          }
        }}
      />
    </div>
  );
}