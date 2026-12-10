import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { useState } from 'react';
import { GlobalSearch } from '@/components/layout/GlobalSearch';
import { FilterBar, useFilterState } from '@/components/FilterBar';

afterEach(() => vi.unstubAllGlobals());

function stubFetch(handler: (url: string) => Response | Promise<Response>) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    calls.push(url);
    return handler(url);
  }));
  return calls;
}
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });

describe('GlobalSearch', () => {
  it('does not search under 2 characters, then shows grouped results after the debounce', async () => {
    const calls = stubFetch(() =>
      json({
        assets: { data: [{ id: 'a1', assetTag: 'LAP-0001', name: 'Laptop' }] },
        employees: { data: [{ id: 'e1', employeeCode: 'E1', fullName: 'Asha Rao' }] },
        vendors: { data: [] },
      }),
    );
    render(<MemoryRouter><GlobalSearch /></MemoryRouter>);
    await userEvent.type(screen.getByLabelText('Global search'), 'l');
    await new Promise((r) => setTimeout(r, 650));
    expect(calls).toHaveLength(0);
    await userEvent.type(screen.getByLabelText('Global search'), 'a');
    expect(calls).toHaveLength(0);
    expect(await screen.findByText('LAP-0001 – Laptop', {}, { timeout: 2000 })).toBeInTheDocument();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('q=la');
    expect(screen.getByRole('region', { name: 'Assets' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Employees' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Vendors' })).toBeNull();
  });

  it('shows a no-results message', async () => {
    stubFetch(() => json({ assets: { data: [] }, employees: { data: [] }, vendors: { data: [] } }));
    render(<MemoryRouter><GlobalSearch /></MemoryRouter>);
    await userEvent.type(screen.getByLabelText('Global search'), 'zzz');
    expect(await screen.findByText('No results found.', {}, { timeout: 2000 })).toBeInTheDocument();
  });

  it('shows an error and keeps the entered text when the request fails', async () => {
    stubFetch(() => json({ error: { code: 'X', message: 'boom' } }, 500));
    render(<MemoryRouter><GlobalSearch /></MemoryRouter>);
    const input = screen.getByLabelText('Global search');
    await userEvent.type(input, 'zzz');
    expect(await screen.findByRole('alert', {}, { timeout: 2000 })).toHaveTextContent('Search failed');
    expect(input).toHaveValue('zzz');
  });
});

function Harness({ onChange }: { onChange: (v: Record<string, string>) => void }) {
  const [, setPage] = useState(1);
  const f = useFilterState({ q: '', status: '' }, () => setPage(1));
  onChange(f.values);
  return (
    <FilterBar
      fields={[
        { key: 'q', id: 'q', label: 'Search', type: 'search' },
        { key: 'status', id: 's', label: 'Status', type: 'select', options: [{ value: 'open', label: 'Open' }] },
      ]}
      values={f.values}
      onChange={f.set}
      onClear={f.clear}
    />
  );
}

describe('FilterBar', () => {
  it('debounces search, applies selects immediately and clears everything', async () => {
    const seen = vi.fn();
    render(<Harness onChange={seen} />);
    await userEvent.type(screen.getByLabelText('Search'), 'abc');
    expect(seen).not.toHaveBeenCalledWith({ q: 'abc', status: '' });
    await waitFor(() => expect(seen).toHaveBeenLastCalledWith({ q: 'abc', status: '' }));
    await userEvent.selectOptions(screen.getByLabelText('Status'), 'open');
    expect(seen).toHaveBeenLastCalledWith({ q: 'abc', status: 'open' });
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(seen).toHaveBeenLastCalledWith({ q: '', status: '' });
    expect(screen.getByLabelText('Search')).toHaveValue('');
  });
});
