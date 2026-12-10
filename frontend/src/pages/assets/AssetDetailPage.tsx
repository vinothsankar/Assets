import { useState, type ReactNode } from 'react';
import { LoadingState } from '@/components/LoadingState';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ApiError, apiGet, type Paginated } from '@/api/client';
import { usePermission } from '@/auth/AuthProvider';
import { DateText } from '@/components/DateText';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { formatDate } from '@/lib/format';
import { AssignDialog } from '@/pages/lifecycle/AssignDialog';
import { ASSETS_KEY, type Asset, type AssetHistoryEvent } from './api';

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs uppercase text-muted-foreground">{label}</dt>
      <dd className="text-sm whitespace-pre-wrap">{children || '—'}</dd>
    </div>
  );
}

function Holder({ employeeId }: { employeeId: string | null }) {
  const canView = usePermission('employees.view');
  const emp = useQuery({
    queryKey: ['employees', employeeId],
    queryFn: ({ signal }) => apiGet<{ id: string; fullName: string }>(`/employees/${employeeId}`, undefined, signal),
    enabled: !!employeeId && canView,
  });
  if (!employeeId) return <span>Not assigned</span>;
  if (canView && emp.data) {
    return (
      <Link className="text-primary underline" to={`/employees/${employeeId}`}>
        {emp.data.fullName}
      </Link>
    );
  }
  return <span>{canView && emp.isLoading ? 'Loading…' : `Employee ${employeeId}`}</span>;
}

const HISTORY_STEP = 25;

function HistoryTimeline({ assetId }: { assetId: string }) {
  const [pageSize, setPageSize] = useState(HISTORY_STEP);
  const history = useQuery({
    queryKey: [...ASSETS_KEY, assetId, 'history', pageSize],
    queryFn: ({ signal }) =>
      apiGet<Paginated<AssetHistoryEvent>>(`/assets/${assetId}/history`, { page: 1, pageSize }, signal),
  });
  if (history.isLoading) return <LoadingState />;
  if (history.error) return <p role="alert" className="text-sm text-red-600">Could not load history.</p>;
  const { data, total } = history.data!;
  if (data.length === 0) return <p className="text-sm text-muted-foreground">No history yet.</p>;
  return (
    <div className="space-y-2">
      <ol className="space-y-3 border-l pl-4" aria-label="Asset history">
        {data.map((h) => (
          <li key={h.id} data-event={h.eventType}>
            <p className="text-sm font-medium">{h.summary}</p>
            <p className="text-xs text-muted-foreground">
              {formatDate(h.occurredAt)}
              {h.actor ? ` · ${h.actor}` : ''}
              {h.fromStatus || h.toStatus ? ` · ${h.fromStatus ?? '—'} → ${h.toStatus ?? '—'}` : ''}
            </p>
          </li>
        ))}
      </ol>
      {data.length < total && pageSize < 200 && (
        <Button variant="outline" size="sm" onClick={() => setPageSize((s) => Math.min(200, s + HISTORY_STEP))}>
          Load more
        </Button>
      )}
    </div>
  );
}

export function AssetDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const canUpdate = usePermission('assets.update');
  const canAssign = usePermission('assignments.create');
  const [assignOpen, setAssignOpen] = useState(false);
  const asset = useQuery({
    queryKey: [...ASSETS_KEY, id],
    queryFn: ({ signal }) => apiGet<Asset>(`/assets/${id}`, undefined, signal),
  });

  if (asset.isLoading) return <LoadingState />;
  if (asset.error || !asset.data) {
    const notFound = asset.error instanceof ApiError && asset.error.status === 404;
    return (
      <div role="alert" className="space-y-2">
        <p className="text-sm text-red-600">{notFound ? 'Asset not found.' : 'Could not load the asset.'}</p>
        <Link className="text-sm text-primary underline" to="/assets">Back to assets</Link>
      </div>
    );
  }
  const a = asset.data;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold">{a.assetTag}</h1>
          <span className="text-lg">{a.name}</span>
          <StatusBadge kind="assetStatus" value={a.status} />
          <StatusBadge kind="condition" value={a.condition} />
        </div>
        <div className="flex gap-2">
          {canAssign && a.status === 'available' && <Button onClick={() => setAssignOpen(true)}>Assign</Button>}
          {canUpdate && <Button variant="outline" onClick={() => navigate(`/assets/${a.id}/edit`)}>Edit</Button>}
        </div>
      </div>
      {canAssign && <AssignDialog open={assignOpen} onOpenChange={setAssignOpen} assetId={a.id} />}

      <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Detail label="Category">{a.category}</Detail>
        <Detail label="Brand">{a.brand}</Detail>
        <Detail label="Model">{a.model}</Detail>
        <Detail label="Serial number">{a.serialNumber}</Detail>
        <Detail label="Status reason">{a.statusReason}</Detail>
        <Detail label="Current holder"><Holder employeeId={a.assignedEmployeeId} /></Detail>
        <Detail label="Office location">{a.officeLocation}</Detail>
        <Detail label="Storage location">{a.storageLocation}</Detail>
        <Detail label="Warranty start"><DateText value={a.warrantyStart} /></Detail>
        <Detail label="Warranty expiry"><DateText value={a.warrantyExpiry} /></Detail>
        <div className="sm:col-span-2 lg:col-span-3"><Detail label="Specifications">{a.specifications}</Detail></div>
        <div className="sm:col-span-2 lg:col-span-3"><Detail label="Description">{a.description}</Detail></div>
        <div className="sm:col-span-2 lg:col-span-3"><Detail label="Remarks">{a.remarks}</Detail></div>
      </dl>

      <section aria-labelledby="asset-history" className="space-y-2">
        <h2 id="asset-history" className="text-lg font-semibold">History</h2>
        <HistoryTimeline assetId={a.id} />
      </section>
    </div>
  );
}
