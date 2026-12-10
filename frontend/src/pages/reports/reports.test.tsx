import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthContext } from '@/auth/AuthProvider';
import { ReportsPage } from './ReportsPage';
import { REPORT_FILTERS, validateFilters } from './api';

const columns = [{ header: 'Asset Tag', key: 'asset_tag', type: 'text' }];
const list = {
  data: [
    { key: 'complete-asset-inventory', title: 'Complete Asset Inventory', permission: 'reports.view', canExport: true, columns },
  ],
};

function mockApi(total: number) {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      urls.push(url);
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (url.startsWith('/api/reports/complete-asset-inventory/preview')) {
        return json({
          data: total ? [{ asset_tag: 'LAP-0001' }] : [],
          page: 1, pageSize: 25, total, columns,
        });
      }
      if (url.startsWith('/api/reports')) return json(list);
      return json({ data: [], page: 1, pageSize: 200, total: 0 });
    }),
  );
  return urls;
}

function renderPage(perms: string[]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const value = {
    status: 'authenticated' as const, user: null, permissions: new Set(perms),
    sessionExpired: false, login: async () => {}, logout: async () => {},
  };
  return render(
    <AuthContext.Provider value={value}>
      <QueryClientProvider client={qc}>
        <ReportsPage />
      </QueryClientProvider>
    </AuthContext.Provider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('ReportsPage', () => {
  it('lists reports, shows the filter form and a preview row, and offers export', async () => {
    const urls = mockApi(1);
    renderPage(['reports.view', 'reports.export']);
    await userEvent.click(await screen.findByRole('button', { name: 'Complete Asset Inventory' }));
    expect(await screen.findByText('LAP-0001')).toBeInTheDocument();
    expect(screen.getByLabelText('Status')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export to Excel' })).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('Status'), 'retired');
    await userEvent.click(screen.getByRole('button', { name: 'Apply filters' }));
    await waitFor(() => expect(urls.some((u) => u.includes('preview') && u.includes('status=retired'))).toBe(true));
  });

  it('shows the empty state and hides export without the export permission', async () => {
    mockApi(0);
    renderPage(['reports.view']);
    await userEvent.click(await screen.findByRole('button', { name: 'Complete Asset Inventory' }));
    expect(await screen.findByText('This report has no rows.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Export to Excel' })).toBeNull();
  });
});

describe('report filters', () => {
  it('defines filters for all 16 reports and rejects an inverted date range', () => {
    expect(Object.keys(REPORT_FILTERS)).toHaveLength(16);
    expect(validateFilters({ from: '2024-02-01', to: '2024-01-01' })).not.toBeNull();
    expect(validateFilters({ from: '2024-01-01', to: '2024-02-01' })).toBeNull();
  });
});
