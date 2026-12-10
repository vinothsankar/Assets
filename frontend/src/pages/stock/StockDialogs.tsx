import { useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiGet, apiPost, toFieldErrors, type FieldErrors, type Paginated } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { toast } from '@/lib/toast';
import type { Asset } from '@/pages/assets/api';
import {
  INTENDED_NAME_MAX,
  STOCK_KEY,
  moveSchema,
  reserveSchema,
  useActiveEmployees,
  useAvailableAssets,
  useLocationsOfType,
  type Reservation,
} from './api';

const control = 'h-9 w-full rounded-md border bg-background px-3 text-sm';

function Field({ id, label, error, children }: { id: string; label: string; error?: string; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium">{label}</label>
      {children}
      {error && <p id={`${id}-error`} role="alert" className="mt-1 text-sm text-red-600">{error}</p>}
    </div>
  );
}

function useStockMutation<B>(path: string, success: string, onDone: () => void) {
  const qc = useQueryClient();
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const mutation = useMutation({
    mutationFn: (body: B) => apiPost(path, body),
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: STOCK_KEY }),
        qc.invalidateQueries({ queryKey: ['assets'] }),
      ]);
      toast.success(success);
      onDone();
    },
    onError: (err) => {
      const fe = toFieldErrors(err);
      setFieldErrors(fe);
      setFormError(
        Object.keys(fe).length === 0 && err instanceof ApiError ? err.message : null,
      );
    },
  });
  const clear = () => {
    setFieldErrors({});
    setFormError(null);
  };
  return { mutation, fieldErrors, setFieldErrors, formError, setFormError, clear };
}

function DialogShell({
  open,
  onOpenChange,
  title,
  description,
  submitLabel,
  busy,
  formError,
  onSubmit,
  children,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  description: string;
  submitLabel: string;
  busy: boolean;
  formError: string | null;
  onSubmit: (e: FormEvent) => void;
  children: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent>
        <DialogTitle className="text-lg font-semibold">{title}</DialogTitle>
        <DialogDescription className="mt-1 text-sm text-muted-foreground">{description}</DialogDescription>
        <form onSubmit={onSubmit} noValidate className="mt-4 space-y-3">
          {children}
          {formError && <p role="alert" className="text-sm text-red-600">{formError}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>{submitLabel}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ReserveDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [assetId, setAssetId] = useState('');
  const [employeeId, setEmployeeId] = useState('');
  const [name, setName] = useState('');
  const [notes, setNotes] = useState('');
  const assets = useAvailableAssets(open);
  const employees = useActiveEmployees(open);
  const { mutation, fieldErrors, setFieldErrors, formError, clear } = useStockMutation<unknown>(
    '/stock/reserve',
    'Asset reserved',
    () => {
      setAssetId('');
      setEmployeeId('');
      setName('');
      setNotes('');
      onOpenChange(false);
    },
  );

  function submit(e: FormEvent) {
    e.preventDefault();
    clear();
    const parsed = reserveSchema.safeParse({
      assetId,
      intendedEmployeeId: employeeId,
      intendedName: name,
      notes,
    });
    if (!parsed.success) {
      const fe: FieldErrors = {};
      for (const i of parsed.error.issues) fe[String(i.path[0])] ??= i.message;
      setFieldErrors(fe);
      return;
    }
    const v = parsed.data;
    mutation.mutate({
      assetId: v.assetId,
      intendedEmployeeId: v.intendedEmployeeId || null,
      intendedName: v.intendedName || null,
      notes: v.notes || null,
    });
  }

  return (
    <DialogShell
      open={open}
      onOpenChange={(o) => {
        if (!o) clear();
        onOpenChange(o);
      }}
      title="Reserve asset"
      description="Reserve an available asset for an employee or a named person."
      submitLabel="Reserve"
      busy={mutation.isPending}
      formError={formError}
      onSubmit={submit}
    >
      <Field id="reserve-asset" label="Asset" error={fieldErrors.assetId}>
        <select id="reserve-asset" className={control} value={assetId} onChange={(e) => setAssetId(e.target.value)}>
          <option value="">Select an available asset</option>
          {assets.data?.map((a) => (
            <option key={a.id} value={a.id}>{a.assetTag} – {a.name}</option>
          ))}
        </select>
      </Field>
      <Field id="reserve-employee" label="Intended employee" error={fieldErrors.intendedEmployeeId}>
        <select
          id="reserve-employee"
          className={control}
          value={employeeId}
          onChange={(e) => setEmployeeId(e.target.value)}
        >
          <option value="">None</option>
          {employees.data?.map((m) => (
            <option key={m.id} value={m.id}>{m.fullName}</option>
          ))}
        </select>
      </Field>
      <Field id="reserve-name" label="Intended name" error={fieldErrors.intendedName}>
        <input
          id="reserve-name"
          className={control}
          maxLength={INTENDED_NAME_MAX}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <Field id="reserve-notes" label="Notes" error={fieldErrors.notes}>
        <textarea
          id="reserve-notes"
          className="min-h-16 w-full rounded-md border bg-background px-3 py-2 text-sm"
          maxLength={1000}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
      </Field>
    </DialogShell>
  );
}

export function ReleaseDialog({
  reservation,
  onOpenChange,
}: {
  reservation: Reservation | null;
  onOpenChange: (o: boolean) => void;
}) {
  const [note, setNote] = useState('');
  const { mutation, fieldErrors, formError, clear } = useStockMutation<unknown>(
    '/stock/release',
    'Reservation released',
    () => {
      setNote('');
      onOpenChange(false);
    },
  );

  return (
    <DialogShell
      open={!!reservation}
      onOpenChange={(o) => {
        if (!o) clear();
        onOpenChange(o);
      }}
      title="Release reservation"
      description={
        reservation
          ? `Release ${reservation.assetTag} (${reservation.assetName}) back to available stock.`
          : ''
      }
      submitLabel="Release"
      busy={mutation.isPending}
      formError={formError}
      onSubmit={(e) => {
        e.preventDefault();
        if (!reservation) return;
        clear();
        if (note.trim().length > 500) return;
        mutation.mutate({ reservationId: reservation.id, note: note.trim() || null });
      }}
    >
      <Field id="release-note" label="Note" error={fieldErrors.note ?? (note.length > 500 ? 'Note must be at most 500 characters' : undefined)}>
        <textarea
          id="release-note"
          className="min-h-16 w-full rounded-md border bg-background px-3 py-2 text-sm"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </Field>
    </DialogShell>
  );
}

export function MoveDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [assetId, setAssetId] = useState('');
  const [toLocationId, setToLocationId] = useState('');
  const [note, setNote] = useState('');
  const offices = useLocationsOfType('office');
  const assets = useQuery({
    queryKey: ['assets', 'move-picker'],
    queryFn: ({ signal }) => apiGet<Paginated<Asset>>('/assets', { pageSize: 100 }, signal),
    select: (r) => r.data,
    enabled: open,
  });
  const { mutation, fieldErrors, setFieldErrors, formError, clear } = useStockMutation<unknown>(
    '/stock/move',
    'Asset moved',
    () => {
      setAssetId('');
      setToLocationId('');
      setNote('');
      onOpenChange(false);
    },
  );

  function submit(e: FormEvent) {
    e.preventDefault();
    clear();
    const parsed = moveSchema.safeParse({ assetId, toLocationId, note });
    if (!parsed.success) {
      const fe: FieldErrors = {};
      for (const i of parsed.error.issues) fe[String(i.path[0])] ??= i.message;
      setFieldErrors(fe);
      return;
    }
    mutation.mutate({ ...parsed.data, note: parsed.data.note || null });
  }

  return (
    <DialogShell
      open={open}
      onOpenChange={(o) => {
        if (!o) clear();
        onOpenChange(o);
      }}
      title="Move asset"
      description="Move an asset to another office location."
      submitLabel="Move"
      busy={mutation.isPending}
      formError={formError}
      onSubmit={submit}
    >
      <Field id="move-asset" label="Asset" error={fieldErrors.assetId}>
        <select id="move-asset" className={control} value={assetId} onChange={(e) => setAssetId(e.target.value)}>
          <option value="">Select an asset</option>
          {assets.data?.map((a) => (
            <option key={a.id} value={a.id}>
              {a.assetTag} – {a.name}{a.officeLocation ? ` (${a.officeLocation})` : ''}
            </option>
          ))}
        </select>
      </Field>
      <Field id="move-location" label="New office location" error={fieldErrors.toLocationId}>
        <select
          id="move-location"
          className={control}
          value={toLocationId}
          onChange={(e) => setToLocationId(e.target.value)}
        >
          <option value="">Select an office location</option>
          {offices.data?.map((l) => (
            <option key={l.id} value={l.id}>{l.name}</option>
          ))}
        </select>
      </Field>
      <Field id="move-note" label="Note" error={fieldErrors.note}>
        <textarea
          id="move-note"
          className="min-h-16 w-full rounded-md border bg-background px-3 py-2 text-sm"
          maxLength={500}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </Field>
    </DialogShell>
  );
}
