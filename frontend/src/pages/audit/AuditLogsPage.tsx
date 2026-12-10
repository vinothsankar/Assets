import { useState } from 'react';
import { LoadingState } from '@/components/LoadingState';
import { usePermission } from '@/auth/AuthProvider';
import { DataTable, DEFAULT_PAGE_SIZE } from '@/components/DataTable';
import { Button } from '@/components/ui/button';
import {
  diffValues,
  downloadAudit,
  useAuditEntry,
  useAuditList,
  validateAuditFilters,
  type AuditFilterValues,
  type AuditSummary,
  type DiffKind,
} from './api';

const control = 'h-9 rounded-md border bg-background px-3 text-sm';

const fmt = (v: unknown) => (v === undefined ? '—' : typeof v === 'string' ? v : JSON.stringify(v));

const KIND_STYLE: Record<DiffKind, string> = {
  added: 'bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-100',
  removed: 'bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-100',
  changed: 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-100',
  unchanged: '',
};

export function DiffView({ previous, next }: { previous: unknown; next: unknown }) {
  const rows = diffValues(previous, next);
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">No values recorded for this entry.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm" aria-label="Value diff">
        <thead>
          <tr className="text-left">
            <th className="p-2">Field</th>
            <th className="p-2">Change</th>
            <th className="p-2">Previous</th>
            <th className="p-2">New</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.path} data-kind={r.kind} className={KIND_STYLE[r.kind]}>
              <td className="p-2 font-mono">{r.path}</td>
              <td className="p-2 capitalize">{r.kind}</td>
              <td className="break-all p-2">{r.kind === 'added' ? '—' : fmt(r.previous)}</td>
              <td className="break-all p-2">{r.kind === 'removed' ? '—' : fmt(r.next)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function EntryDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useAuditEntry(id);
  const e = q.data;
  return (
    <section aria-label="Audit entry detail" className="space-y-3 rounded-md border p-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">Audit entry {id}</h2>
        <Button variant="outline" onClick={onClose}>Close</Button>
      </div>
      {q.isLoading && <LoadingState label="Loading entry" />}
      {q.error && (
        <p role="alert" className="text-sm text-red-600">
          {(q.error as Error).message || 'Could not load the audit entry.'}
        </p>
      )}
      {e && (
        <>
          <dl className="grid grid-cols-2 gap-2 text-sm md:grid-cols-4">
            <div><dt className="font-medium">Time (UTC)</dt><dd>{e.occurredAt}</dd></div>
            <div><dt className="font-medium">User</dt><dd>{e.userEmail ?? '—'}</dd></div>
            <div><dt className="font-medium">Action</dt><dd>{e.action}</dd></div>
            <div><dt className="font-medium">Record</dt><dd>{e.recordType} {e.recordId ?? ''}</dd></div>
            <div><dt className="font-medium">Remarks</dt><dd>{e.remarks ?? '—'}</dd></div>
            <div><dt className="font-medium">IP</dt><dd>{e.ip ?? '—'}</dd></div>
          </dl>
          <DiffView previous={e.previousValue} next={e.newValue} />
        </>
      )}
    </section>
  );
}

export function AuditLogsPage() {
  const canExport = usePermission('audit.export');
  const [draft, setDraft] = useState<AuditFilterValues>({});
  const [applied, setApplied] = useState<AuditFilterValues>({});
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [formError, setFormError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  const list = useAuditList(applied, page, pageSize);
  const hasFilters = Object.values(applied).some(Boolean);
  const set = (k: keyof AuditFilterValues) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setDraft((d) => ({ ...d, [k]: e.target.value }));

  function apply(e: React.FormEvent) {
    e.preventDefault();
    const err = validateAuditFilters(draft);
    setFormError(err);
    if (err) return;
    setApplied({ ...draft });
    setPage(1);
  }

  function reset() {
    setDraft({});
    setApplied({});
    setFormError(null);
    setPage(1);
  }

  async function onExport() {
    setExporting(true);
    setExportError(null);
    try {
      await downloadAudit(applied);
    } catch (e) {
      setExportError((e as Error).message);
    } finally {
      setExporting(false);
    }
  }

  const columns = [
    { id: 'occurredAt', header: 'Time (UTC)', cell: ({ row }: { row: { original: AuditSummary } }) => row.original.occurredAt },
    { id: 'userEmail', header: 'User', cell: ({ row }: { row: { original: AuditSummary } }) => row.original.userEmail ?? '—' },
    { id: 'action', header: 'Action', cell: ({ row }: { row: { original: AuditSummary } }) => row.original.action },
    { id: 'recordType', header: 'Record type', cell: ({ row }: { row: { original: AuditSummary } }) => row.original.recordType },
    { id: 'recordId', header: 'Record ID', cell: ({ row }: { row: { original: AuditSummary } }) => row.original.recordId ?? '—' },
    {
      id: 'view',
      header: '',
      cell: ({ row }: { row: { original: AuditSummary } }) => (
        <Button variant="outline" size="sm" onClick={() => setSelected(row.original.id)}>
          View
        </Button>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Audit Logs</h1>
        {canExport && (
          <Button onClick={onExport} disabled={exporting}>
            {exporting ? 'Exporting…' : 'Export to Excel'}
          </Button>
        )}
      </div>

      <form onSubmit={apply} className="flex flex-wrap items-end gap-3" aria-label="Audit log filters">
        <div>
          <label htmlFor="al-user" className="block text-sm font-medium">User</label>
          <input id="al-user" className={`${control} w-48`} value={draft.user ?? ''} onChange={set('user')} />
        </div>
        <div>
          <label htmlFor="al-action" className="block text-sm font-medium">Action</label>
          <input id="al-action" className={`${control} w-48`} value={draft.action ?? ''} onChange={set('action')} />
        </div>
        <div>
          <label htmlFor="al-type" className="block text-sm font-medium">Record type</label>
          <input id="al-type" className={`${control} w-48`} value={draft.recordType ?? ''} onChange={set('recordType')} />
        </div>
        <div>
          <label htmlFor="al-from" className="block text-sm font-medium">From</label>
          <input id="al-from" type="date" className={control} value={draft.from ?? ''} onChange={set('from')} />
        </div>
        <div>
          <label htmlFor="al-to" className="block text-sm font-medium">To</label>
          <input id="al-to" type="date" className={control} value={draft.to ?? ''} onChange={set('to')} />
        </div>
        <Button type="submit">Apply filters</Button>
        {(hasFilters || Object.values(draft).some(Boolean)) && (
          <Button type="button" variant="outline" onClick={reset}>Clear filters</Button>
        )}
      </form>
      {formError && <p role="alert" className="text-sm text-red-600">{formError}</p>}
      {exportError && <p role="alert" className="text-sm text-red-600">{exportError}</p>}
      {list.error && (
        <p role="alert" className="text-sm text-red-600">
          {(list.error as Error).message || 'Could not load audit entries.'}
        </p>
      )}

      {selected && <EntryDetail key={selected} id={selected} onClose={() => setSelected(null)} />}

      <DataTable<AuditSummary>
        columns={columns}
        data={list.data?.data ?? []}
        total={list.data?.total ?? 0}
        page={page}
        pageSize={pageSize}
        isLoading={list.isLoading}
        emptyMessage={hasFilters ? 'No audit entries match the selected filters.' : 'No audit entries yet.'}
        onPageChange={setPage}
        onPageSizeChange={(s) => {
          setPageSize(s);
          setPage(1);
        }}
      />
    </div>
  );
}
