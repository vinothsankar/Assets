import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AuthContext } from '@/auth/AuthProvider';
import { FileDropzone, validateFileHint } from '@/components/FileDropzone';
import { VendorsPage } from '@/pages/vendors/VendorsPage';
import { VendorCreatePage, VendorEditPage } from '@/pages/vendors/VendorFormPage';
import { VendorDetailPage } from '@/pages/vendors/VendorDetailPage';
import { vendorSchema } from '@/pages/vendors/api';
import { PurchasesPage } from './PurchasesPage';
import { PurchaseCreatePage } from './PurchaseFormPage';
import { PurchaseDetailPage } from './PurchaseDetailPage';
import { purchaseSchema, toPurchaseFormData } from './api';

const VID = '11111111-1111-4111-8111-111111111111';
const CID = '22222222-2222-4222-8222-222222222222';
const PID = '33333333-3333-4333-8333-333333333333';

const vendor = {
  id: VID, name: 'Acme Supplies', contactPerson: 'Ravi', email: null, phone: null, address: null,
  gstNumber: '27ABCDE1234F1Z5', website: null, remarks: null, isActive: true, version: 4,
};
const purchase = {
  id: PID, vendorId: VID, vendor: 'Acme Supplies', invoiceNumber: 'INV-1', poNumber: null,
  purchaseDate: '2025-03-01', currency: 'INR', taxAmount: '0.00', subtotal: '120000.00',
  totalAmount: '120000.00', quantity: 2, remarks: null, version: 1,
};
const detail = {
  ...purchase,
  items: [{ lineNo: 1, unitPrice: '60000.00', assetId: 'a1', assetTag: 'LAP-0001', name: 'ThinkPad', serialNumber: 'SN1', status: 'available' }],
  documents: [{ id: 'doc-1', docType: 'invoice', title: 'Invoice', fileName: 'inv.pdf', mimeType: 'application/pdf', sizeBytes: 2048, uploadedAt: '2025-03-01T00:00:00Z' }],
};

interface Call { url: string; method: string; body?: unknown }

function mockApi(extra?: (url: string, method: string, init?: RequestInit) => Response | undefined) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ url, method, body: init?.body });
      const custom = extra?.(url, method, init);
      if (custom) return custom;
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      const page = (data: unknown[]) => json({ data, page: 1, pageSize: 25, total: data.length });
      if (url.startsWith('/api/categories')) return json({ data: [{ id: CID, name: 'Laptops' }] });
      if (url.startsWith('/api/vendors/spend'))
        return json({ data: [{ vendorId: VID, vendorName: 'Acme Supplies', currency: 'INR', purchaseCount: 3, totalSpend: '250000.00' }], page: 1, pageSize: 200, total: 1 });
      if (/\/api\/vendors\/[^/]+\/assets/.test(url))
        return page([{ id: 'a1', assetTag: 'LAP-0001', name: 'ThinkPad', serialNumber: null, status: 'available', purchaseId: PID, purchaseDate: '2025-03-01', invoiceNumber: 'INV-1', currency: 'INR', unitPrice: '60000.00' }]);
      if (/\/api\/vendors\/[^/?]+$/.test(url)) return json(vendor);
      if (url.startsWith('/api/vendors')) return page([vendor]);
      if (/\/api\/purchases\/[^/?]+$/.test(url)) return json(detail);
      if (url.startsWith('/api/purchases')) return page([purchase]);
      return json({});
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

describe('FileDropzone', () => {
  const file = (name: string, size = 10) => new File([new Uint8Array(size)], name);

  it('validates extension and size hints', () => {
    expect(validateFileHint(file('a.pdf'))).toBeNull();
    expect(validateFileHint(file('a.EXE'))).toMatch(/Unsupported/);
    expect(validateFileHint(file('a.png', 2000), { maxBytes: 1000 })).toMatch(/too large/);
    expect(validateFileHint(file('a.png', 0))).toMatch(/empty/);
  });

  it('rejects a bad file with a message and accepts a good one', () => {
    const onChange = vi.fn();
    render(<FileDropzone id="f" label="Invoice" value={null} onChange={onChange} />);
    const input = screen.getByLabelText('Invoice');
    fireEvent.change(input, { target: { files: [file('x.exe')] } });
    expect(screen.getByRole('alert')).toHaveTextContent('Unsupported file type');
    expect(onChange).toHaveBeenLastCalledWith(null);
    fireEvent.change(input, { target: { files: [file('ok.pdf')] } });
    expect(onChange.mock.calls.at(-1)![0]).toBeInstanceOf(File);
  });
});

describe('schemas', () => {
  it('requires GST to be 15 characters when given', () => {
    const base = { name: 'A', contactPerson: '', email: '', phone: '', address: '', website: '', remarks: '', isActive: true };
    expect(vendorSchema.safeParse({ ...base, gstNumber: '' }).success).toBe(true);
    expect(vendorSchema.safeParse({ ...base, gstNumber: '27ABCDE1234F1Z5' }).success).toBe(true);
    expect(vendorSchema.safeParse({ ...base, gstNumber: '27ABCDE1234' }).success).toBe(false);
  });

  const ok = {
    vendorId: VID, categoryId: CID, name: 'Laptop', quantity: '2', unitCost: '100.50', taxAmount: '',
    purchaseDate: '2024-01-01', invoiceNumber: '', poNumber: '', remarks: '', brand: '', model: '', specifications: '', serialNumbers: ['a', 'A'],
  };
  it('enforces quantity 1-500, money format and duplicate serials', () => {
    expect(purchaseSchema.safeParse({ ...ok, serialNumbers: ['a', 'b'] }).success).toBe(true);
    expect(purchaseSchema.safeParse({ ...ok, serialNumbers: ['a', 'b'], quantity: '0' }).success).toBe(false);
    expect(purchaseSchema.safeParse({ ...ok, serialNumbers: ['a', 'b'], quantity: '501' }).success).toBe(false);
    expect(purchaseSchema.safeParse({ ...ok, serialNumbers: ['a', 'b'], unitCost: '1.234' }).success).toBe(false);
    expect(purchaseSchema.safeParse(ok).success).toBe(false); // 'a' and 'A' duplicate
  });

  it('sends serialNumbers as a JSON string with one entry per unit', () => {
    const fd = toPurchaseFormData({ ...ok, serialNumbers: ['a'] }, null);
    expect(fd.get('serialNumbers')).toBe('["a",""]');
    expect(fd.get('quantity')).toBe('2');
    expect(toPurchaseFormData({ ...ok, serialNumbers: [] }, null).has('serialNumbers')).toBe(false);
  });
});

describe('VendorsPage', () => {
  it('sends search and pagination to the server and gates Add vendor', async () => {
    const calls = mockApi();
    renderAt('/vendors', ['vendors.view'], <VendorsPage />);
    expect(await screen.findByText('Acme Supplies')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add vendor' })).toBeNull();
    await userEvent.type(screen.getByLabelText('Search'), 'acme');
    await waitFor(() => {
      const last = calls.filter((c) => c.url.startsWith('/api/vendors?')).at(-1)!;
      expect(last.url).toContain('q=acme');
      expect(last.url).toContain('page=1');
      expect(last.url).toContain('pageSize=25');
    });
  });
});

describe('Vendor form', () => {
  it('shows GST length error and does not submit', async () => {
    const calls = mockApi();
    renderAt('/vendors/new', ['vendors.manage'], <VendorCreatePage />);
    await userEvent.type(screen.getByLabelText('Name'), 'Acme');
    await userEvent.type(screen.getByLabelText('GST number'), '123');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('GST number must be exactly 15 characters')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('places server field errors next to the field', async () => {
    mockApi((_u, method) =>
      method === 'POST'
        ? new Response(
            JSON.stringify({ error: { code: 'DUPLICATE_VALUE', message: 'dup', details: { fields: { name: 'A vendor with this name already exists' } } } }),
            { status: 409 },
          )
        : undefined,
    );
    renderAt('/vendors/new', ['vendors.manage'], <VendorCreatePage />);
    await userEvent.type(screen.getByLabelText('Name'), 'Acme');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('A vendor with this name already exists')).toBeInTheDocument();
  });

  it('sends the version on PATCH', async () => {
    const calls = mockApi((_u, method) => (method === 'PATCH' ? new Response(JSON.stringify({ ...vendor, version: 5 }), { status: 200 }) : undefined));
    renderAt(`/vendors/${VID}/edit`, ['vendors.manage'], <VendorEditPage />, '/vendors/:id/edit');
    await screen.findByDisplayValue('Acme Supplies');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    const patch = calls.find((c) => c.method === 'PATCH')!;
    expect(JSON.parse(patch.body as string)).toMatchObject({ version: 4, gstNumber: '27ABCDE1234F1Z5' });
  });
});

describe('VendorDetailPage', () => {
  it('shows spend with MoneyText and purchased assets', async () => {
    const calls = mockApi();
    renderAt(`/vendors/${VID}`, ['vendors.view'], <VendorDetailPage />, '/vendors/:id');
    expect(await screen.findByRole('heading', { name: 'Acme Supplies' })).toBeInTheDocument();
    expect(await screen.findByText('₹2,50,000.00')).toBeInTheDocument();
    expect(await screen.findByText('LAP-0001')).toBeInTheDocument();
    expect(calls.some((c) => c.url.startsWith('/api/vendors/spend'))).toBe(true);
    expect(calls.some((c) => c.url.startsWith(`/api/vendors/${VID}/assets`))).toBe(true);
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  });
});

describe('Purchases', () => {
  it('lists purchases with formatted totals', async () => {
    mockApi();
    renderAt('/purchases', ['purchases.view', 'purchases.manage'], <PurchasesPage />);
    expect(await screen.findByText('INV-1')).toBeInTheDocument();
    expect(screen.getByText('₹1,20,000.00')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add purchase' })).toBeInTheDocument();
  });

  it('shows documents with a download link and items on the detail page', async () => {
    mockApi();
    renderAt(`/purchases/${PID}`, ['purchases.view', 'documents.view'], <PurchaseDetailPage />, '/purchases/:id');
    expect(await screen.findByText('LAP-0001')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: /Download/ });
    expect(link).toHaveAttribute('href', '/api/documents/doc-1/download');
  });

  it('validates the form and submits multipart with serialNumbers JSON and the invoice', async () => {
    const calls = mockApi((url, method) =>
      method === 'POST' && url === '/api/purchases' ? new Response(JSON.stringify({ ...purchase }), { status: 201 }) : undefined,
    );
    renderAt('/purchases/new', ['purchases.manage', 'documents.upload'], <PurchaseCreatePage />);
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Vendor is required')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);

    await screen.findByRole('option', { name: 'Acme Supplies' });
    await screen.findByRole('option', { name: 'Laptops' });
    await userEvent.selectOptions(screen.getByLabelText('Vendor'), VID);
    await userEvent.selectOptions(screen.getByLabelText('Category'), CID);
    await userEvent.type(screen.getByLabelText('Name'), 'ThinkPad');
    await userEvent.clear(screen.getByLabelText('Quantity'));
    await userEvent.type(screen.getByLabelText('Quantity'), '2');
    await userEvent.type(screen.getByLabelText('Unit cost'), '60000');
    await userEvent.type(screen.getByLabelText('Purchase date'), '2025-03-01');
    await userEvent.type(await screen.findByLabelText('Serial 1'), 'SN1');
    fireEvent.change(screen.getByLabelText('Invoice (optional)'), {
      target: { files: [new File(['%PDF-1.4'], 'inv.pdf', { type: 'application/pdf' })] },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    const post = calls.find((c) => c.method === 'POST')!;
    const fd = post.body as FormData;
    expect(fd).toBeInstanceOf(FormData);
    expect(fd.get('serialNumbers')).toBe('["SN1",""]');
    expect(fd.get('quantity')).toBe('2');
    expect((fd.get('file') as File).name).toBe('inv.pdf');
  });
});
