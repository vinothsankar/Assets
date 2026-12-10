import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { ApiError, apiGet, type Paginated } from '@/api/client';
import { usePermission } from '@/auth/AuthProvider';
import { DataTable, DEFAULT_PAGE_SIZE } from '@/components/DataTable';
import { DateText } from '@/components/DateText';
import { FilterBar, useFilterState } from '@/components/FilterBar';
import { Button } from '@/components/ui/button';
import { AssignDialog } from './AssignDialog';
import { ReassignDialog } from './ReassignDialog';
import { ReturnDialog } from './ReturnDialog';
import {
  ASSIGNMENTS_KEY,
  assignmentReceiptUrl,
  condLabel,
  useActiveEmployeeOptions,
  type AssignmentLite,
  type AssignmentRow,
} from './api';
import { ReceiptLink } from './shared';

const toLite = (a: AssignmentRow): AssignmentLite => ({
  id: a.id,
  assetId: a.assetId,
  assetTag: a.assetTag,
  assetName: a.assetName,
  employeeId: a.employeeId,
  employeeName: a.employeeName,
});

export function AssignmentsPage() {
  const canCreate = usePermission('assignments.create');
  const canReturn = usePermission('returns.create');
  const canReassign = usePermission('reassignments.create');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [newOpen, setNewOpen] = useState(false);
  const [returning, setReturning] = useState<AssignmentLite | null>(null);
  const [reassigning, setReassigning] = useState<AssignmentLite | null>(null);

  const filters = useFilterState(
    { employeeId: '', status: '', from: '', to: '', assetTag: '' },
    () => setPage(1),
  );
  const { employeeId, status, from, to, assetTag } = filters.values;
  const employees = useActiveEmployeeOptions(true);

  const { data, isLoading, error } = useQuery({
    queryKey: [...ASSIGNMENTS_KEY, 'list', { employeeId, status, from, to, assetTag, page, pageSize }],
    queryFn: ({ signal }) =>
      apiGet<Paginated<AssignmentRow>>(
        '/assignments',
        { employeeId, status, from, to, assetTag, page, pageSize },
        signal,
      ),
  });

  const filtered = filters.active;

  const columns = useMemo<ColumnDef<AssignmentRow, any>[]>(
    () => [
      {
        accessorKey: 'assetTag',
        header: 'Asset',
        enableSorting: false,
        cell: ({ row: { original: a } }) => (
          <Link className="text-primary underline" to={`/assets/${a.assetId}`}>{a.assetTag}</Link>
        ),
      },
      { accessorKey: 'assetName', header: 'Name', enableSorting: false },
      {
        accessorKey: 'employeeName',
        header: 'Employee',
        enableSorting: false,
        cell: ({ row: { original: a } }) => (
          <Link className="text-primary underline" to={`/employees/${a.employeeId}`}>{a.employeeName}</Link>
        ),
      },
      {
        accessorKey: 'assignmentDate',
        header: 'Assigned',
        enableSorting: false,
        cell: ({ row: { original: a } }) => <DateText value={a.assignmentDate} />,
      },
      {
        accessorKey: 'conditionAtAssignment',
        header: 'Condition',
        enableSorting: false,
        cell: ({ row: { original: a } }) => (a.conditionAtAssignment ? condLabel(a.conditionAtAssignment) : '—'),
      },
      {
        id: 'status',
        header: 'Status',
        enableSorting: false,
        cell: ({ row: { original: a } }) =>
          a.status === 'open' ? (a.exitFlag === 'return_pending' ? 'Open (return pending)' : 'Open') : 'Returned',
      },
      {
        id: 'actions',
        header: () => <span className="sr-only">Actions</span>,
        enableSorting: false,
        cell: ({ row: { original: a } }) => (
          <div className="flex flex-wrap gap-2">
            <ReceiptLink href={assignmentReceiptUrl(a.id)} label={`Receipt ${a.assetTag}`} />
            {a.status === 'open' && canReturn && (
              <Button size="sm" variant="outline" aria-label={`Return ${a.assetTag}`} onClick={() => setReturning(toLite(a))}>
                Return
              </Button>
            )}
            {a.status === 'open' && canReassign && (
              <Button size="sm" variant="outline" aria-label={`Reassign ${a.assetTag}`} onClick={() => setReassigning(toLite(a))}>
                Reassign
              </Button>
            )}
          </div>
        ),
      },
    ],
    [canReturn, canReassign],
  );

  const notFoundTag = error instanceof ApiError && error.code === 'ASSET_NOT_FOUND';

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Asset Assignments</h1>
        {canCreate && <Button onClick={() => setNewOpen(true)}>New assignment</Button>}
      </div>

      <FilterBar
        fields={[
          {
            key: 'employeeId', id: 'asg-f-employee', label: 'Employee', type: 'select', allLabel: 'All employees',
            options: employees.data?.map((m) => ({ value: m.id, label: m.fullName })),
          },
          {
            key: 'status', id: 'asg-f-status', label: 'Status', type: 'select', allLabel: 'All',
            options: [{ value: 'open', label: 'Open' }, { value: 'closed', label: 'Returned' }],
          },
          { key: 'from', id: 'asg-f-from', label: 'From', type: 'date' },
          { key: 'to', id: 'asg-f-to', label: 'To', type: 'date' },
          { key: 'assetTag', id: 'asg-f-tag', label: 'Asset tag', type: 'search', submit: true },
        ]}
        values={filters.values}
        onChange={filters.set}
        onClear={filters.clear}
      />

      {notFoundTag ? (
        <p role="alert" className="text-sm text-red-600">No asset with that tag exists.</p>
      ) : error ? (
        <p role="alert" className="text-sm text-red-600">Could not load assignments.</p>
      ) : null}

      <DataTable
        columns={columns}
        data={error ? [] : (data?.data ?? [])}
        total={error ? 0 : (data?.total ?? 0)}
        page={page}
        pageSize={pageSize}
        isLoading={isLoading}
        emptyMessage={filtered ? 'No assignments match your filters.' : 'No assignments yet.'}
        onPageChange={setPage}
        onPageSizeChange={(s) => {
          setPageSize(s);
          setPage(1);
        }}
      />

      {canCreate && <AssignDialog open={newOpen} onOpenChange={setNewOpen} />}
      {canReturn && (
        <ReturnDialog open={!!returning} onOpenChange={(o) => !o && setReturning(null)} assignment={returning} />
      )}
      {canReassign && <ReassignDialog assignment={reassigning} onOpenChange={(o) => !o && setReassigning(null)} />}
    </div>
  );
}
