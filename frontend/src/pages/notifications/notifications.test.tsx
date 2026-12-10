// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthContext } from '@/auth/AuthProvider';
import { NotificationBell } from './NotificationBell';

const item = (id: string, isRead: boolean) => ({
  id, type: 'low_stock', severity: 'warning', title: `Title ${id}`, message: 'm', refType: null, refId: null,
  createdAt: '2025-02-01T00:00:00Z', isRead, isDismissed: false,
});
const json = (body: unknown) => ({ ok: true, status: 200, text: async () => JSON.stringify(body) }) as Response;

function renderBell(perms: string[]) {
  const value = { status: 'authenticated' as const, user: null, permissions: new Set(perms) } as never;
  return render(
    <AuthContext.Provider value={value}>
      <QueryClientProvider client={new QueryClient()}>
        <NotificationBell />
      </QueryClientProvider>
    </AuthContext.Provider>,
  );
}

describe('NotificationBell', () => {
  it('shows the unread count and marks a notification read and dismisses another', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') { calls.push(url); return json(item('a', true)); }
      return json({ data: [item('a', false), item('b', true)], page: 1, pageSize: 10, total: 2, unreadCount: 1 });
    }));
    renderBell(['notifications.view']);
    expect(await screen.findByTestId('bell-unread-count')).toHaveTextContent('1');
    await userEvent.click(screen.getByRole('button', { name: /Notifications, 1 unread/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Mark read' }));
    await userEvent.click(screen.getAllByRole('button', { name: 'Dismiss' })[1]!);
    await waitFor(() => expect(calls).toEqual(['/api/notifications/a/read', '/api/notifications/b/dismiss']));
  });

  it('renders nothing without notifications.view', () => {
    renderBell([]);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
