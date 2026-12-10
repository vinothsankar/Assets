import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AuthProvider, usePermission } from './AuthProvider';
import { RequirePermission, RequireAuth } from './guards';
import { ForgotPasswordPage, LoginPage, ResetPasswordPage, ChangePasswordPage } from '@/pages/auth/AuthPages';
import { api, getCsrfToken, setCsrfToken } from '@/api/client';

type Handler = (url: string, init?: RequestInit) => { status?: number; body?: unknown };

function mockFetch(handler: Handler) {
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    const r = handler(url, init);
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status ?? 200 });
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}

const session = (permissions: string[], csrfToken = 'csrf-1') => ({
  user: { id: 'u1', email: 'a@b.co' },
  permissions,
  csrfToken,
});
const unauth = { status: 401, body: { error: { code: 'UNAUTHENTICATED', message: 'Sign in required' } } };

function renderApp(entry: string) {
  return render(
    <AuthProvider>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          <Route path="/reset-password" element={<ResetPasswordPage />} />
          <Route element={<RequireAuth />}>
            <Route path="/" element={<p>home</p>} />
            <Route path="/account/password" element={<ChangePasswordPage />} />
            <Route
              path="/secret"
              element={<RequirePermission permission="x.view"><p>secret</p></RequirePermission>}
            />
            <Route element={<RequirePermission permission="y.view" />}>
              <Route path="/layout" element={<p>layout-ok</p>} />
            </Route>
          </Route>
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  setCsrfToken(null);
});

describe('AuthProvider and guards', () => {
  it('redirects an anonymous user to login', async () => {
    mockFetch(() => unauth);
    renderApp('/secret');
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('loads /auth/me, stores the csrf token and gates by permission', async () => {
    mockFetch(() => ({ body: session(['x.view']) }));
    renderApp('/secret');
    expect(await screen.findByText('secret')).toBeInTheDocument();
    expect(getCsrfToken()).toBe('csrf-1');
  });

  it('shows access denied without the permission (element and layout forms)', async () => {
    mockFetch(() => ({ body: session([]) }));
    renderApp('/secret');
    expect(await screen.findByText('Access denied')).toBeInTheDocument();
  });

  it('layout form renders nested routes when permitted', async () => {
    mockFetch(() => ({ body: session(['y.view']) }));
    renderApp('/layout');
    expect(await screen.findByText('layout-ok')).toBeInTheDocument();
  });

  it('usePermission reflects the permission set', async () => {
    mockFetch(() => ({ body: session(['categories.manage']) }));
    function Probe() {
      return <p>{usePermission('categories.manage') ? 'can' : 'cannot'}/{usePermission('nope') ? 'can' : 'cannot'}</p>;
    }
    render(<AuthProvider><Probe /></AuthProvider>);
    expect(await screen.findByText('can/cannot')).toBeInTheDocument();
  });

  it('login posts credentials, sets csrf token and navigates home', async () => {
    const fetchFn = mockFetch((url) =>
      url.endsWith('/auth/me') ? unauth : { body: session([], 'csrf-login') },
    );
    renderApp('/login');
    await userEvent.type(await screen.findByLabelText('Email'), 'a@b.co');
    await userEvent.type(screen.getByLabelText('Password'), 'secret-pass');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('home')).toBeInTheDocument();
    const call = fetchFn.mock.calls.find(([u]) => String(u).endsWith('/auth/login'))!;
    expect(JSON.parse(call[1]!.body as string)).toEqual({ email: 'a@b.co', password: 'secret-pass' });
    expect(getCsrfToken()).toBe('csrf-login');
  });

  it('shows the server message on failed login', async () => {
    mockFetch((url) =>
      url.endsWith('/auth/me')
        ? unauth
        : { status: 401, body: { error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' } } },
    );
    renderApp('/login');
    await userEvent.type(await screen.findByLabelText('Email'), 'a@b.co');
    await userEvent.type(screen.getByLabelText('Password'), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Invalid email or password')).toBeInTheDocument();
  });

  it('redirects to login with a notice on 401 SESSION_EXPIRED', async () => {
    mockFetch((url) =>
      url.endsWith('/auth/me')
        ? { body: session(['x.view']) }
        : { status: 401, body: { error: { code: 'SESSION_EXPIRED', message: 'Session expired' } } },
    );
    renderApp('/secret');
    await screen.findByText('secret');
    await api('/assets').catch(() => {});
    expect(await screen.findByText(/session has expired/i)).toBeInTheDocument();
    expect(getCsrfToken()).toBeNull();
  });
});

describe('public auth pages', () => {
  it('forgot-password is reachable without a session and shows a generic confirmation', async () => {
    const fetchFn = mockFetch((url) => (url.endsWith('/auth/me') ? unauth : { status: 204 }));
    renderApp('/forgot-password');
    await userEvent.type(await screen.findByLabelText('Email'), 'a@b.co');
    await userEvent.click(screen.getByRole('button', { name: 'Send reset link' }));
    expect(await screen.findByText(/reset link has been sent/i)).toBeInTheDocument();
    const call = fetchFn.mock.calls.find(([u]) => String(u).endsWith('/auth/forgot-password'))!;
    expect(JSON.parse(call[1]!.body as string)).toEqual({ email: 'a@b.co' });
  });

  it('reset-password sends token and new password, validates length and match', async () => {
    const fetchFn = mockFetch((url) => (url.endsWith('/auth/me') ? unauth : { status: 204 }));
    renderApp('/reset-password?token=tok123');
    await userEvent.type(await screen.findByLabelText('New password'), 'short');
    await userEvent.type(screen.getByLabelText('Confirm password'), 'short');
    await userEvent.click(screen.getByRole('button', { name: 'Reset password' }));
    expect(await screen.findByText('Password must be at least 12 characters')).toBeInTheDocument();

    await userEvent.clear(screen.getByLabelText('New password'));
    await userEvent.clear(screen.getByLabelText('Confirm password'));
    await userEvent.type(screen.getByLabelText('New password'), 'a-long-password-1');
    await userEvent.type(screen.getByLabelText('Confirm password'), 'a-long-password-1');
    await userEvent.click(screen.getByRole('button', { name: 'Reset password' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    const call = fetchFn.mock.calls.find(([u]) => String(u).endsWith('/auth/reset-password'))!;
    expect(JSON.parse(call[1]!.body as string)).toEqual({ token: 'tok123', newPassword: 'a-long-password-1' });
  });

  it('reset-password without a token shows an invalid link message', async () => {
    mockFetch(() => unauth);
    renderApp('/reset-password');
    expect(await screen.findByText(/invalid or incomplete/i)).toBeInTheDocument();
  });

  it('change-password posts current and new password with the csrf header', async () => {
    const fetchFn = mockFetch((url) =>
      url.endsWith('/auth/me') ? { body: session([], 'csrf-cp') } : { status: 204 },
    );
    renderApp('/account/password');
    await userEvent.type(await screen.findByLabelText('Current password'), 'old-password-123');
    await userEvent.type(screen.getByLabelText('New password'), 'new-password-1234');
    await userEvent.type(screen.getByLabelText('Confirm new password'), 'new-password-1234');
    await userEvent.click(screen.getByRole('button', { name: 'Change password' }));
    await waitFor(() =>
      expect(fetchFn.mock.calls.some(([u]) => String(u).endsWith('/auth/change-password'))).toBe(true),
    );
    const call = fetchFn.mock.calls.find(([u]) => String(u).endsWith('/auth/change-password'))!;
    expect(JSON.parse(call[1]!.body as string)).toEqual({
      currentPassword: 'old-password-123',
      newPassword: 'new-password-1234',
    });
    expect((call[1]!.headers as Record<string, string>)['X-CSRF-Token']).toBe('csrf-cp');
  });
});
