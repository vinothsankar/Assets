import { useState } from 'react';
import { usePermission } from '@/auth/AuthProvider';
import { DateText } from '@/components/DateText';
import { EmptyState } from '@/components/EmptyState';
import { FilterBar, useFilterState } from '@/components/FilterBar';
import { TableSkeleton } from '@/components/TableSkeleton';
import { Button } from '@/components/ui/button';
import {
  ASSET_STATUSES,
  statusLabel,
  useLocationsOfType,
  useOpenReservations,
  useStockCategories,
  useStockSummary,
  type Reservation,
} from './api';
import { MoveDialog, ReleaseDialog, ReserveDialog } from './StockDialogs';

const th = 'px-3 py-2 text-left font-medium whitespace-nowrap';
const td = 'px-3 py-2 whitespace-nowrap';

export function StockPage() {
  const canManage = usePermission('stock.manage');
  const filters = useFilterState({ categoryId: '', officeLocationId: '', storageLocationId: '' });
  const { categoryId, officeLocationId, storageLocationId } = filters.values;
  const [reserveOpen, setReserveOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [releasing, setReleasing] = useState<Reservation | null>(null);

  const categories = useStockCategories();
  const offices = useLocationsOfType('office');
  const storages = useLocationsOfType('storage');
  const summary = useStockSummary({ categoryId, officeLocationId, storageLocationId });
  const reservations = useOpenReservations();

  const rows = summary.data ?? [];
  const zoneTotals = Object.fromEntries(
    ASSET_STATUSES.map((s) => [s, rows.reduce((n, r) => n + (r.counts[s] ?? 0), 0)]),
  ) as Record<(typeof ASSET_STATUSES)[number], number>;
  const filtered = filters.active;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Office Stock</h1>
        {canManage && (
          <div className="flex gap-2">
            <Button onClick={() => setReserveOpen(true)}>Reserve asset</Button>
            <Button variant="outline" onClick={() => setMoveOpen(true)}>Move asset</Button>
          </div>
        )}
      </div>

      <FilterBar
        fields={[
          {
            key: 'categoryId', id: 'stock-cat', label: 'Category', type: 'select', allLabel: 'All categories',
            options: categories.data?.map((c) => ({ value: c.id, label: c.name })),
          },
          {
            key: 'officeLocationId', id: 'stock-office', label: 'Office location', type: 'select',
            allLabel: 'All office locations',
            options: offices.data?.map((l) => ({ value: l.id, label: l.name })),
          },
          {
            key: 'storageLocationId', id: 'stock-storage', label: 'Storage location', type: 'select',
            allLabel: 'All storage locations',
            options: storages.data?.map((l) => ({ value: l.id, label: l.name })),
          },
        ]}
        values={filters.values}
        onChange={filters.set}
        onClear={filters.clear}
      />

      {summary.error && <p role="alert" className="text-sm text-red-600">Could not load stock summary.</p>}

      <section aria-label="Stock by status" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {ASSET_STATUSES.map((s) => (
          <div key={s} className="rounded-md border p-3" data-testid={`zone-${s}`}>
            <p className="text-sm text-muted-foreground">{statusLabel(s)}</p>
            <p className="text-2xl font-semibold">{zoneTotals[s]}</p>
          </div>
        ))}
      </section>

      <section aria-labelledby="stock-summary-h" className="space-y-2">
        <h2 id="stock-summary-h" className="text-lg font-semibold">Stock by category and office location</h2>
        {summary.isLoading ? (
          <TableSkeleton rows={5} columns={ASSET_STATUSES.length + 4} />
        ) : rows.length === 0 ? (
          <EmptyState message={filtered ? 'No stock matches your filters.' : 'No stock yet.'} />
        ) : (
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full text-sm">
              <thead className="bg-muted/50">
                <tr>
                  <th className={th}>Category</th>
                  <th className={th}>Office location</th>
                  {ASSET_STATUSES.map((s) => (
                    <th key={s} className={th}>{statusLabel(s)}</th>
                  ))}
                  <th className={th}>Total</th>
                  <th className={th}>Available stock</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={`${r.categoryId}|${r.officeLocationId ?? ''}`} className="border-t">
                    <td className={td}>{r.categoryName}</td>
                    <td className={td}>{r.officeLocationName ?? '—'}</td>
                    {ASSET_STATUSES.map((s) => (
                      <td key={s} className={td}>{r.counts[s] ?? 0}</td>
                    ))}
                    <td className={td}>{r.total}</td>
                    <td className={`${td} font-medium`}>{r.availableStock}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-labelledby="stock-res-h" className="space-y-2">
        <h2 id="stock-res-h" className="text-lg font-semibold">Open reservations</h2>
        {reservations.error && (
          <p role="alert" className="text-sm text-red-600">Could not load reservations.</p>
        )}
        {reservations.isLoading ? (
          <TableSkeleton rows={3} columns={5} />
        ) : (reservations.data ?? []).length === 0 ? (
          <EmptyState message="No open reservations." />
        ) : (
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full text-sm">
              <thead className="bg-muted/50">
                <tr>
                  <th className={th}>Asset</th>
                  <th className={th}>Reserved for</th>
                  <th className={th}>Notes</th>
                  <th className={th}>Reserved on</th>
                  {canManage && <th className={th}><span className="sr-only">Actions</span></th>}
                </tr>
              </thead>
              <tbody>
                {reservations.data!.map((r) => (
                  <tr key={r.id} className="border-t">
                    <td className={td}>{r.assetTag} – {r.assetName}</td>
                    <td className={td}>{r.intendedEmployeeName ?? r.intendedName ?? '—'}</td>
                    <td className={td}>{r.notes ?? '—'}</td>
                    <td className={td}><DateText value={r.reservedAt} /></td>
                    {canManage && (
                      <td className={td}>
                        <Button
                          variant="outline"
                          aria-label={`Release ${r.assetTag}`}
                          onClick={() => setReleasing(r)}
                        >
                          Release
                        </Button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {canManage && (
        <>
          <ReserveDialog open={reserveOpen} onOpenChange={setReserveOpen} />
          <MoveDialog open={moveOpen} onOpenChange={setMoveOpen} />
          <ReleaseDialog reservation={releasing} onOpenChange={(o) => !o && setReleasing(null)} />
        </>
      )}
    </div>
  );
}
