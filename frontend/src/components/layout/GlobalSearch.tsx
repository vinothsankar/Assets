import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Search } from 'lucide-react';
import { apiGet } from '@/api/client';

export const SEARCH_DEBOUNCE_MS = 500;
export const SEARCH_MIN_CHARS = 2;

interface AssetHit { id: string; assetTag: string; name: string }
interface EmployeeHit { id: string; employeeCode: string; fullName: string }
interface VendorHit { id: string; name: string }
interface SearchResponse {
  assets: { data: AssetHit[] };
  employees: { data: EmployeeHit[] };
  vendors: { data: VendorHit[] };
}

type State =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'done'; result: SearchResponse };

/** Topbar search across assets, employees and vendors (Req 15.2 to 15.4). */
export function GlobalSearch() {
  const [text, setText] = useState('');
  const [state, setState] = useState<State>({ kind: 'idle' });
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const q = text.trim();
    if (q.length < SEARCH_MIN_CHARS) {
      setState({ kind: 'idle' });
      return;
    }
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      setState({ kind: 'loading' });
      apiGet<SearchResponse>('/search', { q }, ctrl.signal)
        .then((result) => setState({ kind: 'done', result }))
        .catch((e) => {
          if ((e as Error).name !== 'AbortError') setState({ kind: 'error' });
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [text]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  const close = () => setOpen(false);
  const showPanel = open && state.kind !== 'idle';
  const r = state.kind === 'done' ? state.result : null;
  const empty = r && !r.assets.data.length && !r.employees.data.length && !r.vendors.data.length;

  const group = (title: string, items: Array<{ id: string; to: string; label: string }>) =>
    items.length > 0 && (
      <section aria-label={title} className="py-1">
        <h3 className="px-3 py-1 text-xs font-semibold uppercase text-muted-foreground">{title}</h3>
        <ul>
          {items.map((i) => (
            <li key={i.id}>
              <Link to={i.to} onClick={close} className="block px-3 py-1.5 text-sm hover:bg-muted">
                {i.label}
              </Link>
            </li>
          ))}
        </ul>
      </section>
    );

  return (
    <div ref={box} className="relative w-full max-w-sm" role="search">
      <label htmlFor="global-search" className="sr-only">Global search</label>
      <Search className="pointer-events-none absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" aria-hidden />
      <input
        id="global-search"
        type="search"
        autoComplete="off"
        maxLength={100}
        className="h-9 w-full rounded-md border bg-background pl-8 pr-3 text-sm"
        placeholder="Search assets, employees, vendors"
        value={text}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
        }}
        onKeyDown={(e) => e.key === 'Escape' && close()}
      />
      {showPanel && (
        <div
          data-testid="global-search-panel"
          className="absolute left-0 right-0 top-10 z-50 max-h-96 overflow-auto rounded-md border bg-background shadow-md"
        >
          {state.kind === 'loading' && <p className="px-3 py-2 text-sm text-muted-foreground">Searching…</p>}
          {state.kind === 'error' && (
            <p role="alert" className="px-3 py-2 text-sm text-red-600">
              Search failed. Try again.
            </p>
          )}
          {empty && <p className="px-3 py-2 text-sm text-muted-foreground">No results found.</p>}
          {r && (
            <>
              {group('Assets', r.assets.data.map((a) => ({ id: a.id, to: `/assets/${a.id}`, label: `${a.assetTag} – ${a.name}` })))}
              {group('Employees', r.employees.data.map((e) => ({ id: e.id, to: `/employees/${e.id}`, label: `${e.fullName} (${e.employeeCode})` })))}
              {group('Vendors', r.vendors.data.map((v) => ({ id: v.id, to: `/vendors/${v.id}`, label: v.name })))}
            </>
          )}
        </div>
      )}
    </div>
  );
}
