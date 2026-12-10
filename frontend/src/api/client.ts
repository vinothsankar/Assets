export interface ApiErrorBody {
  code: string;
  message: string;
  details?: unknown;
  requestId?: string;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
    public requestId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export const CSRF_HEADER = 'X-CSRF-Token';
const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

let csrfToken: string | null = null;
export function setCsrfToken(token: string | null) {
  csrfToken = token;
}
export function getCsrfToken() {
  return csrfToken;
}

let sessionExpiredHandler: (() => void) | null = null;
/** Registers a callback fired when any request returns 401 SESSION_EXPIRED (Req 16.7). */
export function setSessionExpiredHandler(fn: (() => void) | null) {
  sessionExpiredHandler = fn;
}

/** Maps error codes to the form field they belong to. Extend as modules add codes. */
export const ERROR_CODE_FIELD_MAP: Record<string, string> = {
  DUPLICATE_EMPLOYEE_CODE: 'employeeCode',
  DUPLICATE_EMAIL: 'workEmail',
  DUPLICATE_SERIAL: 'serialNumber',
  DAMAGE_DETAILS_REQUIRED: 'damageDetails',
  REASON_REQUIRED: 'remarks',
  EMPLOYEE_NOT_ACTIVE: 'employeeId',
};

export type FieldErrors = Record<string, string>;

/**
 * Converts an ApiError into field errors. Uses `details.fields` ({ field: message }
 * or [{ field, message }]) when present, otherwise the code map.
 */
export function toFieldErrors(err: unknown): FieldErrors {
  if (!(err instanceof ApiError)) return {};
  const out: FieldErrors = {};
  const d = err.details as { fields?: unknown } | undefined;
  const fields = d?.fields;
  if (Array.isArray(fields)) {
    for (const f of fields as Array<{ field?: string; message?: string }>) {
      if (f?.field) out[f.field] = f.message ?? err.message;
    }
  } else if (fields && typeof fields === 'object') {
    for (const [k, v] of Object.entries(fields as Record<string, unknown>)) {
      out[k] = typeof v === 'string' ? v : err.message;
    }
  }
  const mapped = ERROR_CODE_FIELD_MAP[err.code];
  if (mapped && !out[mapped]) out[mapped] = err.message;
  return out;
}

/** Applies field errors to a react-hook-form `setError`. Returns true if any were applied. */
export function applyFieldErrors(
  err: unknown,
  setError: (name: any, error: { type: string; message: string }) => void,
): boolean {
  const fe = toFieldErrors(err);
  const entries = Object.entries(fe);
  entries.forEach(([name, message]) => setError(name, { type: 'server', message }));
  return entries.length > 0;
}

export interface RequestOptions {
  method?: string;
  query?: Record<string, string | number | boolean | undefined | null>;
  body?: unknown;
  signal?: AbortSignal;
}

export function buildUrl(path: string, query?: RequestOptions['query']) {
  const url = path.startsWith('/api') ? path : `/api${path.startsWith('/') ? '' : '/'}${path}`;
  if (!query) return url;
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
  }
  const s = qs.toString();
  return s ? `${url}?${s}` : url;
}

export async function api<T = unknown>(path: string, opts: RequestOptions = {}): Promise<T> {
  const method = (opts.method ?? 'GET').toUpperCase();
  const headers: Record<string, string> = { Accept: 'application/json' };
  let body: BodyInit | undefined;
  if (opts.body instanceof FormData) {
    body = opts.body;
  } else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  if (UNSAFE.has(method) && csrfToken) headers[CSRF_HEADER] = csrfToken;

  let res: Response;
  try {
    res = await fetch(buildUrl(path, opts.query), {
      method,
      headers,
      body,
      credentials: 'include',
      signal: opts.signal,
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new ApiError(0, 'NETWORK_ERROR', 'Network error. Check your connection and try again.');
  }

  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let json: any;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  if (!res.ok) {
    const e: Partial<ApiErrorBody> = json?.error ?? {};
    if (res.status === 401 && e.code === 'SESSION_EXPIRED') sessionExpiredHandler?.();
    throw new ApiError(
      res.status,
      e.code ?? 'UNKNOWN_ERROR',
      e.message ?? `Request failed (${res.status})`,
      e.details,
      e.requestId,
    );
  }
  return json as T;
}

export interface Paginated<T> {
  data: T[];
  page: number;
  pageSize: number;
  total: number;
}

export const apiGet = <T>(path: string, query?: RequestOptions['query'], signal?: AbortSignal) =>
  api<T>(path, { query, signal });
export const apiPost = <T>(path: string, body?: unknown) => api<T>(path, { method: 'POST', body });
export const apiPatch = <T>(path: string, body?: unknown) => api<T>(path, { method: 'PATCH', body });
export const apiPut = <T>(path: string, body?: unknown) => api<T>(path, { method: 'PUT', body });
export const apiDelete = <T>(path: string) => api<T>(path, { method: 'DELETE' });
