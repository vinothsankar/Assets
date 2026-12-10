import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthContext } from '@/auth/AuthProvider';
import { AuditLogsPage } from './AuditLogsPage';
import { diffValues, validateAuditFilters } from './api';

const summary = {
  id: '7', occurredAt: '2024-01-01T00:00:00Z', userId: null, userEmail: 'a@x.com',
  action: 'asset.update', recordType: 'asset', recordId: 'r1', remarks: null,
};

function mockApi() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (url.startsWith('/api/audit-logs/7')) {
        return json({
          ...summary, ip: null, userAgent: null, requestId: null,
          previousValue: { name: 'old', gone: 1 },
          newValue: { name: 'new', fresh: 2 },
        });
      }
      return json({ data: [summary], page: 1, pageSize: 25, total: 1 });
    }),
  );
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
        <AuditLogsPage />
      </QueryClientProvider>
    </AuthContext.Provider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('diffValues', () => {
  it('marks added, removed and changed fields', () => {
    const rows = diffValues({ a: 1, b: 2, c: { d: 1 } }, { a: 1, b: 3, c: { e: 1 }, f: 4 });
    const kind = (p: string) => rows.find((r) => r.path === p)?.kind;
    expect(kind('a')).toBe('unchanged');
    expect(kind('b')).toBe('changed');
    expect(kind('c.d')).toBe('removed');
    expect(kind('c.e')).toBe('added');
    expect(kind('f')).toBe('added');
  });

  it('treats a null previous value (create) as all added', () => {
    expect(diffValues(null, { x: 1 }).map((r) => r.kind)).toEqual(['added']);
  });

  it('rejects an inverted date range', () => {
    expect(validateAuditFilters({ from: '2024-02-01', to: '2024-01-01' })).not.toBeNull();
  });
});

describe('AuditLogsPage', () => {
  it('lists entries, opens a diff and shows export with permission', async () => {
    mockApi();
    renderPage(['audit.view', 'audit.export']);
    expect(await screen.findByText('asset.update')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export to Excel' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'View' }));
    const diff = await screen.findByRole('table', { name: 'Value diff' });
    const rowOf = (path: string) => within(diff).getByText(path).closest('tr')!;
    expect(rowOf('name')).toHaveAttribute('data-kind', 'changed');
    expect(rowOf('gone')).toHaveAttribute('data-kind', 'removed');
    expect(rowOf('fresh')).toHaveAttribute('data-kind', 'added');
  });

  it('hides export without the export permission', async () => {
    mockApi();
    renderPage(['audit.view']);
    await screen.findByText('asset.update');
    expect(screen.queryByRole('button', { name: 'Export to Excel' })).toBeNull();
  });
});
