import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CategoriesPage, categorySchema } from './CategoriesPage';

const cats = [
  { id: '1', name: 'Laptop', code: 'LAP', description: null, isActive: true, tagsIssued: 3, codeLocked: true },
];

function mockFetch(handler: (url: string, init?: RequestInit) => unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const body = handler(url, init);
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
}

function renderPage(canManage = true) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <CategoriesPage canManage={canManage} />
    </QueryClientProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('categorySchema', () => {
  it('enforces name 1-50 and code 2-5 uppercase letters', () => {
    expect(categorySchema.safeParse({ name: 'Tablet', code: 'TAB' }).success).toBe(true);
    expect(categorySchema.safeParse({ name: '', code: 'TAB' }).success).toBe(false);
    expect(categorySchema.safeParse({ name: 'x'.repeat(51), code: 'TAB' }).success).toBe(false);
    for (const code of ['T', 'TABLET', 'tab', 'T4B']) {
      expect(categorySchema.safeParse({ name: 'Tablet', code }).success).toBe(false);
    }
  });
});

describe('CategoriesPage', () => {
  it('lists categories and hides management actions without permission', async () => {
    mockFetch(() => ({ data: cats, page: 1, pageSize: 25, total: 1 }));
    renderPage(false);
    expect(await screen.findByText('Laptop')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add category' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deactivate' })).toBeNull();
  });

  it('shows validation messages and does not submit an invalid form', async () => {
    const methods: string[] = [];
    mockFetch((_url, init) => {
      methods.push(init?.method ?? 'GET');
      return { data: cats, page: 1, pageSize: 25, total: 1 };
    });
    renderPage();
    await screen.findByText('Laptop');
    await userEvent.click(screen.getByRole('button', { name: 'Add category' }));
    await userEvent.type(screen.getByLabelText('Code prefix'), 'a');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Name is required')).toBeInTheDocument();
    expect(screen.getByText('Code must be 2 to 5 uppercase letters A-Z')).toBeInTheDocument();
    expect(methods).not.toContain('POST');
  });

  it('locks the code field when tags have been issued', async () => {
    mockFetch(() => ({ data: cats, page: 1, pageSize: 25, total: 1 }));
    renderPage();
    await screen.findByText('Laptop');
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByLabelText('Code prefix')).toBeDisabled();
  });
});
