import { useState, type ReactNode } from 'react';
import { LoadingState } from '@/components/LoadingState';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ApiError, apiGet, type Paginated } from '@/api/client';
import { usePermission } from '@/auth/AuthProvider';
import { DataTable, DEFAULT_PAGE_SIZE } from '@/components/DataTable';
import { DateText } from '@/components/DateText';
import { MoneyText } from '@/components/MoneyText';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { VENDORS_KEY, fetchVendorSpend, type Vendor, type VendorAsset } from './api';

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs uppercase text-muted-foreground">{label}</dt>
      <dd className="text-sm whitespace-pre-wrap">{children || '—'}</dd>
    </div>
  );
}

function SpendSection({ vendorId }: { vendorId: string }) {
  const spend = useQuery({
    queryKey: [...VENDORS_KEY, vendorId, 'spend'],
    queryFn: ({ signal }) => fetchVendorSpend(vendorId, signal),
  });
  return (
    <section aria-labelledby="ven-spend" className="space-y-2">
      <h2 id="ven-spend" className="text-lg font-semibold">Spend</h2>
      {spend.isLoading ? (
        <LoadingState />
      ) : spend.error ? (
        <p role="alert" className="text-sm text-red-600">Could not load spend.</p>
      ) : spend.data!.length === 0 || spend.data!.every((s) => s.purchaseCount === 0) ? (
        <p className="text-sm text-muted-foreground">No purchases yet.</p>
      ) : (
        <ul className="space-y-1 text-sm">
          {spend.data!
            .filter((s) => s.purchaseCount > 0)
            .map((s) => (
              <li key={s.currency}>
                <MoneyText value={s.totalSpend} currency={s.currency} className="font-semibold" /> across{' '}
                {s.purchaseCount} {s.purchaseCount === 1 ? 'purchase' : 'purchases'}
              </li>
            ))}
        </ul>
      )}
    </section>
  );
}

function AssetsSection({ vendorId }: { vendorId: string }) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const assets = useQuery({
    queryKey: [...VENDORS_KEY, vendorId, 'assets', { page, pageSize }],
    queryFn: ({ signal }) =>
      apiGet<Paginated<VendorAsset>>(`/vendors/${vendorId}/assets`, { page, pageSize }, signal),
  });
  return (
    <section aria-labelledby="ven-assets" className="space-y-2">
      <h2 id="ven-assets" className="text-lg font-semibold">Assets purchased</h2>
      {assets.error && <p role="alert" className="text-sm text-red-600">Could not load assets.</p>}
      <DataTable<VendorAsset>
        columns={[
          {
            accessorKey: 'assetTag',
            header: 'Asset tag',
            cell: ({ row }) => (
              <Link className="text-primary underline" to={`/assets/${row.original.id}`}>
                {row.original.assetTag}
              </Link>
            ),
          },
          { accessorKey: 'name', header: 'Name' },
          {
            accessorKey: 'status',
            header: 'Status',
            cell: ({ row }) => <StatusBadge kind="assetStatus" value={row.original.status as never} />,
          },
          {
            accessorKey: 'purchaseDate',
            header: 'Purchased',
            cell: ({ row }) => <DateText value={row.original.purchaseDate} />,
          },
          {
            accessorKey: 'unitPrice',
            header: 'Unit cost',
            cell: ({ row }) => <MoneyText value={row.original.unitPrice} currency={row.original.currency} />,
          },
        ]}
        data={assets.data?.data ?? []}
        total={assets.data?.total ?? 0}
        page={page}
        pageSize={pageSize}
        isLoading={assets.isLoading}
        emptyMessage="No assets purchased from this vendor."
        onPageChange={setPage}
        onPageSizeChange={(s) => {
          setPageSize(s);
          setPage(1);
        }}
      />
    </section>
  );
}

export function VendorDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const canManage = usePermission('vendors.manage');
  const vendor = useQuery({
    queryKey: [...VENDORS_KEY, id],
    queryFn: ({ signal }) => apiGet<Vendor>(`/vendors/${id}`, undefined, signal),
  });

  if (vendor.isLoading) return <LoadingState />;
  if (vendor.error || !vendor.data) {
    const notFound = vendor.error instanceof ApiError && vendor.error.status === 404;
    return (
      <div role="alert" className="space-y-2">
        <p className="text-sm text-red-600">{notFound ? 'Vendor not found.' : 'Could not load the vendor.'}</p>
        <Link className="text-sm text-primary underline" to="/vendors">Back to vendors</Link>
      </div>
    );
  }
  const v = vendor.data;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <h1 className="text-2xl font-semibold">{v.name}</h1>
          <span className="text-sm">{v.isActive ? 'Active' : 'Inactive'}</span>
        </div>
        {canManage && <Button variant="outline" onClick={() => navigate(`/vendors/${v.id}/edit`)}>Edit</Button>}
      </div>

      <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Detail label="Contact person">{v.contactPerson}</Detail>
        <Detail label="Email">{v.email}</Detail>
        <Detail label="Phone">{v.phone}</Detail>
        <Detail label="GST number">{v.gstNumber}</Detail>
        <Detail label="Website">{v.website}</Detail>
        <Detail label="Address">{v.address}</Detail>
        <div className="sm:col-span-2 lg:col-span-3"><Detail label="Remarks">{v.remarks}</Detail></div>
      </dl>

      <SpendSection vendorId={v.id} />
      <AssetsSection vendorId={v.id} />
    </div>
  );
}
