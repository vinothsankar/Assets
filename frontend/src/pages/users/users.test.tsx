import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthContext } from '@/auth/AuthProvider';
import { UsersPage } from './UsersPage';
import { createUserSchema, validatePassword, type UserCapabilities, type UserRow } from './api';

const none: UserCapabilities = { edit: false, changeRole: false, changeStatus: false, resetPassword: false, delete: false };
const all: UserCapabilities = { edit: true, changeRole: true, changeStatus: true, resetPassword: true, delete: true };
const row = (over: Partial<UserRow>): UserRow => ({
  id: 'u1', email: 'bob@x.com', fullName: 'Bob', roleKey: 'viewer', roleName: 'Viewer', isActive: true,
  mustChangePassword: false, lastLoginAt: null, isSelf: false, capabilities: all, ...over,
});

const ROLES = [
  { key: 'super_admin', name: 'Super Admin' },
  { key: 'it_admin', name: 'IT Admin' },
  { key: 'it_manager', name: 'IT Manager' },
  { key: 'viewer', name: 'Viewer' },
];

function setup(users: UserRow[], assignable = ROLES.slice(2), canCreate = true) {
  const calls: { url: string; method: string; body?: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (method === 'GET') {
        return new Response(
          JSON.stringify({
            data: users, page: 1, pageSize: 25, total: users.length,
            policy: { canCreate, assignableRoles: assignable, roles: ROLES },
          }),
          { status: 200 },
        );
      }
      if (method === 'DELETE') return new Response(null, { status: 204 });
      return new Response(JSON.stringify(users[0]), { status: 200 });
    }),
  );
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const value = {
    status: 'authenticated' as const, user: { id: 'me', email: 'me@x.com' }, permissions: new Set(['users.view']),
    sessionExpired: false, login: async () => {}, logout: async () => {},
  };
  render(
    <AuthContext.Provider value={value}>
      <QueryClientProvider client={qc}>
        <UsersPage />
      </QueryClientProvider>
    </AuthContext.Provider>,
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe('validation', () => {
  it('checks password length and the create form fields', () => {
    expect(validatePassword('short')).toMatch(/at least 12/);
    expect(validatePassword('a'.repeat(12))).toBeNull();
    const ok = { fullName: 'A', email: 'a@b.co', roleKey: 'viewer', password: 'a'.repeat(12) };
    expect(createUserSchema.safeParse(ok).success).toBe(true);
    expect(createUserSchema.safeParse({ ...ok, email: 'nope' }).success).toBe(false);
    expect(createUserSchema.safeParse({ ...ok, password: 'short' }).success).toBe(false);
    expect(createUserSchema.safeParse({ ...ok, fullName: '  ' }).success).toBe(false);
  });
});

describe('UsersPage shows only what the server allows', () => {
  it('lists role and status, and shows every action when all capabilities are granted', async () => {
    setup([row({})]);
    expect(await screen.findByText('bob@x.com')).toBeInTheDocument();
    expect(within(screen.getByRole('table')).getByText('Viewer')).toBeInTheDocument();
    expect(within(screen.getByRole('table')).getByText('Active')).toBeInTheDocument();
    for (const name of ['Edit bob@x.com', 'Reset password for bob@x.com', 'Deactivate bob@x.com', 'Delete bob@x.com']) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument();
    }
    expect(screen.getByRole('button', { name: 'Create user' })).toBeInTheDocument();
  });

  it('hides actions the server denied and the Create button without create rights', async () => {
    setup([row({ capabilities: { ...none, edit: true } }), row({ id: 'u2', email: 'root@x.com', roleKey: 'super_admin', roleName: 'Super Admin', capabilities: none })], [], false);
    await screen.findByText('root@x.com');
    expect(screen.getByRole('button', { name: 'Edit bob@x.com' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Delete|Deactivate|Reset password/ })).toBeNull();
    expect(screen.getByText('No actions')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create user' })).toBeNull();
  });

  it('marks the current user', async () => {
    setup([row({ isSelf: true, capabilities: none })]);
    expect(await screen.findByText('You')).toBeInTheDocument();
  });
});

describe('UsersPage actions', () => {
  it('create offers only the assignable roles and posts the new user', async () => {
    const calls = setup([row({})]);
    await userEvent.click(await screen.findByRole('button', { name: 'Create user' }));
    const dialog = await screen.findByRole('dialog', { name: 'Create user' });
    const opts = within(dialog).getAllByRole('option').map((o) => o.textContent);
    expect(opts).toEqual(['IT Manager', 'Viewer']);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create user' }));
    expect(await within(dialog).findAllByRole('alert')).not.toHaveLength(0);
    expect(calls.some((c) => c.method === 'POST')).toBe(false);

    await userEvent.type(within(dialog).getByLabelText('Full name'), 'New Person');
    await userEvent.type(within(dialog).getByLabelText('Email'), 'new@x.com');
    await userEvent.type(within(dialog).getByLabelText('Temporary password'), 'a-long-secret-1');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create user' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
      email: 'new@x.com', fullName: 'New Person', roleKey: 'it_manager', password: 'a-long-secret-1',
    }));
  });

  it('edit sends only what changed, and the role through its own call', async () => {
    const calls = setup([row({})]);
    await userEvent.click(await screen.findByRole('button', { name: 'Edit bob@x.com' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit user' });
    await userEvent.clear(within(dialog).getByLabelText('Full name'));
    await userEvent.type(within(dialog).getByLabelText('Full name'), 'Robert');
    await userEvent.selectOptions(within(dialog).getByLabelText('Role'), 'it_manager');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.url.replace('/api', '')}`)).toEqual([
      'PATCH /users/u1', 'PUT /users/u1/role',
    ]));
    expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ fullName: 'Robert' });
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ roleKey: 'it_manager' });
  });

  it('edit locks the role when the server does not allow changing it', async () => {
    setup([row({ capabilities: { ...none, edit: true } })]);
    await userEvent.click(await screen.findByRole('button', { name: 'Edit bob@x.com' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit user' });
    expect(within(dialog).getByLabelText('Role')).toBeDisabled();
  });

  it('deactivate and delete are sent only after confirmation', async () => {
    const calls = setup([row({})]);
    await userEvent.click(await screen.findByRole('button', { name: 'Deactivate bob@x.com' }));
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    const d1 = await screen.findByRole('dialog', { name: 'Deactivate user' });
    await userEvent.click(within(d1).getByRole('button', { name: 'Deactivate' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/users/u1/deactivate'))).toBe(true));

    await userEvent.click(await screen.findByRole('button', { name: 'Delete bob@x.com' }));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    const d2 = await screen.findByRole('dialog', { name: 'Delete user' });
    await userEvent.click(within(d2).getByRole('button', { name: 'Delete user' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/users/u1'))).toBe(true));
  });

  it('reset password validates length before sending', async () => {
    const calls = setup([row({})]);
    await userEvent.click(await screen.findByRole('button', { name: 'Reset password for bob@x.com' }));
    const dialog = await screen.findByRole('dialog', { name: 'Reset password' });
    await userEvent.type(within(dialog).getByLabelText('New password'), 'short');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reset password' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/at least 12/);
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    await userEvent.clear(within(dialog).getByLabelText('New password'));
    await userEvent.type(within(dialog).getByLabelText('New password'), 'a-long-secret-1');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reset password' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ newPassword: 'a-long-secret-1' }));
  });

  it('filters by role and status through the server', async () => {
    const calls = setup([row({})]);
    await screen.findByText('bob@x.com');
    await userEvent.selectOptions(screen.getByLabelText('Role'), 'it_manager');
    await waitFor(() => expect(calls.some((c) => c.url.includes('roleKey=it_manager'))).toBe(true));
    await userEvent.selectOptions(screen.getByLabelText('Status'), 'false');
    await waitFor(() => expect(calls.some((c) => c.url.includes('isActive=false'))).toBe(true));
  });
});