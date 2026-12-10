import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { ImportPage } from './ImportPage';
import { ImportPreviewTable } from './ImportPreviewTable';

const BATCH = '11111111-1111-4111-8111-111111111111';

const preview = {
  batchId: BATCH, kind: 'employees', expiresAt: '2030-01-01T00:00:00Z',
  totalRows: 2, validRows: 1, errorRows: 1,
  errors: [{ row: 3, column: 'workEmail', reason: 'Email is invalid' }],
  rows: [
    { row: 2, values: { employeeCode: 'E1', workEmail: 'a@x.com' } },
    { row: 3, values: { employeeCode: 'E2', workEmail: 'bad' } },
  ],
};

function setup(commit: () => Response) {
  const calls: { url: string; body?: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body });
      if (url.endsWith('/preview')) return new Response(JSON.stringify(preview), { status: 201 });
      return commit();
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <ImportPage kind="employees" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return calls;
}

async function uploadAndPreview() {
  const file = new File([new Uint8Array([1, 2, 3])], 'people.xlsx');
  await userEvent.upload(screen.getByLabelText('Excel file'), file);
  await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
  await screen.findByRole('table', { name: 'Import preview' });
}

afterEach(() => vi.unstubAllGlobals());

describe('ImportPreviewTable', () => {
  it('shows row, column and reason for error rows', () => {
    render(<ImportPreviewTable rows={preview.rows} errors={preview.errors} />);
    expect(screen.getByText('Row 3, workEmail: Email is invalid')).toBeInTheDocument();
    expect(screen.getByText('Valid')).toBeInTheDocument();
  });
});

describe('ImportPage', () => {
  it('blocks all-or-nothing commit when rows have errors, and commits valid rows only', async () => {
    const calls = setup(() =>
      new Response(
        JSON.stringify({
          batchId: BATCH, kind: 'employees', mode: 'valid_only', savedCount: 1, skippedCount: 1,
          skipped: [{ row: 3, reason: 'workEmail: Email is invalid' }], errors: [],
        }),
        { status: 200 },
      ),
    );
    await uploadAndPreview();
    expect(screen.getByRole('button', { name: 'Confirm import' })).toBeDisabled();
    await userEvent.click(screen.getByLabelText('Import valid rows only'));
    await userEvent.click(screen.getByRole('button', { name: 'Confirm import' }));
    expect(await screen.findByText('1 saved, 1 skipped.')).toBeInTheDocument();
    const commitCall = calls.find((c) => c.url.endsWith('/commit'))!;
    expect(JSON.parse(commitCall.body as string)).toEqual({ mode: 'valid_only' });
  });

  it('shows the expired message on 410', async () => {
    setup(() =>
      new Response(JSON.stringify({ error: { code: 'BATCH_EXPIRED', message: 'expired' } }), { status: 410 }),
    );
    await uploadAndPreview();
    await userEvent.click(screen.getByLabelText('Import valid rows only'));
    await userEvent.click(screen.getByRole('button', { name: 'Confirm import' }));
    await waitFor(() => expect(screen.getByText(/preview has expired/)).toBeInTheDocument());
  });

  it('shows the already-committed message on 409', async () => {
    setup(() =>
      new Response(JSON.stringify({ error: { code: 'ALREADY_COMMITTED', message: 'done' } }), { status: 409 }),
    );
    await uploadAndPreview();
    await userEvent.click(screen.getByLabelText('Import valid rows only'));
    await userEvent.click(screen.getByRole('button', { name: 'Confirm import' }));
    await waitFor(() => expect(screen.getByText(/already been committed/)).toBeInTheDocument());
  });
});
