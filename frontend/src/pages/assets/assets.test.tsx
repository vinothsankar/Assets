import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AuthContext } from '@/auth/AuthProvider';
import { AssetsPage } from './AssetsPage';
import { AssetDetailPage } from './AssetDetailPage';
import { AssetCreatePage, AssetEditPage } from './AssetFormPage';
import { assetSchema } from './api';

const VEN = '44444444-4444-4444-8444-444444444444';
const CAT = '11111111-1111-4111-8111-111111111111';
const LOC = '22222222-2222-4222-8222-222222222222';
const EMP = '44444444-4444-4444-8444-444444444444';

const asset = {
  id: '33333333-3333-4333-8333-333333333333',
  assetTag: 'LAP-0001', categoryId: CAT, category: 'Laptop', categoryCode: 'LAP',
  name: 'ThinkPad X1', brand: 'Lenovo', model: 'X1', serialNumber: 'SN1', specifications: '16GB RAM',
  description: null, condition: 'good', status: 'assigned', statusReason: null, assignedEmployeeId: EMP,
  officeLocationId: LOC, officeLocation: 'HQ', storageLocationId: null, storageLocation: null,
  warrantyStart: '2024-01-01', warrantyExpiry: '2027-01-01', remarks: null,
  createdAt: '2024-01-01T00:00:00Z', updatedAt: '2024-01-01T00:00:00Z', version: 4,
};

const event = {
  id: 'h1', eventType: 'created', occurredAt: '2024-01-02T00:00:00Z', actor: 'Admin', employeeId: null,
  fromStatus: null, toStatus: 'available', summary: 'Asset LAP-0001 created',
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
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (url.startsWith('/api/categories')) return json({ data: [{ id: CAT, name: 'Laptop' }] });
      if (url.startsWith('/api/locations')) return json({ data: [{ id: LOC, name: 'HQ' }] });
      if (url.startsWith('/api/vendors')) return json({ data: [{ id: VEN, name: 'Acme' }], page: 1, pageSize: 200, total: 1 });
      if (/\/employees\/[^/?]+$/.test(url)) return json({ id: EMP, fullName: 'Asha Rao' });
      if (/\/assets\/[^/]+\/history/.test(url)) return json({ data: [event], page: 1, pageSize: 25, total: 1 });
      if (/\/assets\/[^/?]+$/.test(url)) return json(asset);
      return json({ data: [asset], page: 1, pageSize: 25, total: 1 });
    }),
  );
  return calls;
}

function renderAt(path: string, perms: string[], ui: React.ReactNode, route = path) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const value = {
    status: 'authenticated' as const, user: null, permissions: new Set(perms),
    sessionExpired: false, login: async () => {}, logout: async () => {},
  };
  return render(
    <AuthContext.Provider value={value}>
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path={route} element={ui} />
            <Route path="*" element={<p>elsewhere</p>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </AuthContext.Provider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('assetSchema', () => {
  const ok = {
    categoryId: CAT, name: 'Laptop', brand: '', model: '', serialNumber: '', specifications: '',
    description: '', condition: 'new' as const, officeLocationId: '', storageLocationId: '',
    warrantyStart: '', warrantyExpiry: '', remarks: '',
  };
  it('enforces name length 200, warranty order and condition', () => {
    expect(assetSchema.safeParse(ok).success).toBe(true);
    expect(assetSchema.safeParse({ ...ok, name: 'x'.repeat(200) }).success).toBe(true);
    expect(assetSchema.safeParse({ ...ok, name: 'x'.repeat(201) }).success).toBe(false);
    expect(assetSchema.safeParse({ ...ok, warrantyStart: '2025-01-02', warrantyExpiry: '2025-01-01' }).success).toBe(false);
    expect(assetSchema.safeParse({ ...ok, condition: 'broken' }).success).toBe(false);
  });
});

describe('AssetsPage', () => {
  it('sends server filters, sort and pagination and shows badges', async () => {
    const calls = mockApi();
    renderAt('/assets', ['assets.view'], <AssetsPage />);
    expect(await screen.findByText('ThinkPad X1')).toBeInTheDocument();
    expect(screen.getAllByText('Assigned').length).toBeGreaterThan(0);
    expect(screen.getByText('Good')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add asset' })).toBeNull();
    await userEvent.selectOptions(await screen.findByLabelText('Category'), CAT);
    await userEvent.selectOptions(screen.getByLabelText('Status'), 'available');
    await userEvent.selectOptions(screen.getByLabelText('Location'), LOC);
    await userEvent.click(screen.getByRole('button', { name: /^Name/ }));
    await waitFor(() => {
      const last = calls.filter((c) => c.url.startsWith('/api/assets?')).at(-1)!;
      expect(last.url).toContain(`categoryId=${CAT}`);
      expect(last.url).toContain('status=available');
      expect(last.url).toContain(`locationId=${LOC}`);
      expect(last.url).toContain('sort=name%3Aasc');
      expect(last.url).toContain('pageSize=25');
    });
  });

  it('shows Add asset with assets.create', async () => {
    mockApi();
    renderAt('/assets', ['assets.view', 'assets.create'], <AssetsPage />);
    expect(await screen.findByRole('button', { name: 'Add asset' })).toBeInTheDocument();
  });
});

describe('AssetCreatePage', () => {
  it('validates inline and shows server field errors for duplicate serial', async () => {
    const calls = mockApi((_u, m) =>
      m === 'POST'
        ? new Response(
            JSON.stringify({
              error: {
                code: 'DUPLICATE_SERIAL',
                message: 'dup',
                details: { fields: { serialNumber: 'An asset with this serial number already exists' } },
              },
            }),
            { status: 409 },
          )
        : undefined,
    );
    renderAt('/assets/new', ['assets.create'], <AssetCreatePage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Category is required')).toBeInTheDocument();
    expect(screen.getByText('Name is required')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);

    await userEvent.selectOptions(screen.getByLabelText('Category'), CAT);
    await userEvent.type(screen.getByLabelText('Name'), 'Dock');
    await userEvent.type(screen.getByLabelText('Serial number'), 'SN1');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('An asset with this serial number already exists')).toBeInTheDocument();
  });
});

describe('AssetEditPage', () => {
  it('locks the category and sends version without categoryId on PATCH', async () => {
    const calls = mockApi((_u, m) => (m === 'PATCH' ? new Response(JSON.stringify(asset), { status: 200 }) : undefined));
    renderAt(`/assets/${asset.id}/edit`, ['assets.update'], <AssetEditPage />, '/assets/:id/edit');
    const cat = await screen.findByLabelText('Category');
    expect(cat).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    const body = JSON.parse(calls.find((c) => c.method === 'PATCH')!.body!);
    expect(body.version).toBe(4);
    expect(body).not.toHaveProperty('categoryId');
    expect(body.name).toBe('ThinkPad X1');
  });
});

describe('AssetDetailPage', () => {
  const route = '/assets/:id';
  const path = `/assets/${asset.id}`;

  it('shows specs, warranty, location, holder and history; Edit is permission gated', async () => {
    mockApi();
    renderAt(path, ['assets.view', 'employees.view'], <AssetDetailPage />, route);
    expect(await screen.findByRole('heading', { name: 'LAP-0001' })).toBeInTheDocument();
    expect(screen.getByText('16GB RAM')).toBeInTheDocument();
    expect(screen.getByText('01 Jan 2027')).toBeInTheDocument();
    expect(screen.getByText('HQ')).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Asha Rao' })).toHaveAttribute('href', `/employees/${EMP}`);
    expect(await screen.findByText('Asset LAP-0001 created')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: /delete/i })).toBeNull();
  });

  it('shows Edit with assets.update and a not-found message on 404', async () => {
    mockApi();
    renderAt(path, ['assets.view', 'assets.update'], <AssetDetailPage />, route);
    expect(await screen.findByRole('button', { name: 'Edit' })).toBeInTheDocument();
  });

  it('shows not found for unknown asset', async () => {
    mockApi(() =>
      new Response(JSON.stringify({ error: { code: 'ASSET_NOT_FOUND', message: 'Asset not found' } }), { status: 404 }),
    );
    renderAt(path, ['assets.view'], <AssetDetailPage />, route);
    expect(await screen.findByText('Asset not found.')).toBeInTheDocument();
  });
});
