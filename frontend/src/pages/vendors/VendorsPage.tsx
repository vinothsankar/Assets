import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { apiGet, type Paginated } from '@/api/client';
import { usePermission } from '@/auth/AuthProvider';
import { DataTable, DEFAULT_PAGE_SIZE } from '@/components/DataTable';
import { FilterBar, useFilterState } from '@/components/FilterBar';
import { Button } from '@/components/ui/button';
import { VENDORS_KEY, type Vendor } from './api';

export function VendorsPage() {
  const navigate = useNavigate();
  const canManage = usePermission('vendors.manage');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [sort, setSort] = useState<{ id: string; desc: boolean } | null>(null);

  const filters = useFilterState({ q: '', isActive: '' }, () => setPage(1));
  const { q, isActive } = filters.values;

  const { data, isLoading, error } = useQuery({
    queryKey: [...VENDORS_KEY, 'list', { q, isActive, page, pageSize, sort }],
    queryFn: ({ signal }) =>
      apiGet<Paginated<Vendor>>(
        '/vendors',
        {
          q,
          isActive,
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
        <h1 className="text-2xl font-semibold">Vendors</h1>
        {canManage && <Button onClick={() => navigate('/vendors/new')}>Add vendor</Button>}
      </div>

      <FilterBar
        fields={[
          { key: 'q', id: 'ven-search', label: 'Search', type: 'search', placeholder: 'Name or contact person' },
          {
            key: 'isActive', id: 'ven-active', label: 'Status', type: 'select', allLabel: 'All vendors',
            options: [{ value: 'true', label: 'Active' }, { value: 'false', label: 'Inactive' }],
          },
        ]}
        values={filters.values}
        onChange={filters.set}
        onClear={filters.clear}
      />

      {error && <p role="alert" className="text-sm text-red-600">Could not load vendors.</p>}

      <DataTable<Vendor>
        columns={[
          {
            accessorKey: 'name',
            header: 'Name',
            enableSorting: true,
            cell: ({ row }) => (
              <Link className="text-primary underline" to={`/vendors/${row.original.id}`}>
                {row.original.name}
              </Link>
            ),
          },
          {
            accessorKey: 'contactPerson',
            header: 'Contact person',
            enableSorting: true,
            cell: ({ row }) => row.original.contactPerson ?? '—',
          },
          { accessorKey: 'phone', header: 'Phone', cell: ({ row }) => row.original.phone ?? '—' },
          { accessorKey: 'gstNumber', header: 'GST', cell: ({ row }) => row.original.gstNumber ?? '—' },
          {
            accessorKey: 'isActive',
            header: 'Status',
            cell: ({ row }) => (row.original.isActive ? 'Active' : 'Inactive'),
          },
        ]}
        data={data?.data ?? []}
        total={data?.total ?? 0}
        page={page}
        pageSize={pageSize}
        sort={sort}
        isLoading={isLoading}
        emptyMessage={filtered ? 'No vendors match your search or filters.' : 'No vendors yet.'}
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
