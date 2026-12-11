import {
  flexRender,
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
} from '@tanstack/react-table';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { MOBILE_QUERY, useMediaQuery } from '@/hooks/useMediaQuery';
import { EmptyState } from '@/components/EmptyState';
import { TableSkeleton } from '@/components/TableSkeleton';

export const PAGE_SIZES = [10, 25, 50, 100] as const;
export const DEFAULT_PAGE_SIZE = 25;

export interface DataTableProps<T> {
  columns: ColumnDef<T, any>[];
  data: T[];
  total: number;
  page: number; // 1-based
  pageSize: number;
  sort?: { id: string; desc: boolean } | null;
  isLoading?: boolean;
  emptyMessage?: string;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  onSortChange?: (sort: { id: string; desc: boolean } | null) => void;
}

export function DataTable<T>({
  columns,
  data,
  total,
  page,
  pageSize,
  sort,
  isLoading,
  emptyMessage,
  onPageChange,
  onPageSizeChange,
  onSortChange,
}: DataTableProps<T>) {
  const isMobile = useMediaQuery(MOBILE_QUERY);
  const sorting: SortingState = sort ? [sort] : [];
  const pageCount = Math.max(1, Math.ceil(total / pageSize));

  const table = useReactTable({
    data,
    columns,
    state: { sorting, pagination: { pageIndex: page - 1, pageSize } },
    pageCount,
    manualPagination: true,
    manualSorting: true,
    manualFiltering: true,
    enableSortingRemoval: true,
    onSortingChange: (updater) => {
      const next = typeof updater === 'function' ? updater(sorting) : updater;
      onSortChange?.(next[0] ?? null);
    },
    getCoreRowModel: getCoreRowModel(),
  });

  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);

  return (
    <div className="space-y-3">
      <div className="overflow-x-auto rounded-md border">
        {isLoading ? (
          <div className="p-4">
            <TableSkeleton rows={Math.min(pageSize, 8)} columns={Math.max(columns.length, 1)} />
          </div>
        ) : data.length === 0 ? (
          <EmptyState message={emptyMessage} />
        ) : (
          isMobile ? (
            <ul className="divide-y" aria-label="Results">
              {table.getRowModel().rows.map((row) => {
                const [first, ...rest] = row.getVisibleCells();
                const labelOf = (c: NonNullable<typeof first>) => {
                  const h = c.column.columnDef.header;
                  return typeof h === 'string' ? h : '';
                };
                const fields = rest.filter((c) => labelOf(c));
                const actions = rest.filter((c) => !labelOf(c));
                return (
                  <li key={row.id} className="space-y-2 p-3">
                    {first && (
                      <div className="font-medium">{flexRender(first.column.columnDef.cell, first.getContext())}</div>
                    )}
                    {fields.length > 0 && (
                      <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
                        {fields.map((c) => (
                          <div key={c.id} className="min-w-0">
                            <dt className="text-xs text-muted-foreground">{labelOf(c)}</dt>
                            <dd className="break-words">{flexRender(c.column.columnDef.cell, c.getContext())}</dd>
                          </div>
                        ))}
                      </dl>
                    )}
                    {actions.length > 0 && (
                      <div className="flex flex-wrap gap-2 pt-1">
                        {actions.map((c) => (
                          <div key={c.id}>{flexRender(c.column.columnDef.cell, c.getContext())}</div>
                        ))}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (            <table className="w-full text-sm">
              <thead className="bg-muted text-left">
                {table.getHeaderGroups().map((hg) => (
                  <tr key={hg.id}>
                    {hg.headers.map((h) => {
                      const dir = h.column.getIsSorted();
                      const canSort = h.column.getCanSort() && !!onSortChange;
                      return (
                        <th
                          key={h.id}
                          scope="col"
                          aria-sort={dir === 'asc' ? 'ascending' : dir === 'desc' ? 'descending' : undefined}
                          className="px-3 py-2 font-medium whitespace-nowrap"
                        >
                          {h.isPlaceholder ? null : canSort ? (
                            <button
                              type="button"
                              className="inline-flex items-center gap-1"
                              onClick={h.column.getToggleSortingHandler()}
                            >
                              {flexRender(h.column.columnDef.header, h.getContext())}
                              {dir === 'asc' && <ArrowUp className="h-3 w-3" aria-hidden />}
                              {dir === 'desc' && <ArrowDown className="h-3 w-3" aria-hidden />}
                            </button>
                          ) : (
                            flexRender(h.column.columnDef.header, h.getContext())
                          )}
                        </th>
                      );
                    })}
                  </tr>
                ))}
              </thead>
              <tbody>
                {table.getRowModel().rows.map((row) => (
                  <tr key={row.id} className="border-t">
                    {row.getVisibleCells().map((cell) => (
                      <td key={cell.id} className="px-3 py-2 align-middle">
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm">
        <div className="flex items-center gap-2">
          <label htmlFor="page-size">Rows per page</label>
          <select
            id="page-size"
            className="h-9 rounded-md border bg-background px-2 sm:h-8"
            value={pageSize}
            onChange={(e) => onPageSizeChange(Number(e.target.value))}
          >
            {PAGE_SIZES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>
        <span aria-live="polite">
          {from}–{to} of {total}
        </span>
        <div className="flex w-full items-center justify-between gap-2 sm:w-auto sm:justify-start">
          <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>
            Previous
          </Button>
          <span>
            Page {page} of {pageCount}
          </span>
          <Button variant="outline" size="sm" disabled={page >= pageCount} onClick={() => onPageChange(page + 1)}>
            Next
          </Button>
        </div>
      </div>
    </div>
  );
}