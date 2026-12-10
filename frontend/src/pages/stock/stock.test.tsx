import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { AuthContext } from '@/auth/AuthProvider';
import { StockPage } from './StockPage';
import { moveSchema, reserveSchema } from './api';

const CAT = '11111111-1111-4111-8111-111111111111';
const OFFICE = '22222222-2222-4222-8222-222222222222';
const OFFICE2 = '22222222-2222-4222-8222-222222222223';
const STORE = '55555555-5555-4555-8555-555555555555';
const ASSET = '33333333-3333-4333-8333-333333333333';
const RES = '66666666-6666-4666-8666-666666666666';

const summaryRow = {
  categoryId: CAT, categoryName: 'Laptop', officeLocationId: OFFICE, officeLocationName: 'HQ',
  counts: { available: 4, assigned: 2, reserved: 1, under_repair: 0, lost: 0, retired: 3 },
  total: 10, availableStock: 4,
};
const asset = { id: ASSET, assetTag: 'LAP-0001', name: 'ThinkPad', officeLocation: 'HQ', status: 'available' };
const reservation = {
  id: RES, assetId: ASSET, assetTag: 'LAP-0002', assetName: 'Dell', intendedEmployeeId: null,
  intendedEmployeeName: null, intendedName: 'Visiting Vendor', notes: null,
  reservedAt: '2024-01-02T00:00:00Z', releasedAt: null,
};

interface Call { url: string; method: string; body?: string }

function mockApi(extra?: (url: string, method: string) => Response | undefined) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ url, method, body: init?.body as string | undefined });
      const custom = extra?.(url, method);
      if (custom) return custom;
      const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
      if (method === 'POST') return json({ ok: true }, 200);
      if (url.startsWith('/api/stock/summary')) return json({ data: [summaryRow] });
      if (url.startsWith('/api/stock/reservations')) return json({ data: [reservation], page: 1, pageSize: 100, total: 1 });
      if (url.startsWith('/api/categories')) return json({ data: [{ id: CAT, name: 'Laptop' }] });
      if (url.includes('/api/locations') && url.includes('type=storage')) return json({ data: [{ id: STORE, name: 'Cupboard A' }] });
      if (url.startsWith('/api/locations')) return json({ data: [{ id: OFFICE, name: 'HQ' }, { id: OFFICE2, name: 'Branch' }] });
      if (url.startsWith('/api/employees')) return json({ data: [], page: 1, pageSize: 100, total: 0 });
      if (url.startsWith('/api/assets')) return json({ data: [asset], page: 1, pageSize: 100, total: 1 });
      return json({});
    }),
  );
  return calls;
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
        <MemoryRouter>
          <StockPage />
        </MemoryRouter>
      </QueryClientProvider>
    </AuthContext.Provider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('stock schemas', () => {
  it('requires an employee or a 1-100 character name', () => {
    const ok = { assetId: ASSET, intendedEmployeeId: '', intendedName: 'Ann', notes: '' };
    expect(reserveSchema.safeParse(ok).success).toBe(true);
    expect(reserveSchema.safeParse({ ...ok, intendedName: '' }).success).toBe(false);
    expect(reserveSchema.safeParse({ ...ok, intendedName: '', intendedEmployeeId: ASSET }).success).toBe(true);
    expect(reserveSchema.safeParse({ ...ok, intendedName: 'x'.repeat(100) }).success).toBe(true);
    expect(reserveSchema.safeParse({ ...ok, intendedName: 'x'.repeat(101) }).success).toBe(false);
  });
  it('requires an asset and office location to move', () => {
    expect(moveSchema.safeParse({ assetId: ASSET, toLocationId: OFFICE, note: '' }).success).toBe(true);
    expect(moveSchema.safeParse({ assetId: ASSET, toLocationId: '', note: '' }).success).toBe(false);
  });
});

describe('StockPage', () => {
  it('shows status zones, summary rows and sends filters', async () => {
    const calls = mockApi();
    renderPage(['stock.view']);
    expect(await screen.findByText('Stock by category and office location')).toBeInTheDocument();
    expect(await screen.findByText('HQ', { selector: 'td' })).toBeInTheDocument();
    expect(screen.getByTestId('zone-available')).toHaveTextContent('4');
    expect(screen.getByTestId('zone-retired')).toHaveTextContent('3');
    expect(screen.queryByRole('button', { name: 'Reserve asset' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Release/ })).toBeNull();

    await userEvent.selectOptions(await screen.findByLabelText('Category'), CAT);
    await userEvent.selectOptions(screen.getByLabelText('Office location'), OFFICE);
    await userEvent.selectOptions(await screen.findByLabelText('Storage location'), STORE);
    await waitFor(() => {
      const last = calls.filter((c) => c.url.startsWith('/api/stock/summary?')).at(-1)!;
      expect(last.url).toContain(`categoryId=${CAT}`);
      expect(last.url).toContain(`officeLocationId=${OFFICE}`);
      expect(last.url).toContain(`storageLocationId=${STORE}`);
    });
  });

  it('reserves an available asset with a name and shows validation first', async () => {
    const calls = mockApi();
    renderPage(['stock.view', 'stock.manage']);
    await userEvent.click(await screen.findByRole('button', { name: 'Reserve asset' }));
    await screen.findByRole('option', { name: /LAP-0001/ });
    expect(calls.some((c) => c.url.includes('/api/assets?') && c.url.includes('status=available'))).toBe(true);

    await userEvent.click(screen.getByRole('button', { name: 'Reserve' }));
    expect(await screen.findByText('Asset is required')).toBeInTheDocument();
    expect(screen.getByText('Provide an intended employee or a name')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);

    await userEvent.selectOptions(screen.getByLabelText('Asset'), ASSET);
    await userEvent.type(screen.getByLabelText('Intended name'), 'Ann Lee');
    await userEvent.click(screen.getByRole('button', { name: 'Reserve' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.url).toBe('/api/stock/reserve');
    expect(JSON.parse(post.body!)).toMatchObject({ assetId: ASSET, intendedName: 'Ann Lee', intendedEmployeeId: null });
  });

  it('releases an open reservation', async () => {
    const calls = mockApi();
    renderPage(['stock.view', 'stock.manage']);
    expect(await screen.findByText('Visiting Vendor')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Release LAP-0002' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Release' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.url).toBe('/api/stock/release');
    expect(JSON.parse(post.body!).reservationId).toBe(RES);
    expect(calls.some((c) => c.url.startsWith('/api/stock/reservations?') && c.url.includes('open=true'))).toBe(true);
  });

  it('shows the server error when moving to the same location', async () => {
    mockApi((_u, m) =>
      m === 'POST'
        ? new Response(
            JSON.stringify({
              error: {
                code: 'SAME_LOCATION',
                message: 'The asset is already at this location',
                details: { fields: { toLocationId: 'Asset is already at this location' } },
              },
            }),
            { status: 422 },
          )
        : undefined,
    );
    renderPage(['stock.view', 'stock.manage']);
    await userEvent.click(await screen.findByRole('button', { name: 'Move asset' }));
    await screen.findByRole('option', { name: /LAP-0001/ });
    await userEvent.selectOptions(screen.getByLabelText('Asset'), ASSET);
    await screen.findByRole('option', { name: 'Branch' });
    await userEvent.selectOptions(screen.getByLabelText('New office location'), OFFICE);
    await userEvent.click(screen.getByRole('button', { name: 'Move' }));
    expect(await screen.findByText('Asset is already at this location')).toBeInTheDocument();
  });
});
