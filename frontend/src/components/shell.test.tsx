import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { AppRoutes } from '@/App';
import { AuthContext } from '@/auth/AuthProvider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NAV_PERMISSIONS } from '@/auth/navPermissions';
import { formatMoney, formatDate } from '@/lib/format';
import { DataTable } from '@/components/DataTable';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { TOAST_DURATION_MS } from '@/lib/toast';

const LABELS = [
  'Dashboard', 'Employees', 'Assets', 'Asset Assignments', 'Asset Returns', 'Office Stock',
  'Vendors', 'Purchases', 'Reports', 'Audit Logs', 'User Management', 'Settings',
];

function mockMobile(matches: boolean) {
  window.matchMedia = ((q: string) => ({
    matches: q.includes('767') ? matches : false,
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
}

function TestAuth({ children }: { children: React.ReactNode }) {
  const value = { status: 'authenticated' as const, user: null, permissions: new Set<string>(Object.values(NAV_PERMISSIONS)), sessionExpired: false, login: async () => {}, logout: async () => {} };
  return (
    <QueryClientProvider client={new QueryClient()}>
      <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
    </QueryClientProvider>
  );
}

describe('Sidebar', () => {
  it('shows exactly the 12 items in order on desktop', () => {
    mockMobile(false);
    render(<TestAuth><MemoryRouter initialEntries={['/dashboard']}><AppRoutes /></MemoryRouter></TestAuth>);
    const nav = screen.getByRole('navigation', { name: 'Main navigation' });
    expect(within(nav).getAllByRole('link').map((a) => a.textContent)).toEqual(LABELS);
  });

  it('is a closed drawer on mobile until the menu button is pressed', async () => {
    mockMobile(true);
    render(<TestAuth><MemoryRouter initialEntries={['/dashboard']}><AppRoutes /></MemoryRouter></TestAuth>);
    expect(screen.queryByRole('navigation', { name: 'Main navigation' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    expect(screen.getByRole('navigation', { name: 'Main navigation' })).toBeInTheDocument();
  });
});

describe('formatters', () => {
  it('uses Indian grouping and keeps decimals exact', () => {
    expect(formatMoney('1234567.5')).toBe('₹12,34,567.50');
    expect(formatMoney('999')).toBe('₹999.00');
    expect(formatMoney(null)).toBe('—');
    expect(formatDate('2025-03-07')).toBe('07 Mar 2025');
  });
  it('toast stays at least 5 seconds', () => expect(TOAST_DURATION_MS).toBeGreaterThanOrEqual(5000));
});

describe('DataTable', () => {
  const columns = [{ accessorKey: 'name', header: 'Name' }];
  const base = { columns, total: 0, page: 1, pageSize: 25, onPageChange: () => {}, onPageSizeChange: () => {} };

  it('offers page sizes 10/25/50/100, default selected 25, and shows empty state', () => {
    render(<DataTable {...base} data={[]} />);
    const opts = within(screen.getByLabelText('Rows per page')).getAllByRole('option');
    expect(opts.map((o) => o.textContent)).toEqual(['10', '25', '50', '100']);
    expect(screen.getByLabelText('Rows per page')).toHaveValue('25');
    expect(screen.getByText('No records found.')).toBeInTheDocument();
  });

  it('shows skeleton while loading', () => {
    render(<DataTable {...base} data={[]} isLoading />);
    expect(screen.getByTestId('table-skeleton')).toBeInTheDocument();
  });
});

describe('ConfirmDialog', () => {
  it('calls onConfirm only after confirmation', async () => {
    const onConfirm = vi.fn();
    render(<ConfirmDialog open onOpenChange={() => {}} title="Delete?" onConfirm={onConfirm} />);
    expect(onConfirm).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});
