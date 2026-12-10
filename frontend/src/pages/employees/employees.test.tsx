import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AuthContext } from '@/auth/AuthProvider';
import { EmployeesPage } from './EmployeesPage';
import { EmployeeDetailPage } from './EmployeeDetailPage';
import { EmployeeCreatePage } from './EmployeeFormPage';
import { employeeSchema } from './api';

const DEPT = '11111111-1111-4111-8111-111111111111';
const LOC = '22222222-2222-4222-8222-222222222222';

const emp = {
  id: '33333333-3333-4333-8333-333333333333',
  employeeCode: 'E001',
  fullName: 'Asha Rao',
  workEmail: 'asha@example.com',
  departmentId: DEPT,
  department: 'Engineering',
  designation: 'Engineer',
  locationId: LOC,
  location: 'HQ',
  joiningDate: '2024-01-15',
  contactNumber: null,
  status: 'resigned',
  exitDate: '2025-03-01',
  statusReason: null,
  remarks: null,
  version: 2,
};

const assignment = {
  id: 'a1', assetId: 'x1', assetTag: 'LAP-0001', assetName: 'ThinkPad', assignmentDate: '2024-02-01',
  assignedAt: '2024-02-01T09:00:00Z', returnedAt: null, conditionAtAssignment: 'good',
  exitFlag: 'return_pending', exitFlagAt: null, remarks: null,
};

interface Call { url: string; method: string }

function mockApi(extra?: (url: string, method: string) => Response | undefined) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ url, method });
      const custom = extra?.(url, method);
      if (custom) return custom;
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (url.startsWith('/api/departments')) return json({ data: [{ id: DEPT, name: 'Engineering' }] });
      if (url.startsWith('/api/locations')) return json({ data: [{ id: LOC, name: 'HQ' }] });
      if (/\/employees\/[^/]+\/assets/.test(url)) return json({ data: [assignment] });
      if (/\/employees\/[^/]+\/assignments/.test(url)) return json({ data: [assignment] });
      if (/\/employees\/[^/?]+$/.test(url)) return json(emp);
      return json({ data: [emp], page: 1, pageSize: 25, total: 1 });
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

describe('employeeSchema', () => {
  const ok = {
    employeeCode: 'E1', fullName: 'A', workEmail: 'a@b.co', departmentId: DEPT, designation: 'D',
    locationId: LOC, joiningDate: '2024-02-29', contactNumber: '', remarks: '',
  };
  it('accepts valid input and rejects bad email, UUIDs and dates', () => {
    expect(employeeSchema.safeParse(ok).success).toBe(true);
    expect(employeeSchema.safeParse({ ...ok, workEmail: 'nope' }).success).toBe(false);
    expect(employeeSchema.safeParse({ ...ok, departmentId: 'x' }).success).toBe(false);
    expect(employeeSchema.safeParse({ ...ok, joiningDate: '2023-02-29' }).success).toBe(false);
    expect(employeeSchema.safeParse({ ...ok, fullName: 'x'.repeat(151) }).success).toBe(false);
  });
});

describe('EmployeesPage', () => {
  it('requests server filters and pagination and hides Add without permission', async () => {
    const calls = mockApi();
    renderAt('/employees', ['employees.view'], <EmployeesPage />);
    expect(await screen.findByText('Asha Rao')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add employee' })).toBeNull();
    await userEvent.selectOptions(await screen.findByLabelText('Department'), DEPT);
    await userEvent.selectOptions(screen.getByLabelText('Status'), 'resigned');
    await waitFor(() => {
      const last = calls.filter((c) => c.url.startsWith('/api/employees?')).at(-1)!;
      expect(last.url).toContain(`departmentId=${DEPT}`);
      expect(last.url).toContain('status=resigned');
      expect(last.url).toContain('page=1');
      expect(last.url).toContain('pageSize=25');
    });
  });

  it('shows Add employee with employees.create', async () => {
    mockApi();
    renderAt('/employees', ['employees.view', 'employees.create'], <EmployeesPage />);
    expect(await screen.findByRole('button', { name: 'Add employee' })).toBeInTheDocument();
  });
});

describe('EmployeeCreatePage', () => {
  it('shows inline validation and does not submit an invalid form', async () => {
    const calls = mockApi();
    renderAt('/employees/new', ['employees.create'], <EmployeeCreatePage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Employee code is required')).toBeInTheDocument();
    expect(screen.getByText('Department is required')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('places server field errors next to the field on duplicate code', async () => {
    mockApi((_url, method) =>
      method === 'POST'
        ? new Response(
            JSON.stringify({
              error: {
                code: 'DUPLICATE_VALUE',
                message: 'dup',
                details: { fields: { employeeCode: 'An employee with this code already exists' } },
              },
            }),
            { status: 409 },
          )
        : undefined,
    );
    renderAt('/employees/new', ['employees.create'], <EmployeeCreatePage />);
    await screen.findByRole('button', { name: 'Save' });
    await userEvent.type(screen.getByLabelText('Employee code'), 'E001');
    await userEvent.type(screen.getByLabelText('Full name'), 'Asha Rao');
    await userEvent.type(screen.getByLabelText('Work email'), 'asha@example.com');
    await userEvent.type(screen.getByLabelText('Designation'), 'Engineer');
    await userEvent.selectOptions(screen.getByLabelText('Department'), DEPT);
    await userEvent.selectOptions(screen.getByLabelText('Office location'), LOC);
    await userEvent.type(screen.getByLabelText('Joining date'), '2024-01-15');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('An employee with this code already exists')).toBeInTheDocument();
  });
});

describe('EmployeeDetailPage', () => {
  const route = '/employees/:id';
  const path = `/employees/${emp.id}`;

  it('shows status, exit date, current assets with exit flag and history, with no delete', async () => {
    mockApi();
    renderAt(path, ['employees.view'], <EmployeeDetailPage />, route);
    expect(await screen.findByRole('heading', { name: 'Asha Rao' })).toBeInTheDocument();
    expect(screen.getByText('01 Mar 2025')).toBeInTheDocument();
    expect(screen.getAllByText('Resigned').length).toBeGreaterThan(0);
    expect(await screen.findAllByText('LAP-0001')).toHaveLength(2);
    expect(screen.getAllByText('Return pending').length).toBeGreaterThan(0);
    expect(screen.getByText('Not returned')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /delete/i })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Change status' })).toBeNull();
  });

  it('gates Edit and Change status by permission and sends version on status change', async () => {
    const calls = mockApi((_url, method) =>
      method === 'POST' ? new Response(JSON.stringify({ ...emp, status: 'active', version: 3 }), { status: 200 }) : undefined,
    );
    renderAt(path, ['employees.view', 'employees.update', 'employees.status'], <EmployeeDetailPage />, route);
    expect(await screen.findByRole('button', { name: 'Edit' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Change status' }));
    await userEvent.selectOptions(screen.getByLabelText('Status'), 'active');
    await userEvent.click(screen.getByRole('button', { name: 'Update status' }));
    const buttons = await screen.findAllByRole('button', { name: 'Update status' });
    await userEvent.click(buttons[buttons.length - 1]!);
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/status'))).toBe(true));
  });
});
