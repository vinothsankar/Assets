import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError } from '@/api/client';
import { FileDropzone } from '@/components/FileDropzone';
import { Button } from '@/components/ui/button';
import { DateText } from '@/components/DateText';
import { toast } from '@/lib/toast';
import {
  downloadTemplate,
  IMPORT_MAX_BYTES,
  IMPORT_MAX_ROWS,
  useCommitImport,
  useUploadPreview,
  type CommitMode,
  type CommitResult,
  type ImportKind,
  type PreviewResult,
} from './api';
import { ImportPreviewTable } from './ImportPreviewTable';

const LABEL: Record<ImportKind, { title: string; back: string }> = {
  assets: { title: 'Import assets', back: '/assets' },
  employees: { title: 'Import employees', back: '/employees' },
};

type Blocked = 'expired' | 'committed' | null;

export function ImportPage({ kind }: { kind: ImportKind }) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [mode, setMode] = useState<CommitMode>('all_or_nothing');
  const [result, setResult] = useState<CommitResult | null>(null);
  const [blocked, setBlocked] = useState<Blocked>(null);
  const [error, setError] = useState<string | null>(null);

  const upload = useUploadPreview(kind);
  const commit = useCommitImport();

  function reset() {
    setFile(null);
    setPreview(null);
    setResult(null);
    setBlocked(null);
    setError(null);
    setMode('all_or_nothing');
  }

  async function onPreview() {
    if (!file) return;
    setError(null);
    try {
      setPreview(await upload.mutateAsync(file));
    } catch (e) {
      setPreview(null);
      setError(e instanceof ApiError ? e.message : 'Could not read the file. Try again.');
    }
  }

  async function onCommit() {
    if (!preview) return;
    setError(null);
    try {
      const r = await commit.mutateAsync({ batchId: preview.batchId, mode });
      setResult(r);
      toast.success(`${r.savedCount} saved`);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'BATCH_EXPIRED') setBlocked('expired');
      else if (e instanceof ApiError && e.code === 'ALREADY_COMMITTED') setBlocked('committed');
      else setError(e instanceof ApiError ? e.message : 'The import failed. Try again.');
    }
  }

  const { title, back } = LABEL[kind];
  const hasErrors = (preview?.errorRows ?? 0) > 0;
  const nothingToSave = preview ? (mode === 'valid_only' ? preview.validRows === 0 : preview.totalRows === 0) : true;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">{title}</h1>
        <Link to={back} className="text-sm text-primary underline">Back to {kind}</Link>
      </div>

      {blocked === 'expired' && (
        <div role="alert" className="space-y-2 rounded-md border border-red-300 bg-red-50 p-4 text-sm">
          <p>This import preview has expired. Upload the file again.</p>
          <Button onClick={reset}>Upload again</Button>
        </div>
      )}
      {blocked === 'committed' && (
        <div role="alert" className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-4 text-sm">
          <p>This import has already been committed. Nothing more was saved.</p>
          <Button variant="outline" onClick={reset}>Start a new import</Button>
        </div>
      )}

      {result && (
        <section aria-label="Import result" className="space-y-3 rounded-md border p-4">
          <h2 className="text-lg font-semibold">Import complete</h2>
          <p>{result.savedCount} saved, {result.skippedCount} skipped.</p>
          {result.skipped.length > 0 && (
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full text-sm" aria-label="Skipped rows">
                <thead className="bg-muted/50">
                  <tr>
                    <th className="px-3 py-2 text-left font-medium">Row</th>
                    <th className="px-3 py-2 text-left font-medium">Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {result.skipped.map((s) => (
                    <tr key={s.row} className="border-t">
                      <td className="px-3 py-2">{s.row}</td>
                      <td className="px-3 py-2">{s.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="flex gap-2">
            <Link to={back} className="text-primary underline">View {kind}</Link>
            <Button variant="outline" onClick={reset}>Import another file</Button>
          </div>
        </section>
      )}

      {!result && !blocked && (
        <>
          <section className="space-y-3" aria-label="Upload">
            <p className="text-sm text-muted-foreground">
              Use the template, then upload an .xlsx file of up to {IMPORT_MAX_ROWS} rows and 5 MB. Nothing is saved until you confirm.
            </p>
            <Button
              variant="outline"
              onClick={() => downloadTemplate(kind).catch((e: Error) => toast.error(e.message))}
            >
              Download template
            </Button>
            <FileDropzone
              id="import-file"
              label="Excel file"
              value={file}
              onChange={(f) => {
                setFile(f);
                setPreview(null);
                setError(null);
              }}
              extensions={['.xlsx']}
              maxBytes={IMPORT_MAX_BYTES}
              disabled={upload.isPending}
            />
            <Button onClick={onPreview} disabled={!file || upload.isPending}>
              {upload.isPending ? 'Checking…' : 'Preview'}
            </Button>
          </section>

          {error && <p role="alert" className="text-sm text-red-600">{error}</p>}

          {preview && (
            <section className="space-y-4" aria-label="Preview">
              <div className="flex flex-wrap gap-4 text-sm">
                <span>{preview.totalRows} rows</span>
                <span className="text-green-700">{preview.validRows} valid</span>
                <span className={hasErrors ? 'text-red-700' : ''}>{preview.errorRows} with errors</span>
                <span className="text-muted-foreground">
                  Preview expires <DateText value={preview.expiresAt} /> (1 hour)
                </span>
              </div>

              <ImportPreviewTable rows={preview.rows} errors={preview.errors} />

              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">What to do with errors</legend>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name="import-mode"
                    checked={mode === 'all_or_nothing'}
                    onChange={() => setMode('all_or_nothing')}
                  />
                  Import all rows or nothing
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name="import-mode"
                    checked={mode === 'valid_only'}
                    onChange={() => setMode('valid_only')}
                  />
                  Import valid rows only
                </label>
                {hasErrors && mode === 'all_or_nothing' && (
                  <p className="text-sm text-red-600">
                    Rows have errors, so nothing will be saved in this mode.
                  </p>
                )}
              </fieldset>

              <Button
                onClick={onCommit}
                disabled={commit.isPending || nothingToSave || (hasErrors && mode === 'all_or_nothing')}
              >
                {commit.isPending ? 'Importing…' : 'Confirm import'}
              </Button>
            </section>
          )}
        </>
      )}
    </div>
  );
}
