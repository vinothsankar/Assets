import { useState } from 'react';
import { usePermission, useAuth } from '@/auth/AuthProvider';
import { ApiError } from '@/api/client';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { DataTable, DEFAULT_PAGE_SIZE } from '@/components/DataTable';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { toast } from '@/lib/toast';
import {
  ROLE_OPTIONS,
  useChangeRole,
  useResetPassword,
  useSetActive,
  useUserList,
  validatePassword,
  type UserRow,
} from './api';

const control = 'h-9 rounded-md border bg-background px-3 text-sm';
const errMsg = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : 'Request failed');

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
      toast.success(`Password reset for ${user.email}`);
      close();
    } catch (ex) {
      setError(errMsg(ex));
      toast.error(errMsg(ex));
    }
  }

  return (
    <Dialog open={!!user} onOpenChange={(o) => !o && close()}>
      <DialogContent>
        <DialogTitle className="text-lg font-semibold">Reset password</DialogTitle>
        <DialogDescription className="mt-1 text-sm text-muted-foreground">
          Set a temporary password for {user?.email}. They must change it at next sign-in.
        </DialogDescription>
        <form onSubmit={submit} className="mt-4 space-y-3" noValidate>
          <div>
            <label htmlFor="reset-pw" className="block text-sm font-medium">New password</label>
            <input
              id="reset-pw"
              type="password"
              autoComplete="new-password"
              className={`${control} w-full`}
              value={pw}
              onChange={(e) => setPw(e.target.value)}
              aria-invalid={!!error}
              aria-describedby={error ? 'reset-pw-err' : undefined}
            />
            {error && <p id="reset-pw-err" role="alert" className="mt-1 text-sm text-red-600">{error}</p>}
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={close}>Cancel</Button>
            <Button type="submit" disabled={reset.isPending}>Reset password</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function UsersPage() {
  const canManage = usePermission('users.manage');
  const { user: me } = useAuth();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const list = useUserList(page, pageSize, q);
  const changeRole = useChangeRole();
  const setActive = useSetActive();
  const [toggle, setToggle] = useState<UserRow | null>(null);
  const [resetFor, setResetFor] = useState<UserRow | null>(null);
  const [pendingRole, setPendingRole] = useState<{ user: UserRow; roleKey: string } | null>(null);

  const columns = [
    { id: 'fullName', header: 'Name', cell: ({ row }: { row: { original: UserRow } }) => row.original.fullName },
    { id: 'email', header: 'Email', cell: ({ row }: { row: { original: UserRow } }) => row.original.email },
    {
      id: 'role',
      header: 'Role',
      cell: ({ row }: { row: { original: UserRow } }) => (
        <select
          aria-label={`Role for ${row.original.email}`}
          className={control}
          value={row.original.roleKey}
          disabled={!canManage || changeRole.isPending}
          onChange={(e) => setPendingRole({ user: row.original, roleKey: e.target.value })}
        >
          {ROLE_OPTIONS.map((r) => (
            <option key={r.key} value={r.key}>{r.name}</option>
          ))}
        </select>
      ),
    },
    {
      id: 'status',
      header: 'Status',
      cell: ({ row }: { row: { original: UserRow } }) => (row.original.isActive ? 'Active' : 'Inactive'),
    },
    {
      id: 'actions',
      header: '',
      cell: ({ row }: { row: { original: UserRow } }) =>
        canManage ? (
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setToggle(row.original)}
              disabled={row.original.id === me?.id && row.original.isActive}
            >
              {row.original.isActive ? 'Deactivate' : 'Activate'}
            </Button>
            <Button variant="outline" size="sm" onClick={() => setResetFor(row.original)}>
              Reset password
            </Button>
          </div>
        ) : null,
    },
  ];

  const roleName = (k: string) => ROLE_OPTIONS.find((r) => r.key === k)?.name ?? k;

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">User Management</h1>
      <form
        className="flex items-end gap-3"
        aria-label="User search"
        onSubmit={(e) => {
          e.preventDefault();
          setQ(search.trim());
          setPage(1);
        }}
      >
        <div>
          <label htmlFor="user-search" className="block text-sm font-medium">Search</label>
          <input id="user-search" className={`${control} w-64`} value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <Button type="submit">Search</Button>
      </form>
      {list.error && (
        <p role="alert" className="text-sm text-red-600">
          {(list.error as Error).message || 'Could not load users.'}
        </p>
      )}
      <DataTable<UserRow>
        columns={columns}
        data={list.data?.data ?? []}
        total={list.data?.total ?? 0}
        page={page}
        pageSize={pageSize}
        isLoading={list.isLoading}
        emptyMessage={q ? 'No users match your search.' : 'No users yet.'}
        onPageChange={setPage}
        onPageSizeChange={(s) => {
          setPageSize(s);
          setPage(1);
        }}
      />

      <ConfirmDialog
        open={!!pendingRole}
        onOpenChange={(o) => !o && setPendingRole(null)}
        title="Change role"
        description={pendingRole && `Change ${pendingRole.user.email} to ${roleName(pendingRole.roleKey)}?`}
        confirmLabel="Change role"
        onConfirm={async () => {
          if (!pendingRole) return;
          try {
            await changeRole.mutateAsync({ id: pendingRole.user.id, roleKey: pendingRole.roleKey });
            toast.success('Role updated');
          } catch (e) {
            toast.error(errMsg(e));
          }
        }}
      />
      <ConfirmDialog
        open={!!toggle}
        onOpenChange={(o) => !o && setToggle(null)}
        title={toggle?.isActive ? 'Deactivate user' : 'Activate user'}
        description={
          toggle &&
          (toggle.isActive
            ? `Deactivate ${toggle.email}? Their sessions will end and they will not be able to sign in.`
            : `Activate ${toggle.email}?`)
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
      <ResetPasswordDialog user={resetFor} onClose={() => setResetFor(null)} />
    </div>
  );
}
