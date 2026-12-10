import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { apiGet, type Paginated } from '@/api/client';
import { usePermission } from '@/auth/AuthProvider';
import { DataTable, DEFAULT_PAGE_SIZE } from '@/components/DataTable';
import { FilterBar, useFilterState } from '@/components/FilterBar';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import {
  EMPLOYEES_KEY,
  EMPLOYEE_STATUSES,
  useDepartments,
  useLocations,
  type Employee,
} from './api';

export function EmployeesPage() {
  const navigate = useNavigate();
  const canCreate = usePermission('employees.create');
  const canImport = usePermission('employees.import');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [sort, setSort] = useState<{ id: string; desc: boolean } | null>(null);

  const filters = useFilterState({ q: '', departmentId: '', locationId: '', status: '' }, () => setPage(1));
  const { q, departmentId, locationId, status } = filters.values;
  const departments = useDepartments();
  const locations = useLocations();

  const { data, isLoading, error } = useQuery({
    queryKey: [...EMPLOYEES_KEY, 'list', { q, departmentId, locationId, status, page, pageSize, sort }],
    queryFn: ({ signal }) =>
      apiGet<Paginated<Employee>>(
        '/employees',
        {
          q,
          departmentId,
          locationId,
          status,
          page,
          pageSize,
          sort: sort ? `${sort.id}:${sort.desc ? 'desc' : 'asc'}` : undefined,
        },
        signal,
      ),
  });

  const filtered = filters.active;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Employees</h1>
        <div className="flex gap-2">
          {canImport && (
            <Button variant="outline" onClick={() => navigate('/employees/import')}>Import employees</Button>
          )}
          {canCreate && (
            <Button onClick={() => navigate('/employees/new')}>Add employee</Button>
          )}
        </div>
      </div>

      <FilterBar
        fields={[
          { key: 'q', id: 'emp-search', label: 'Search', type: 'search', placeholder: 'Name or employee code' },
          {
            key: 'departmentId', id: 'emp-dept', label: 'Department', type: 'select', allLabel: 'All departments',
            options: departments.data?.map((d) => ({ value: d.id, label: d.name })),
          },
          {
            key: 'locationId', id: 'emp-loc', label: 'Location', type: 'select', allLabel: 'All locations',
            options: locations.data?.map((l) => ({ value: l.id, label: l.name })),
          },
          {
            key: 'status', id: 'emp-status', label: 'Status', type: 'select', allLabel: 'All statuses',
            options: EMPLOYEE_STATUSES.map((s) => ({ value: s, label: s.charAt(0).toUpperCase() + s.slice(1) })),
          },
        ]}
        values={filters.values}
        onChange={filters.set}
        onClear={filters.clear}
      />

      {error && <p role="alert" className="text-sm text-red-600">Could not load employees.</p>}

      <DataTable<Employee>
        columns={[
          { accessorKey: 'employeeCode', header: 'Code', enableSorting: true },
          {
            accessorKey: 'fullName',
            header: 'Name',
            cell: ({ row }) => (
              <Link className="text-primary underline" to={`/employees/${row.original.id}`}>
                {row.original.fullName}
              </Link>
            ),
          },
          { accessorKey: 'department', header: 'Department' },
          { accessorKey: 'location', header: 'Location', cell: ({ row }) => row.original.location ?? '—' },
          {
            accessorKey: 'status',
            header: 'Status',
            cell: ({ row }) => <StatusBadge kind="employeeStatus" value={row.original.status} />,
          },
        ]}
        data={data?.data ?? []}
        total={data?.total ?? 0}
        page={page}
        pageSize={pageSize}
        sort={sort}
        isLoading={isLoading}
        emptyMessage={filtered ? 'No employees match your search or filters.' : 'No employees yet.'}
        onPageChange={setPage}
        onPageSizeChange={(s) => {
          setPageSize(s);
          setPage(1);
        }}
        onSortChange={(s) => {
          setSort(s);
          setPage(1);
        }}
      />
    </div>
  );
}
