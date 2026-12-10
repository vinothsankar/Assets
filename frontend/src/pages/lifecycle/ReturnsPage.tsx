import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { apiGet, type Paginated } from '@/api/client';
import { usePermission } from '@/auth/AuthProvider';
import { DataTable, DEFAULT_PAGE_SIZE } from '@/components/DataTable';
import { DateText } from '@/components/DateText';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { ReturnDialog } from './ReturnDialog';
import { RETURNS_KEY, RETURN_CONDITIONS, condLabel, returnReceiptUrl, type ReturnRow } from './api';
import { ReceiptLink, control } from './shared';

export function ReturnsPage() {
  const canCreate = usePermission('returns.create');
  const [condition, setCondition] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [dialogOpen, setDialogOpen] = useState(false);

  const { data, isLoading, error } = useQuery({
    queryKey: [...RETURNS_KEY, 'list', { condition, from, to, search, page, pageSize }],
    queryFn: ({ signal }) =>
      apiGet<Paginated<ReturnRow>>('/returns', { condition, from, to, q: search.trim(), page, pageSize }, signal),
  });

  const reset = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setPage(1);
  };
  const filtered = !!(condition || from || to || search.trim());

  const columns = useMemo<ColumnDef<ReturnRow, any>[]>(
    () => [
      {
        accessorKey: 'assetTag',
        header: 'Asset',
        enableSorting: false,
        cell: ({ row: { original: r } }) => (
          <Link className="text-primary underline" to={`/assets/${r.assetId}`}>{r.assetTag}</Link>
        ),
      },
      { accessorKey: 'assetName', header: 'Name', enableSorting: false },
      {
        accessorKey: 'employeeName',
        header: 'Employee',
        enableSorting: false,
        cell: ({ row: { original: r } }) => (
          <Link className="text-primary underline" to={`/employees/${r.employeeId}`}>{r.employeeName}</Link>
        ),
      },
      {
        accessorKey: 'returnedOn',
        header: 'Returned',
        enableSorting: false,
        cell: ({ row: { original: r } }) => <DateText value={r.returnedOn} />,
      },
      {
        accessorKey: 'conditionAtReturn',
        header: 'Condition',
        enableSorting: false,
        cell: ({ row: { original: r } }) => condLabel(r.conditionAtReturn),
      },
      {
        accessorKey: 'resultingStatus',
        header: 'Asset status',
        enableSorting: false,
        cell: ({ row: { original: r } }) => <StatusBadge kind="assetStatus" value={r.resultingStatus} />,
      },
      {
        id: 'receipt',
        header: () => <span className="sr-only">Receipt</span>,
        enableSorting: false,
        cell: ({ row: { original: r } }) => <ReceiptLink href={returnReceiptUrl(r.id)} label={`Receipt ${r.assetTag}`} />,
      },
    ],
    [],
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Asset Returns</h1>
        {canCreate && <Button onClick={() => setDialogOpen(true)}>Record return</Button>}
      </div>

      <div className="flex flex-wrap items-end gap-3" role="search">
        <div>
          <label htmlFor="ret-f-search" className="block text-sm font-medium">Search</label>
          <input
            id="ret-f-search"
            type="search"
            className={control}
            placeholder="Asset tag or employee"
            value={search}
            onChange={(e) => reset(setSearch)(e.target.value)}
          />
        </div>
        <div>
          <label htmlFor="ret-f-condition" className="block text-sm font-medium">Condition</label>
          <select id="ret-f-condition" className={control} value={condition} onChange={(e) => reset(setCondition)(e.target.value)}>
            <option value="">All</option>
            {RETURN_CONDITIONS.map((c) => (
              <option key={c} value={c}>{condLabel(c)}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="ret-f-from" className="block text-sm font-medium">From</label>
          <input id="ret-f-from" type="date" className={control} value={from} onChange={(e) => reset(setFrom)(e.target.value)} />
        </div>
        <div>
          <label htmlFor="ret-f-to" className="block text-sm font-medium">To</label>
          <input id="ret-f-to" type="date" className={control} value={to} onChange={(e) => reset(setTo)(e.target.value)} />
        </div>
        {filtered && (
          <Button
            variant="outline"
            onClick={() => {
              setCondition('');
              setFrom('');
              setTo('');
              setSearch('');
              setPage(1);
            }}
          >
            Clear filters
          </Button>
        )}
      </div>

      {error && <p role="alert" className="text-sm text-red-600">Could not load returns.</p>}

      <DataTable
        columns={columns}
        data={error ? [] : (data?.data ?? [])}
        total={error ? 0 : (data?.total ?? 0)}
        page={page}
        pageSize={pageSize}
        isLoading={isLoading}
        emptyMessage={filtered ? 'No returns match your filters.' : 'No returns yet.'}
        onPageChange={setPage}
        onPageSizeChange={(s) => {
          setPageSize(s);
          setPage(1);
        }}
      />

      {canCreate && <ReturnDialog open={dialogOpen} onOpenChange={setDialogOpen} />}
    </div>
  );
}
