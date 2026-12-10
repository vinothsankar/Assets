import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { AuthContext } from '@/auth/AuthProvider';
import { DashboardPage } from './DashboardPage';
import type { DashboardData } from './api';

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => vi.restoreAllMocks());

const months = ['2025-01', '2025-02'];

function data(totalAssets: number, empty = false): DashboardData {
  return {
    generatedAt: '2025-02-10T00:00:00Z',
    timezone: 'Asia/Kolkata',
    kpis: {
      totalAssets,
      assigned: 2,
      available: 3,
      underRepair: 4,
      damaged: 5,
      retired: 6,
      totalEmployees: 7,
      purchasedThisMonth: 8,
    },
    charts: {
      assetsByCategory: empty ? [] : [{ categoryId: 'c', category: 'Laptop', total: 5, byStatus: {} }],
      assignedVsAvailable: { assigned: empty ? 0 : 2, available: 0, reserved: 0, underRepair: 0, lost: 0, retired: 0 },
      assetsByDepartment: [],
      monthlyPurchases: months.map((month) => ({ month, count: 0, amounts: [] })),
      assignmentTrends: months.map((month) => ({ month, assigned: 0, returned: 0 })),
      conditionBreakdown: [{ condition: 'new', count: empty ? 0 : 1 }],
    },
    recent: {
      assets: empty
        ? []
        : [{ id: 'a1', assetTag: 'LAP-0001', name: 'ThinkPad', category: 'Laptop', status: 'available', createdAt: '2025-02-01T00:00:00Z' }],
      assignments: [],
      returns: [],
      employees: [],
    },
    notifications: {
      unreadCount: empty ? 0 : 3,
      items: empty ? [] : [{ id: 'n1', type: 'warranty', severity: null, title: 'Warranty expiring', message: 'LAP-0001', refType: null, refId: null, createdAt: '2025-02-01T00:00:00Z' }],
    },
  };
}

function renderPage(perms: string[]) {
  const qc = new QueryClient();
  const value = {
    status: 'authenticated' as const, user: null, permissions: new Set(perms),
    sessionExpired: false, login: async () => {}, logout: async () => {},
  };
  const utils = render(
    <AuthContext.Provider value={value}>
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <DashboardPage />
        </MemoryRouter>
      </QueryClientProvider>
    </AuthContext.Provider>,
  );
  return { ...utils, qc };
}

const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
const fail = () => new Response(JSON.stringify({ error: { code: 'INTERNAL', message: 'x' } }), { status: 500 });

describe('DashboardPage', () => {
  it('shows a skeleton, then 8 KPIs, 6 charts, 4 recent lists and notifications', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok(data(11))));
    renderPage(['dashboard.view']);
    expect(screen.getByTestId('dashboard-skeleton')).toBeInTheDocument();
    expect(await screen.findByTestId('kpi-totalAssets')).toHaveTextContent('11');
    expect(screen.getAllByTestId(/^kpi-/)).toHaveLength(8);
    for (const t of ['Assets by Category', 'Assigned vs Available', 'Assets by Department', 'Monthly Purchases', 'Assignment Trends', 'Asset Condition']) {
      expect(screen.getByRole('region', { name: t })).toBeInTheDocument();
    }
    for (const t of ['Recently Added Assets', 'Recent Assignments', 'Recent Returns', 'Recent Employees']) {
      expect(screen.getByRole('region', { name: t })).toBeInTheDocument();
    }
    expect(screen.getByText('LAP-0001', { selector: 'span' })).toBeInTheDocument();
    expect(screen.getByTestId('unread-count')).toHaveTextContent('3 unread');
    expect(screen.getByText('Warranty expiring')).toBeInTheDocument();
  });

  it('shows empty states when there is no data', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok(data(0, true))));
    renderPage(['dashboard.view']);
    await screen.findByTestId('kpi-totalAssets');
    expect(screen.getByTestId('kpi-totalAssets')).toHaveTextContent('0');
    expect(screen.getByText('No assets added yet.')).toBeInTheDocument();
    expect(screen.getByText('No unread notifications.')).toBeInTheDocument();
    expect(screen.getAllByText('No data to display yet.').length).toBe(6);
  });

  it('hides quick actions the role lacks and links to the planned paths', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok(data(1))));
    renderPage(['dashboard.view', 'assignments.create', 'reports.export']);
    await screen.findByTestId('kpi-totalAssets');
    expect(screen.queryByRole('link', { name: /Add New Asset/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /Add Employee/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /Return Asset/ })).toBeNull();
    expect(screen.getByRole('link', { name: /Assign Asset/ })).toHaveAttribute('href', '/assignments');
    expect(screen.getByRole('link', { name: /Export Reports/ })).toHaveAttribute('href', '/reports');
  });

  it('shows all five quick actions with full permissions', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok(data(1))));
    renderPage(['assets.create', 'employees.create', 'assignments.create', 'returns.create', 'reports.export']);
    const region = await screen.findByRole('region', { name: 'Quick actions' });
    expect(region.querySelectorAll('a')).toHaveLength(5);
    expect(screen.getByRole('link', { name: /Return Asset/ })).toHaveAttribute('href', '/returns');
  });

  it('shows an error with retry and never stale figures after a failed refresh', async () => {
    let n = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      n += 1;
      if (n === 1) return ok(data(111));
      if (n === 2) return fail();
      return ok(data(222));
    }));
    const user = userEvent.setup();
    const { qc } = renderPage(['dashboard.view']);
    expect(await screen.findByTestId('kpi-totalAssets')).toHaveTextContent('111');
    void qc.refetchQueries({ queryKey: ['dashboard'] });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('could not be loaded');
    expect(screen.queryByTestId('kpi-totalAssets')).toBeNull();
    expect(screen.queryByText('111')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByTestId('kpi-totalAssets')).toHaveTextContent('222'));
  });

  it('shows the error state on initial failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => fail()));
    renderPage(['dashboard.view']);
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.queryByTestId('kpi-totalAssets')).toBeNull();
  });
});
