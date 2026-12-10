import { useRef, useState } from 'react';

export const DEFAULT_ACCEPT_EXTENSIONS = ['.pdf', '.png', '.jpg', '.jpeg'] as const;
export const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;

export function formatBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

/**
 * Client-side hint check only (extension and size). The server remains the authority and
 * verifies the file content. Returns a message, or null when the file looks acceptable.
 */
export function validateFileHint(
  file: File,
  opts: { extensions?: readonly string[]; maxBytes?: number } = {},
): string | null {
  const extensions = opts.extensions ?? DEFAULT_ACCEPT_EXTENSIONS;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const dot = file.name.lastIndexOf('.');
  const ext = dot >= 0 ? file.name.slice(dot).toLowerCase() : '';
  if (!extensions.includes(ext)) {
    return `Unsupported file type. Allowed: ${extensions.join(', ')}`;
  }
  if (file.size === 0) return 'The file is empty';
  if (file.size > maxBytes) return `The file is too large. Maximum size is ${formatBytes(maxBytes)}`;
  return null;
}

export interface FileDropzoneProps {
  id: string;
  label: string;
  value: File | null;
  onChange: (file: File | null) => void;
  extensions?: readonly string[];
  maxBytes?: number;
  /** Error from the server or the form, shown next to the control. */
  error?: string | null;
  disabled?: boolean;
}

/** Reusable single-file picker with drag and drop and client-side type and size hints. */
export function FileDropzone({
  id,
  label,
  value,
  onChange,
  extensions = DEFAULT_ACCEPT_EXTENSIONS,
  maxBytes = DEFAULT_MAX_BYTES,
  error,
  disabled,
}: FileDropzoneProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [hintError, setHintError] = useState<string | null>(null);

  function accept(file: File | undefined) {
    if (!file) return;
    const problem = validateFileHint(file, { extensions, maxBytes });
    setHintError(problem);
    onChange(problem ? null : file);
    if (problem && inputRef.current) inputRef.current.value = '';
  }

  function clear() {
    setHintError(null);
    onChange(null);
    if (inputRef.current) inputRef.current.value = '';
  }

  const shown = hintError ?? error ?? null;
  const hintId = `${id}-hint`;
  const errId = `${id}-error`;

  return (
    <div>
      <label htmlFor={id} className="text-sm font-medium">{label}</label>
      <div
        data-testid={`${id}-zone`}
        className={`mt-1 flex flex-col items-start gap-2 rounded-md border-2 border-dashed p-4 text-sm ${
          dragging ? 'border-primary bg-muted' : ''
        }`}
        onDragOver={(e) => {
          e.preventDefault();
          if (!disabled) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (!disabled) accept(e.dataTransfer.files?.[0]);
        }}
      >
        <input
          ref={inputRef}
          id={id}
          type="file"
          accept={extensions.join(',')}
          disabled={disabled}
          aria-describedby={`${hintId}${shown ? ` ${errId}` : ''}`}
          aria-invalid={!!shown}
          onChange={(e) => accept(e.target.files?.[0])}
        />
        <p id={hintId} className="text-xs text-muted-foreground">
          Drag a file here or choose one. {extensions.join(', ')} up to {formatBytes(maxBytes)}.
        </p>
        {value && (
          <p className="flex items-center gap-2">
            <span>{value.name} ({formatBytes(value.size)})</span>
            <button type="button" className="text-primary underline" onClick={clear}>
              Remove
            </button>
          </p>
        )}
      </div>
      {shown && (
        <p id={errId} role="alert" className="mt-1 text-sm text-red-600">
          {shown}
        </p>
      )}
    </div>
  );
}
