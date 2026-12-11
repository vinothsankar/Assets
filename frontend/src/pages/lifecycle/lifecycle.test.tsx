import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { AuthContext } from '@/auth/AuthProvider';
import { AcknowledgementInput } from '@/components/AcknowledgementInput';
import type { Employee, EmployeeAssignment } from '@/pages/employees/api';
import { AssignDialog } from './AssignDialog';
import { AssignmentsPage } from './AssignmentsPage';
import { ReturnDialog } from './ReturnDialog';
import { ReturnsPage } from './ReturnsPage';
import { StatusChangeForm } from './StatusChangeForm';
import {
  MAX_SIGNATURE_BYTES,
  assignmentSchema,
  dataUrlBytes,
  needsReturnReason,
  returnSchema,
  todayIso,
} from './api';

const EMP = '33333333-3333-4333-8333-333333333333';
const A1 = '44444444-4444-4444-8444-444444444441';
const A2 = '44444444-4444-4444-8444-444444444442';
const ASG = '55555555-5555-4555-8555-555555555555';

const assets = [
  { id: A1, assetTag: 'LAP-0001', name: 'ThinkPad', status: 'available' },
  { id: A2, assetTag: 'LAP-0002', name: 'Dell', status: 'available' },
];
const employee = { id: EMP, fullName: 'Asha Rao' };
const assignmentRow = {
  id: ASG, batchId: null, assetId: A1, assetTag: 'LAP-0001', assetName: 'ThinkPad', employeeId: EMP,
  employeeCode: 'E1', employeeName: 'Asha Rao', assignmentDate: '2024-02-01', assignedAt: '2024-02-01T00:00:00Z',
  conditionAtAssignment: 'good', accessoriesIncluded: null, remarks: null, acknowledgementType: null,
  acknowledgementName: null, returnedAt: null, exitFlag: null, status: 'open',
};

interface Call { url: string; method: string; body?: any }

function mockApi(extra?: (url: string, method: string, body: any) => Response | undefined) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(init.body as string) : undefined;
      calls.push({ url, method, body });
      const custom = extra?.(url, method, body);
      if (custom) return custom;
      const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
      if (method === 'POST' && url === '/api/assignments')
        return json({ batchId: 'b', count: body.assetIds.length, assignmentDate: body.assignmentDate, assignments: [{ id: ASG, assetId: A1, assetTag: 'LAP-0001' }] }, 201);
      if (method === 'POST' && url === '/api/returns') return json({ id: 'ret-1' }, 201);
      if (method === 'POST') return json({ ok: true });
      if (url.startsWith('/api/assets')) return json({ data: assets, page: 1, pageSize: 100, total: 2 });
      if (url.startsWith('/api/employees')) return json({ data: [employee], page: 1, pageSize: 100, total: 1 });
      if (url.startsWith('/api/assignments')) return json({ data: [assignmentRow], page: 1, pageSize: 25, total: 1 });
      if (url.startsWith('/api/returns')) return json({ data: [], page: 1, pageSize: 25, total: 0 });
      return json({});
    }),
  );
  return calls;
}

function renderUi(ui: React.ReactNode, perms: string[] = []) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const value = {
    status: 'authenticated' as const, user: { id: 'me', email: 'maya@x.com', fullName: 'Maya Nair' }, permissions: new Set(perms),
    sessionExpired: false, login: async () => {}, logout: async () => {},
  };
  return render(
    <AuthContext.Provider value={value}>
      <QueryClientProvider client={qc}>
        <MemoryRouter>{ui}</MemoryRouter>
      </QueryClientProvider>
    </AuthContext.Provider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('lifecycle schemas', () => {
  const ok = {
    employeeId: EMP, assetIds: [A1], assignmentDate: '2024-01-01', conditionAtAssignment: 'good',
    accessoriesIncluded: '', remarks: '', acknowledgement: null,
  };
  it('rejects empty asset lists, future dates and oversize or non-PNG signatures', () => {
    expect(assignmentSchema.safeParse(ok).success).toBe(true);
    expect(assignmentSchema.safeParse({ ...ok, assetIds: [] }).success).toBe(false);
    expect(assignmentSchema.safeParse({ ...ok, assignmentDate: '2999-01-01' }).success).toBe(false);
    expect(assignmentSchema.safeParse({ ...ok, assignmentDate: todayIso() }).success).toBe(true);
    const big = `data:image/png;base64,${'A'.repeat(Math.ceil(((MAX_SIGNATURE_BYTES + 10) * 4) / 3))}`;
    expect(dataUrlBytes(big)).toBeGreaterThan(MAX_SIGNATURE_BYTES);
    expect(assignmentSchema.safeParse({ ...ok, acknowledgement: { type: 'drawn', imageBase64: big } }).success).toBe(false);
    expect(assignmentSchema.safeParse({ ...ok, acknowledgement: { type: 'drawn', imageBase64: 'data:image/png;base64,AAAA' } }).success).toBe(true);
    expect(assignmentSchema.safeParse({ ...ok, acknowledgement: { type: 'typed', name: 'x'.repeat(101) } }).success).toBe(false);
  });

  it('requires damage details when damaged and a reason when lost or retired', () => {
    const r = { assignmentId: ASG, conditionAtReturn: 'good', damageDetails: '', damagedOutcome: 'under_repair', reason: '', remarks: '' };
    expect(returnSchema.safeParse(r).success).toBe(true);
    expect(returnSchema.safeParse({ ...r, conditionAtReturn: 'damaged' }).success).toBe(false);
    expect(returnSchema.safeParse({ ...r, conditionAtReturn: 'damaged', damageDetails: 'cracked' }).success).toBe(true);
    expect(returnSchema.safeParse({ ...r, conditionAtReturn: 'lost' }).success).toBe(false);
    expect(returnSchema.safeParse({ ...r, conditionAtReturn: 'lost', reason: 'stolen' }).success).toBe(true);
    expect(needsReturnReason('damaged', 'retired')).toBe(true);
    expect(needsReturnReason('damaged', 'under_repair')).toBe(false);
  });
});

describe('AcknowledgementInput', () => {
  it('shows only "My name" with the signed-in name read-only, and reports it', async () => {
    const onChange = vi.fn();
    render(<AcknowledgementInput userName="Asha Rao" onChange={onChange} />);
    const field = screen.getByLabelText('Acknowledged by', { selector: 'input:not([type=radio])' });
    expect(field).toHaveValue('Asha Rao');
    expect(field).toHaveAttribute('readonly');
    await userEvent.type(field, 'Someone Else');
    expect(field).toHaveValue('Asha Rao');
    expect(screen.getAllByRole('radio')).toHaveLength(1);
    expect(screen.getByLabelText('My name')).toBeChecked();
    expect(screen.queryByLabelText('Draw signature')).toBeNull();
    expect(screen.queryByLabelText('Signature pad')).toBeNull();
    expect(onChange).toHaveBeenLastCalledWith({ type: 'typed', name: 'Asha Rao' });
  });
});
describe('AssignDialog', () => {
  it('lists only available assets and posts the selected asset ids after confirmation', async () => {
    const calls = mockApi();
    renderUi(<AssignDialog open onOpenChange={() => {}} employeeId={EMP} employeeName="Asha Rao" />, ['assignments.create']);
    await userEvent.click(await screen.findByLabelText(/LAP-0001/));
    await userEvent.click(screen.getByLabelText(/LAP-0002/));
    // The acknowledging name is the signed-in user's, filled in and read-only.
    expect(screen.getByLabelText('Acknowledged by', { selector: 'input:not([type=radio])' })).toHaveValue('Maya Nair');
    await userEvent.click(screen.getByRole('button', { name: 'Assign' }));
    const confirm = await screen.findByRole('alertdialog').catch(() => null);
    void confirm;
    const buttons = await screen.findAllByRole('button', { name: 'Assign' });
    await userEvent.click(buttons[buttons.length - 1]!);
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/assignments')).toBe(true));
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.body).toMatchObject({
      employeeId: EMP,
      assetIds: [A1, A2],
      conditionAtAssignment: 'good',
      acknowledgement: { type: 'typed', name: 'Maya Nair' },
    });
    expect(calls.some((c) => c.url.startsWith('/api/assets') && c.url.includes('status=available'))).toBe(true);
    expect(await screen.findByRole('link', { name: 'Download receipt LAP-0001' })).toHaveAttribute(
      'href',
      `/api/assignments/${ASG}/receipt.pdf`,
    );
  });

  it('requires at least one asset', async () => {
    const calls = mockApi();
    renderUi(<AssignDialog open onOpenChange={() => {}} employeeId={EMP} />, ['assignments.create']);
    await screen.findByLabelText(/LAP-0001/);
    await userEvent.click(screen.getByRole('button', { name: 'Assign' }));
    expect(await screen.findByText('Select at least one asset')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('shows the unavailable tags and refreshes the picker on ASSET_NOT_AVAILABLE', async () => {
    const calls = mockApi((url, method) =>
      method === 'POST' && url === '/api/assignments'
        ? new Response(
            JSON.stringify({ error: { code: 'ASSET_NOT_AVAILABLE', message: 'no', details: { assetTags: ['LAP-0002'] } } }),
            { status: 409 },
          )
        : undefined,
    );
    renderUi(<AssignDialog open onOpenChange={() => {}} employeeId={EMP} />, ['assignments.create']);
    await userEvent.click(await screen.findByLabelText(/LAP-0001/));
    await userEvent.click(screen.getByLabelText(/LAP-0002/));
    await userEvent.click(screen.getByRole('button', { name: 'Assign' }));
    const buttons = await screen.findAllByRole('button', { name: 'Assign' });
    const before = calls.filter((c) => c.url.startsWith('/api/assets')).length;
    await userEvent.click(buttons[buttons.length - 1]!);
    expect(await screen.findByText(/no longer available.*LAP-0002/)).toBeInTheDocument();
    await waitFor(() => expect(calls.filter((c) => c.url.startsWith('/api/assets')).length).toBeGreaterThan(before));
    expect(screen.getByLabelText(/LAP-0001/)).toBeChecked();
    expect(screen.getByLabelText(/LAP-0002/)).not.toBeChecked();
  });
});

describe('ReturnDialog', () => {
  const lite = { id: ASG, assetId: A1, assetTag: 'LAP-0001', assetName: 'ThinkPad' };

  it('requires damage details when damaged and reveals the outcome select', async () => {
    const calls = mockApi();
    renderUi(<ReturnDialog open onOpenChange={() => {}} assignment={lite} />, ['returns.create']);
    await userEvent.selectOptions(await screen.findByLabelText('Condition at return'), 'damaged');
    expect(screen.getByLabelText('Outcome for the damaged asset')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Record return' }));
    expect(await screen.findByText(/Damage details are required/)).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('posts a lost return with a reason and offers the return receipt', async () => {
    const calls = mockApi();
    renderUi(<ReturnDialog open onOpenChange={() => {}} assignment={lite} />, ['returns.create']);
    await userEvent.selectOptions(await screen.findByLabelText('Condition at return'), 'lost');
    await userEvent.type(screen.getByLabelText('Reason'), 'Stolen');
    await userEvent.click(screen.getByRole('button', { name: 'Record return' }));
    const buttons = await screen.findAllByRole('button', { name: 'Record return' });
    await userEvent.click(buttons[buttons.length - 1]!);
    await waitFor(() => expect(calls.some((c) => c.url === '/api/returns' && c.method === 'POST')).toBe(true));
    expect(calls.find((c) => c.url === '/api/returns')!.body).toMatchObject({
      assignmentId: ASG,
      conditionAtReturn: 'lost',
      reason: 'Stolen',
    });
    expect(await screen.findByRole('link', { name: 'Download return receipt' })).toHaveAttribute(
      'href',
      '/api/returns/ret-1/receipt.pdf',
    );
  });
});

describe('StatusChangeForm', () => {
  const emp = { id: EMP, fullName: 'Asha Rao', status: 'active', exitDate: null, version: 4 } as unknown as Employee;
  const open = [
    { id: ASG, assetId: A1, assetTag: 'LAP-0001', assetName: 'ThinkPad', returnedAt: null, exitFlag: null },
  ] as unknown as EmployeeAssignment[];

  it('blocks resignation until each open asset is resolved, then posts resolutions with the version', async () => {
    const calls = mockApi();
    renderUi(<StatusChangeForm employee={emp} assignments={open} onClose={() => {}} />, ['employees.status', 'returns.create']);
    await userEvent.selectOptions(screen.getByLabelText('Status'), 'resigned');
    await userEvent.click(screen.getByRole('button', { name: 'Update status' }));
    expect(await screen.findByText('Choose what happened to this asset')).toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText('Action for LAP-0001'), 'returned');
    await userEvent.click(screen.getByRole('button', { name: 'Update status' }));
    expect(await screen.findByText('Record the return first, then continue')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Record return for LAP-0001' })).toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText('Action for LAP-0001'), 'lost');
    await userEvent.click(screen.getByRole('button', { name: 'Update status' }));
    expect(await screen.findByText('Reason is required')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Lost reason for LAP-0001'), 'Misplaced');
    await userEvent.click(screen.getByRole('button', { name: 'Update status' }));
    const buttons = await screen.findAllByRole('button', { name: 'Update status' });
    await userEvent.click(buttons[buttons.length - 1]!);
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === `/api/employees/${EMP}/status`)).toBe(true));
    expect(calls.find((c) => c.method === 'POST')!.body).toMatchObject({
      status: 'resigned',
      version: 4,
      resolutions: [{ assignmentId: ASG, action: 'lost', reason: 'Misplaced' }],
    });
  });
});

describe('AssignmentsPage and ReturnsPage', () => {
  it('lists assignments, filters by status and gates actions by permission', async () => {
    const calls = mockApi();
    renderUi(<AssignmentsPage />, ['assignments.view']);
    expect(await screen.findByText('Asha Rao', { selector: 'a' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New assignment' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Return LAP-0001' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Receipt LAP-0001' })).toHaveAttribute('href', `/api/assignments/${ASG}/receipt.pdf`);
    await userEvent.selectOptions(screen.getByLabelText('Status'), 'open');
    await waitFor(() => {
      const last = calls.filter((c) => c.url.startsWith('/api/assignments?')).at(-1)!;
      expect(last.url).toContain('status=open');
    });
  });

  it('shows New assignment, Return and Reassign with permissions', async () => {
    mockApi();
    renderUi(<AssignmentsPage />, ['assignments.view', 'assignments.create', 'returns.create', 'reassignments.create']);
    expect(await screen.findByRole('button', { name: 'New assignment' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Return LAP-0001' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Reassign LAP-0001' }));
    const dlg = await screen.findByRole('dialog');
    expect(within(dlg).getByLabelText('New employee')).toBeInTheDocument();
  });

  it('shows the returns list with a Record return button only with permission', async () => {
    mockApi();
    renderUi(<ReturnsPage />, ['returns.view']);
    expect(await screen.findByText('No returns yet.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Record return' })).toBeNull();
  });
});
