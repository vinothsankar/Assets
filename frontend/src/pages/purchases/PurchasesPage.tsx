import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { apiGet, type Paginated } from '@/api/client';
import { usePermission } from '@/auth/AuthProvider';
import { DataTable, DEFAULT_PAGE_SIZE } from '@/components/DataTable';
import { DateText } from '@/components/DateText';
import { FilterBar, useFilterState } from '@/components/FilterBar';
import { MoneyText } from '@/components/MoneyText';
import { Button } from '@/components/ui/button';
import { useVendorOptions } from '@/pages/vendors/api';
import { PURCHASES_KEY, type Purchase } from './api';

export function PurchasesPage() {
  const navigate = useNavigate();
  const canManage = usePermission('purchases.manage');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [sort, setSort] = useState<{ id: string; desc: boolean } | null>(null);
  const vendors = useVendorOptions();

  const filters = useFilterState({ q: '', vendorId: '', from: '', to: '' }, () => setPage(1));
  const { q, vendorId, from, to } = filters.values;

  const { data, isLoading, error } = useQuery({
    queryKey: [...PURCHASES_KEY, 'list', { q, vendorId, from, to, page, pageSize, sort }],
    queryFn: ({ signal }) =>
      apiGet<Paginated<Purchase>>(
        '/purchases',
        {
          q,
          vendorId,
          from,
          to,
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
        <h1 className="text-2xl font-semibold">Purchases</h1>
        {canManage && <Button onClick={() => navigate('/purchases/new')}>Add purchase</Button>}
      </div>

      <FilterBar
        fields={[
          { key: 'q', id: 'pur-search', label: 'Search', type: 'search', placeholder: 'Invoice, PO or vendor' },
          {
            key: 'vendorId', id: 'pur-vendor', label: 'Vendor', type: 'select', allLabel: 'All vendors',
            options: vendors.data?.map((v) => ({ value: v.id, label: v.name })),
          },
          { key: 'from', id: 'pur-from', label: 'From', type: 'date' },
          { key: 'to', id: 'pur-to', label: 'To', type: 'date' },
        ]}
        values={filters.values}
        onChange={filters.set}
        onClear={filters.clear}
      />

      {error && <p role="alert" className="text-sm text-red-600">Could not load purchases.</p>}

      <DataTable<Purchase>
        columns={[
          {
            accessorKey: 'purchaseDate',
            header: 'Date',
            enableSorting: true,
            cell: ({ row }) => (
              <Link className="text-primary underline" to={`/purchases/${row.original.id}`}>
                <DateText value={row.original.purchaseDate} />
              </Link>
            ),
          },
          { accessorKey: 'vendor', header: 'Vendor', enableSorting: true },
          {
            accessorKey: 'invoiceNumber',
            header: 'Invoice',
            enableSorting: true,
            cell: ({ row }) => row.original.invoiceNumber ?? '—',
          },
          { accessorKey: 'quantity', header: 'Qty' },
          {
            accessorKey: 'totalAmount',
            header: 'Total',
            enableSorting: true,
            cell: ({ row }) => <MoneyText value={row.original.totalAmount} currency={row.original.currency} />,
          },
        ]}
        data={data?.data ?? []}
        total={data?.total ?? 0}
        page={page}
        pageSize={pageSize}
        sort={sort}
        isLoading={isLoading}
        emptyMessage={filtered ? 'No purchases match your search or filters.' : 'No purchases yet.'}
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
