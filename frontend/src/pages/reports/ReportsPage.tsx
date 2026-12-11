import { useState } from 'react';
import { LoadingState } from '@/components/LoadingState';
import { usePermission } from '@/auth/AuthProvider';
import { DataTable, DEFAULT_PAGE_SIZE } from '@/components/DataTable';
import { Button } from '@/components/ui/button';
import {
  downloadReport,
  fieldSpec,
  filtersFor,
  useLookupOptions,
  useReportList,
  useReportPreview,
  validateFilters,
  type FilterField,
  type ReportFilters,
  type ReportSummary,
} from './api';

const control = 'h-10 w-full rounded-md border bg-background px-3 text-sm sm:h-9 sm:w-auto';

function FilterInput({
  reportKey,
  field,
  value,
  onChange,
}: {
  reportKey: string;
  field: FilterField;
  value: string;
  onChange: (v: string) => void;
}) {
  const spec = fieldSpec(reportKey, field);
  const lookup = useLookupOptions(spec.lookup);
  const id = `rpt-${field}`;
  const options = spec.options ?? lookup.data ?? [];
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium">{spec.label}</label>
      {spec.kind === 'select' ? (
        <select id={id} className={`${control} sm:w-48`} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">All</option>
          {options.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
      ) : (
        <input
          id={id}
          className={`${control} sm:w-48`}
          type={spec.kind === 'date' ? 'date' : spec.kind === 'number' ? 'number' : 'text'}
          min={spec.min}
          max={spec.max}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </div>
  );
}

function cellText(v: unknown): string {
  if (v === null || v === undefined || v === '') return '—';
  return String(v);
}

function ReportView({ report, canExport }: { report: ReportSummary; canExport: boolean }) {
  const fields = filtersFor(report.key);
  const [draft, setDraft] = useState<ReportFilters>({});
  const [applied, setApplied] = useState<ReportFilters>({});
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [formError, setFormError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const preview = useReportPreview(report.key, applied, page, pageSize);
  const hasFilters = Object.values(applied).some(Boolean);

  const clean = (f: ReportFilters): ReportFilters =>
    Object.fromEntries(Object.entries(f).filter(([, v]) => v)) as ReportFilters;

  function apply(e: React.FormEvent) {
    e.preventDefault();
    const err = validateFilters(draft);
    setFormError(err);
    if (err) return;
    setApplied(clean(draft));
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
      await downloadReport(report.key, applied);
    } catch (e) {
      setExportError((e as Error).message);
    } finally {
      setExporting(false);
    }
  }

  const total = preview.data?.total ?? 0;
  const columns = (preview.data?.columns ?? report.columns).map((c) => ({
    id: c.key,
    header: c.header,
    cell: ({ row }: { row: { original: Record<string, unknown> } }) => cellText(row.original[c.key]),
  }));

  return (
    <section aria-label={report.title} className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-semibold">{report.title}</h2>
        {canExport && (
          <Button onClick={onExport} disabled={exporting}>
            {exporting ? 'Exporting…' : 'Export to Excel'}
          </Button>
        )}
      </div>

      <form onSubmit={apply} className="filter-row" aria-label="Report filters">
        {fields.map((f) => (
          <FilterInput
            key={f}
            reportKey={report.key}
            field={f}
            value={draft[f] ?? ''}
            onChange={(v) => setDraft((d) => ({ ...d, [f]: v }))}
          />
        ))}
        <Button type="submit">Apply filters</Button>
        {(hasFilters || Object.values(draft).some(Boolean)) && (
          <Button type="button" variant="outline" onClick={reset}>Clear filters</Button>
        )}
      </form>
      {formError && <p role="alert" className="text-sm text-red-600">{formError}</p>}
      {exportError && <p role="alert" className="text-sm text-red-600">{exportError}</p>}
      {preview.error && (
        <p role="alert" className="text-sm text-red-600">
          {(preview.error as Error).message || 'Could not load the report preview.'}
        </p>
      )}

      <DataTable<Record<string, unknown>>
        columns={columns}
        data={preview.data?.data ?? []}
        total={total}
        page={page}
        pageSize={pageSize}
        isLoading={preview.isLoading}
        emptyMessage={hasFilters ? 'No rows match the selected filters.' : 'This report has no rows.'}
        onPageChange={setPage}
        onPageSizeChange={(s) => {
          setPageSize(s);
          setPage(1);
        }}
      />
    </section>
  );
}

export function ReportsPage() {
  const list = useReportList();
  const canExport = usePermission('reports.export');
  const [selected, setSelected] = useState<string | null>(null);
  const reports = list.data ?? [];
  const report = reports.find((r) => r.key === selected) ?? null;

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Reports</h1>
      {list.isLoading && <LoadingState label="Loading reports" />}
      {list.error && <p role="alert" className="text-sm text-red-600">Could not load reports.</p>}
      {!list.isLoading && !list.error && reports.length === 0 && (
        <p className="text-sm text-muted-foreground">No reports are available for your role.</p>
      )}
      <div className="grid gap-4 md:grid-cols-[16rem_1fr]">
        <nav aria-label="Reports">
          <ul className="space-y-1">
            {reports.map((r) => (
              <li key={r.key}>
                <button
                  type="button"
                  aria-current={r.key === selected ? 'true' : undefined}
                  className={`w-full rounded-md px-3 py-2 text-left text-sm hover:bg-muted ${
                    r.key === selected ? 'bg-muted font-medium' : ''
                  }`}
                  onClick={() => setSelected(r.key)}
                >
                  {r.title}
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <div>
          {report ? (
            <ReportView key={report.key} report={report} canExport={canExport && report.canExport} />
          ) : (
            reports.length > 0 && <p className="text-sm text-muted-foreground">Select a report to preview it.</p>
          )}
        </div>
      </div>
    </div>
  );
}
