import type { ReactNode } from 'react';
import { LoadingState } from '@/components/LoadingState';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ApiError, apiGet } from '@/api/client';
import { usePermission } from '@/auth/AuthProvider';
import { DateText } from '@/components/DateText';
import { MoneyText } from '@/components/MoneyText';
import { StatusBadge } from '@/components/StatusBadge';
import { formatBytes } from '@/components/FileDropzone';
import { PURCHASES_KEY, documentDownloadUrl, type PurchaseDetail } from './api';

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs uppercase text-muted-foreground">{label}</dt>
      <dd className="text-sm whitespace-pre-wrap">{children || '—'}</dd>
    </div>
  );
}

export function PurchaseDetailPage() {
  const { id = '' } = useParams();
  const canViewDocs = usePermission('documents.view');
  const canViewAssets = usePermission('assets.view');
  const canViewVendor = usePermission('vendors.view');
  const purchase = useQuery({
    queryKey: [...PURCHASES_KEY, id],
    queryFn: ({ signal }) => apiGet<PurchaseDetail>(`/purchases/${id}`, undefined, signal),
  });

  if (purchase.isLoading) return <LoadingState />;
  if (purchase.error || !purchase.data) {
    const notFound = purchase.error instanceof ApiError && purchase.error.status === 404;
    return (
      <div role="alert" className="space-y-2">
        <p className="text-sm text-red-600">{notFound ? 'Purchase not found.' : 'Could not load the purchase.'}</p>
        <Link className="text-sm text-primary underline" to="/purchases">Back to purchases</Link>
      </div>
    );
  }
  const p = purchase.data;

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">
        Purchase {p.invoiceNumber ? p.invoiceNumber : <DateText value={p.purchaseDate} />}
      </h1>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 lg:grid-cols-3">
        <Detail label="Vendor">
          {canViewVendor ? (
            <Link className="text-primary underline" to={`/vendors/${p.vendorId}`}>{p.vendor}</Link>
          ) : (
            p.vendor
          )}
        </Detail>
        <Detail label="Purchase date"><DateText value={p.purchaseDate} /></Detail>
        <Detail label="Invoice number">{p.invoiceNumber}</Detail>
        <Detail label="PO number">{p.poNumber}</Detail>
        <Detail label="Quantity">{String(p.quantity)}</Detail>
        <Detail label="Subtotal"><MoneyText value={p.subtotal} currency={p.currency} /></Detail>
        <Detail label="Tax"><MoneyText value={p.taxAmount} currency={p.currency} /></Detail>
        <Detail label="Total"><MoneyText value={p.totalAmount} currency={p.currency} className="font-semibold" /></Detail>
        <div className="col-span-2 lg:col-span-3"><Detail label="Remarks">{p.remarks}</Detail></div>
      </dl>

      <section aria-labelledby="pur-items" className="space-y-2">
        <h2 id="pur-items" className="text-lg font-semibold">Assets</h2>
        {p.items.length === 0 ? (
          <p className="text-sm text-muted-foreground">No assets on this purchase.</p>
        ) : (
          <div className="overflow-x-auto rounded-md border">
            <table className="stack-table w-full text-sm">
              <thead className="bg-muted text-left">
                <tr>
                  <th scope="col" className="px-3 py-2">Asset tag</th>
                  <th scope="col" className="px-3 py-2">Name</th>
            <th scope="col" className="px-3 py-2">Brand</th>
            <th scope="col" className="px-3 py-2">Model</th>
            <th scope="col" className="px-3 py-2">Specifications</th>
                  <th scope="col" className="px-3 py-2">Serial number</th>
                  <th scope="col" className="px-3 py-2">Status</th>
                  <th scope="col" className="px-3 py-2">Unit cost</th>
                </tr>
              </thead>
              <tbody>
                {p.items.map((i) => (
                  <tr key={i.assetId} className="border-t">
                    <td data-label="Asset tag" className="px-3 py-2">
                      {canViewAssets ? (
                        <Link className="text-primary underline" to={`/assets/${i.assetId}`}>{i.assetTag}</Link>
                      ) : (
                        i.assetTag
                      )}
                    </td>
                    <td data-label="Name" className="px-3 py-2">{i.name}</td>
              <td data-label="Brand" className="px-3 py-2">{i.brand ?? '—'}</td>
              <td data-label="Model" className="px-3 py-2">{i.model ?? '—'}</td>
              <td data-label="Specifications" className="px-3 py-2 md:max-w-xs md:whitespace-pre-wrap">{i.specifications ?? '—'}</td>
                    <td data-label="Serial number" className="px-3 py-2">{i.serialNumber ?? '—'}</td>
                    <td data-label="Status" className="px-3 py-2"><StatusBadge kind="assetStatus" value={i.status as never} /></td>
                    <td data-label="Unit cost" className="px-3 py-2"><MoneyText value={i.unitPrice} currency={p.currency} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-labelledby="pur-docs" className="space-y-2">
        <h2 id="pur-docs" className="text-lg font-semibold">Documents</h2>
        {p.documents.length === 0 ? (
          <p className="text-sm text-muted-foreground">No documents attached.</p>
        ) : (
          <ul className="divide-y rounded-md border text-sm">
            {p.documents.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <span>
                  {d.title || d.fileName} <span className="text-muted-foreground">({d.docType}, {formatBytes(Number(d.sizeBytes))})</span>
                </span>
                {canViewDocs && (
                  <a className="text-primary underline" href={documentDownloadUrl(d.id)} download={d.fileName}>
                    Download<span className="sr-only"> {d.fileName}</span>
                  </a>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
