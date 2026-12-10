import { useMutation } from '@tanstack/react-query';
import { api, apiPost } from '@/api/client';

export type ImportKind = 'assets' | 'employees';
export type CommitMode = 'all_or_nothing' | 'valid_only';

export const IMPORT_MAX_BYTES = 5 * 1024 * 1024;
export const IMPORT_MAX_ROWS = 5000;

export interface RowError {
  row: number;
  column: string;
  reason: string;
}

export interface PreviewRow {
  row: number;
  values: Record<string, string>;
}

export interface PreviewResult {
  batchId: string;
  kind: ImportKind;
  expiresAt: string;
  totalRows: number;
  validRows: number;
  errorRows: number;
  errors: RowError[];
  rows: PreviewRow[];
}

export interface CommitResult {
  batchId: string;
  kind: ImportKind;
  mode: CommitMode;
  savedCount: number;
  skippedCount: number;
  skipped: { row: number; reason: string }[];
  errors: RowError[];
}

export function useUploadPreview(kind: ImportKind) {
  return useMutation({
    mutationFn: (file: File) => {
      const body = new FormData();
      body.append('file', file);
      return api<PreviewResult>(`/imports/${kind}/preview`, { method: 'POST', body });
    },
  });
}

export function useCommitImport() {
  return useMutation({
    mutationFn: (v: { batchId: string; mode: CommitMode }) =>
      apiPost<CommitResult>(`/imports/${v.batchId}/commit`, { mode: v.mode }),
  });
}

/** Downloads the template through the browser so the session cookie is sent. */
export async function downloadTemplate(kind: ImportKind): Promise<void> {
  const res = await fetch(`/api/imports/${kind}/template`, { credentials: 'include' });
  if (!res.ok) throw new Error('Could not download the template. Try again.');
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${kind}-import-template.xlsx`;
  a.click();
  URL.revokeObjectURL(url);
}
