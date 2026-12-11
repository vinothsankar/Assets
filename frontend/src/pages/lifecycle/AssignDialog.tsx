import { useEffect, useState, type FormEvent } from 'react';
import { LoadingState } from '@/components/LoadingState';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiPost, toFieldErrors, type FieldErrors } from '@/api/client';
import { useAuth } from '@/auth/AuthProvider';
import { AcknowledgementInput } from '@/components/AcknowledgementInput';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { toast } from '@/lib/toast';
import {
  ASSIGN_CONDITIONS,
  MAX_ASSETS_PER_ASSIGNMENT,
  assignmentReceiptUrl,
  assignmentSchema,
  condLabel,
  todayIso,
  useActiveEmployeeOptions,
  useAvailableAssetsPicker,
  type Acknowledgement,
} from './api';
import { DialogShell, Field, ReceiptLink, area, control } from './shared';

interface Created {
  count: number;
  assignments: { id: string; assetId: string; assetTag: string }[];
}

export function AssignDialog({
  open,
  onOpenChange,
  employeeId: fixedEmployeeId,
  employeeName,
  assetId: preselectedAssetId,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  /** When set, the employee is fixed (opened from the employee detail page). */
  employeeId?: string;
  employeeName?: string;
  /** When set, this asset starts selected (opened from the asset detail page). */
  assetId?: string;
}) {
  const qc = useQueryClient();
  // The acknowledging person is always the signed-in user; the server records it from the session too.
  const { user } = useAuth();
  const userName = (user?.fullName ?? user?.name ?? '').trim();
  const typedAck: Acknowledgement | null = userName ? { type: 'typed', name: userName } : null;
  const [employeeId, setEmployeeId] = useState(fixedEmployeeId ?? '');
  const [selected, setSelected] = useState<string[]>(preselectedAssetId ? [preselectedAssetId] : []);
  const [filter, setFilter] = useState('');
  const [date, setDate] = useState(todayIso());
  const [condition, setCondition] = useState('good');
  const [accessories, setAccessories] = useState('');
  const [remarks, setRemarks] = useState('');
  const [ack, setAck] = useState<Acknowledgement | null>(typedAck);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState<string[]>([]);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [created, setCreated] = useState<Created | null>(null);

  const assets = useAvailableAssetsPicker(open);
  const employees = useActiveEmployeeOptions(open && !fixedEmployeeId);

  useEffect(() => {
    if (!open) return;
    setEmployeeId(fixedEmployeeId ?? '');
    setSelected(preselectedAssetId ? [preselectedAssetId] : []);
    setFilter('');
    setDate(todayIso());
    setCondition('good');
    setAccessories('');
    setRemarks('');
    setAck(typedAck);
    setErrors({});
    setFormError(null);
    setUnavailable([]);
    setCreated(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, fixedEmployeeId, preselectedAssetId, userName]);

  const list = assets.data ?? [];
  const visible = list.filter((a) => {
    const f = filter.trim().toLowerCase();
    return (
      !f ||
      [a.assetTag, a.name, a.model, a.serialNumber].some((v) => (v ?? '').toLowerCase().includes(f))
    );
  });
  const selectedTags = selected.map((id) => list.find((a) => a.id === id)?.assetTag ?? id);

  const mutation = useMutation({
    mutationFn: (body: unknown) => apiPost<Created>('/assignments', body),
  });

  function toggle(id: string) {
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  }

  function validate(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    setUnavailable([]);
    const parsed = assignmentSchema.safeParse({
      employeeId,
      assetIds: selected,
      assignmentDate: date,
      conditionAtAssignment: condition,
      accessoriesIncluded: accessories,
      remarks,
      acknowledgement: ack,
    });
    if (!parsed.success) {
      const fe: FieldErrors = {};
      for (const i of parsed.error.issues) fe[String(i.path[0])] ??= i.message;
      setErrors(fe);
      return;
    }
    setErrors({});
    setConfirmOpen(true);
  }

  async function submit() {
    const body = {
      employeeId,
      assetIds: selected,
      assignmentDate: date,
      conditionAtAssignment: condition,
      accessoriesIncluded: accessories.trim() || null,
      remarks: remarks.trim() || null,
      acknowledgement: ack ?? undefined,
    };
    try {
      const res = await mutation.mutateAsync(body);
      await Promise.all(
        ['assignments', 'assets', 'employees', 'stock'].map((k) => qc.invalidateQueries({ queryKey: [k] })),
      );
      toast.success(`${res.count} asset${res.count === 1 ? '' : 's'} assigned`);
      setCreated(res);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'ASSET_NOT_AVAILABLE') {
        const tags = (err.details as { assetTags?: string[] } | undefined)?.assetTags ?? [];
        const lower = new Set(tags.map((t) => t.toLowerCase()));
        setSelected((s) => s.filter((id) => !lower.has((list.find((a) => a.id === id)?.assetTag ?? '').toLowerCase())));
        setUnavailable(tags);
        setFormError(null);
        await assets.refetch();
        return;
      }
      const fe = toFieldErrors(err);
      const ackErr = Object.entries(fe).find(([k]) => k.startsWith('acknowledgement'))?.[1];
      if (ackErr) fe.acknowledgement = ackErr;
      setErrors(fe);
      setFormError(Object.keys(fe).length === 0 && err instanceof ApiError ? err.message : null);
    }
  }

  if (created) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent>
          <DialogTitle className="text-lg font-semibold">Assignment complete</DialogTitle>
          <DialogDescription className="mt-1 text-sm text-muted-foreground">
            {created.count} asset{created.count === 1 ? '' : 's'} assigned. Download the handover receipts below.
          </DialogDescription>
          <ul className="mt-4 space-y-2">
            {created.assignments.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-2 text-sm">
                <span>{a.assetTag}</span>
                <ReceiptLink href={assignmentReceiptUrl(a.id)} label={`Download receipt ${a.assetTag}`} />
              </li>
            ))}
          </ul>
          <div className="mt-6 flex justify-end">
            <Button onClick={() => onOpenChange(false)}>Done</Button>
          </div>
        </DialogContent>
      </Dialog>
    );
  }

  const employeeLabel =
    employeeName ?? employees.data?.find((e) => e.id === employeeId)?.fullName ?? 'the selected employee';

  return (
    <>
      <DialogShell
        wide
        open={open}
        onOpenChange={onOpenChange}
        title="New assignment"
        description="Assign one or more available assets to an active employee."
        submitLabel="Assign"
        busy={mutation.isPending}
        formError={formError}
        onSubmit={validate}
      >
        {!fixedEmployeeId && (
          <Field id="asg-employee" label="Employee" error={errors.employeeId}>
            <select id="asg-employee" className={control} value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
              <option value="">Select an employee</option>
              {employees.data?.map((m) => (
                <option key={m.id} value={m.id}>{m.fullName}</option>
              ))}
            </select>
          </Field>
        )}
        {fixedEmployeeId && employeeName && <p className="text-sm">Employee: <strong>{employeeName}</strong></p>}

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">
            Available assets ({selected.length} selected, max {MAX_ASSETS_PER_ASSIGNMENT})
          </legend>
          <input
            aria-label="Filter assets"
            className={control}
            placeholder="Filter by tag, name, model or serial"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          {unavailable.length > 0 && (
            <p role="alert" className="text-sm text-red-600">
              These assets are no longer available and were removed: {unavailable.join(', ')}. The list has been refreshed.
            </p>
          )}
          <div className="max-h-48 overflow-y-auto rounded-md border p-2" role="group" aria-label="Available assets">
            {assets.isLoading ? (
              <LoadingState />
            ) : visible.length === 0 ? (
              <p className="text-sm text-muted-foreground">No available assets.</p>
            ) : (
              visible.map((a) => (
                <label key={a.id} className="flex items-center gap-2 py-1 text-sm">
                  <input type="checkbox" checked={selected.includes(a.id)} onChange={() => toggle(a.id)} />
                  <span>
                    {a.assetTag} – {a.name}
                    <span className="text-muted-foreground">
                      {' · '}Model: {a.model ?? '—'}{' · '}S/N: {a.serialNumber ?? '—'}
                    </span>
                  </span>
                </label>
              ))
            )}
          </div>
          {selected.length > 0 && <p className="text-xs text-muted-foreground">Selected: {selectedTags.join(', ')}</p>}
          {(errors.assetIds ?? errors.assetTags) && (
            <p role="alert" className="text-sm text-red-600">{errors.assetIds ?? errors.assetTags}</p>
          )}
        </fieldset>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="asg-date" label="Assignment date" error={errors.assignmentDate}>
            <input
              id="asg-date"
              type="date"
              max={todayIso()}
              className={control}
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </Field>
          <Field id="asg-condition" label="Condition" error={errors.conditionAtAssignment}>
            <select id="asg-condition" className={control} value={condition} onChange={(e) => setCondition(e.target.value)}>
              {ASSIGN_CONDITIONS.map((c) => (
                <option key={c} value={c}>{condLabel(c)}</option>
              ))}
            </select>
          </Field>
        </div>
        <Field id="asg-accessories" label="Accessories included" error={errors.accessoriesIncluded}>
          <textarea id="asg-accessories" className={area} maxLength={1000} value={accessories} onChange={(e) => setAccessories(e.target.value)} />
        </Field>
        <Field id="asg-remarks" label="Remarks" error={errors.remarks}>
          <textarea id="asg-remarks" className={area} maxLength={1000} value={remarks} onChange={(e) => setRemarks(e.target.value)} />
        </Field>
        <AcknowledgementInput userName={userName} onChange={setAck} error={errors.acknowledgement} />
      </DialogShell>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Confirm assignment"
        description={`Assign ${selected.length} asset${selected.length === 1 ? '' : 's'} (${selectedTags.join(', ')}) to ${employeeLabel}?`}
        confirmLabel="Assign"
        onConfirm={submit}
      />
    </>
  );
}
