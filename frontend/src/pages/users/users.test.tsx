import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthContext } from '@/auth/AuthProvider';
import { UsersPage } from './UsersPage';
import { validatePassword } from './api';

const row = {
  id: 'u1', email: 'bob@x.com', fullName: 'Bob', roleKey: 'viewer', roleName: 'Viewer',
  isActive: true, mustChangePassword: false, lastLoginAt: null,
};

function renderPage(perms: string[]) {
  const calls: { url: string; method: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? 'GET' });
      if ((init?.method ?? 'GET') === 'GET') {
        return new Response(JSON.stringify({ data: [row], page: 1, pageSize: 25, total: 1 }), { status: 200 });
      }
      return new Response(JSON.stringify(row), { status: 200 });
    }),
  );
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const value = {
    status: 'authenticated' as const, user: { id: 'me', email: 'me@x.com' }, permissions: new Set(perms),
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

describe('UsersPage', () => {
  it('validates password length', () => {
    expect(validatePassword('short')).toMatch(/at least 12/);
    expect(validatePassword('a'.repeat(12))).toBeNull();
  });

  it('disables role control and hides actions without users.manage', async () => {
    renderPage(['users.view']);
    expect(await screen.findByLabelText('Role for bob@x.com')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Deactivate' })).toBeNull();
  });

  it('sends deactivate only after confirmation', async () => {
    const calls = renderPage(['users.view', 'users.manage']);
    await userEvent.click(await screen.findByRole('button', { name: 'Deactivate' }));
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    const buttons = await screen.findAllByRole('button', { name: 'Deactivate' });
    await userEvent.click(buttons[buttons.length - 1]!);
    await vi.waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/users/u1/deactivate'))).toBe(true),
    );
  });
});
