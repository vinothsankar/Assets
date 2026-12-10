import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { apiGet, type Paginated } from '@/api/client';
import { usePermission } from '@/auth/AuthProvider';
import { DataTable, DEFAULT_PAGE_SIZE } from '@/components/DataTable';
import { DateText } from '@/components/DateText';
import { FilterBar, useFilterState } from '@/components/FilterBar';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { useVendorOptions } from '@/pages/vendors/api';
import {
  ASSETS_KEY,
  ASSET_STATUSES,
  useAssetCategories,
  useAssetLocations,
  type Asset,
} from './api';

export function AssetsPage() {
  const navigate = useNavigate();
  const canCreate = usePermission('assets.create');
  const canImport = usePermission('assets.import');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [sort, setSort] = useState<{ id: string; desc: boolean } | null>(null);

  const filters = useFilterState(
    { q: '', categoryId: '', locationId: '', status: '', vendorId: '', purchaseFrom: '', purchaseTo: '' },
    () => setPage(1),
  );
  const { q, categoryId, locationId, status, vendorId, purchaseFrom, purchaseTo } = filters.values;
  const vendors = useVendorOptions();
  const categories = useAssetCategories();
  const locations = useAssetLocations();

  const { data, isLoading, error } = useQuery({
    queryKey: [...ASSETS_KEY, 'list', { q, categoryId, locationId, status, vendorId, purchaseFrom, purchaseTo, page, pageSize, sort }],
    queryFn: ({ signal }) =>
      apiGet<Paginated<Asset>>(
        '/assets',
        {
          q,
          categoryId,
          locationId,
          status,
          vendorId,
          purchaseFrom,
          purchaseTo,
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
        <h1 className="text-2xl font-semibold">Assets</h1>
        <div className="flex gap-2">
          {canImport && <Button variant="outline" onClick={() => navigate('/assets/import')}>Import assets</Button>}
          {canCreate && <Button onClick={() => navigate('/assets/new')}>Add asset</Button>}
        </div>
      </div>

      <FilterBar
        fields={[
          { key: 'q', id: 'asset-search', label: 'Search', type: 'search', placeholder: 'Tag, serial, brand or model' },
          {
            key: 'categoryId', id: 'asset-cat', label: 'Category', type: 'select', allLabel: 'All categories',
            options: categories.data?.map((c) => ({ value: c.id, label: c.name })),
          },
          {
            key: 'status', id: 'asset-status', label: 'Status', type: 'select', allLabel: 'All statuses',
            options: ASSET_STATUSES.map((s) => ({
              value: s,
              label: s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' '),
            })),
          },
          {
            key: 'locationId', id: 'asset-loc', label: 'Location', type: 'select', allLabel: 'All locations',
            options: locations.data?.map((l) => ({ value: l.id, label: l.name })),
          },
          {
            key: 'vendorId', id: 'asset-vendor', label: 'Vendor', type: 'select', allLabel: 'All vendors',
            options: vendors.data?.map((v) => ({ value: v.id, label: v.name })),
          },
          { key: 'purchaseFrom', id: 'asset-pfrom', label: 'Purchased from', type: 'date' },
          { key: 'purchaseTo', id: 'asset-pto', label: 'Purchased to', type: 'date' },
        ]}
        values={filters.values}
        onChange={filters.set}
        onClear={filters.clear}
      />

      {error && <p role="alert" className="text-sm text-red-600">Could not load assets.</p>}

      <DataTable<Asset>
        columns={[
          {
            accessorKey: 'assetTag',
            header: 'Asset tag',
            enableSorting: true,
            cell: ({ row }) => (
              <Link className="text-primary underline" to={`/assets/${row.original.id}`}>
                {row.original.assetTag}
              </Link>
            ),
          },
          { accessorKey: 'name', header: 'Name', enableSorting: true },
          {
            accessorKey: 'model',
            header: 'Model',
            enableSorting: true,
            cell: ({ row }) => row.original.model ?? '—',
          },
          {
            id: 'specifications',
            header: 'Specifications',
            cell: ({ row }) => (
              <span className="line-clamp-2 max-w-xs whitespace-pre-wrap" title={row.original.specifications ?? undefined}>
                {row.original.specifications ?? '—'}
              </span>
            ),
          },
          { accessorKey: 'category', header: 'Category', enableSorting: true },
          {
            accessorKey: 'serialNumber',
            header: 'Serial number',
            enableSorting: true,
            cell: ({ row }) => row.original.serialNumber ?? '—',
          },
          {
            id: 'location',
            header: 'Location',
            cell: ({ row }) => row.original.storageLocation ?? row.original.officeLocation ?? '—',
          },
          {
            accessorKey: 'condition',
            header: 'Condition',
            enableSorting: true,
            cell: ({ row }) => <StatusBadge kind="condition" value={row.original.condition} />,
          },
          {
            accessorKey: 'status',
            header: 'Status',
            enableSorting: true,
            cell: ({ row }) => <StatusBadge kind="assetStatus" value={row.original.status} />,
          },
          {
            accessorKey: 'warrantyExpiry',
            header: 'Warranty expiry',
            enableSorting: true,
            cell: ({ row }) => <DateText value={row.original.warrantyExpiry} />,
          },
        ]}
        data={data?.data ?? []}
        total={data?.total ?? 0}
        page={page}
        pageSize={pageSize}
        sort={sort}
        isLoading={isLoading}
        emptyMessage={filtered ? 'No assets match your search or filters.' : 'No assets yet.'}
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
