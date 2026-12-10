import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiPost, toFieldErrors, type FieldErrors } from '@/api/client';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { toast } from '@/lib/toast';
import {
  DAMAGED_OUTCOMES,
  RETURN_CONDITIONS,
  condLabel,
  needsReturnReason,
  returnReceiptUrl,
  returnSchema,
  useOpenAssignments,
  type AssignmentLite,
} from './api';
import { DialogShell, Field, ReceiptLink, area, control } from './shared';

export function ReturnDialog({
  open,
  onOpenChange,
  assignment,
  onReturned,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  /** When set, the assignment is fixed; otherwise the user picks an open assignment. */
  assignment?: AssignmentLite | null;
  onReturned?: () => void;
}) {
  const qc = useQueryClient();
  const [assignmentId, setAssignmentId] = useState(assignment?.id ?? '');
  const [condition, setCondition] = useState('good');
  const [damageDetails, setDamageDetails] = useState('');
  const [outcome, setOutcome] = useState('under_repair');
  const [reason, setReason] = useState('');
  const [remarks, setRemarks] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [doneId, setDoneId] = useState<string | null>(null);

  const open_ = useOpenAssignments(open && !assignment);

  useEffect(() => {
    if (!open) return;
    setAssignmentId(assignment?.id ?? '');
    setCondition('good');
    setDamageDetails('');
    setOutcome('under_repair');
    setReason('');
    setRemarks('');
    setErrors({});
    setFormError(null);
    setDoneId(null);
  }, [open, assignment?.id]);

  const mutation = useMutation({
    mutationFn: (body: unknown) => apiPost<{ id: string }>('/returns', body),
  });

  const picked = assignment ?? open_.data?.find((a) => a.id === assignmentId) ?? null;
  const reasonNeeded = needsReturnReason(condition, outcome);

  function validate(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    const parsed = returnSchema.safeParse({
      assignmentId,
      conditionAtReturn: condition,
      damageDetails,
      damagedOutcome: outcome,
      reason,
      remarks,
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
    try {
      const res = await mutation.mutateAsync({
        assignmentId,
        conditionAtReturn: condition,
        damageDetails: condition === 'damaged' ? damageDetails.trim() : null,
        damagedOutcome: condition === 'damaged' ? outcome : null,
        reason: reasonNeeded ? reason.trim() : null,
        remarks: remarks.trim() || null,
      });
      await Promise.all(
        ['assignments', 'returns', 'assets', 'employees', 'stock'].map((k) => qc.invalidateQueries({ queryKey: [k] })),
      );
      toast.success('Return recorded');
      onReturned?.();
      setDoneId(res.id);
    } catch (err) {
      const fe = toFieldErrors(err);
      setErrors(fe);
      setFormError(Object.keys(fe).length === 0 && err instanceof ApiError ? err.message : null);
    }
  }

  if (doneId) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent>
          <DialogTitle className="text-lg font-semibold">Return recorded</DialogTitle>
          <DialogDescription className="mt-1 text-sm text-muted-foreground">
            {picked ? `${picked.assetTag} has been returned.` : 'The asset has been returned.'}
          </DialogDescription>
          <div className="mt-6 flex justify-end gap-2">
            <ReceiptLink href={returnReceiptUrl(doneId)} label="Download return receipt" />
            <Button onClick={() => onOpenChange(false)}>Done</Button>
          </div>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <>
      <DialogShell
        open={open}
        onOpenChange={onOpenChange}
        title="Record return"
        description={assignment ? `Record the return of ${assignment.assetTag} – ${assignment.assetName}.` : 'Record the return of an assigned asset.'}
        submitLabel="Record return"
        busy={mutation.isPending}
        formError={formError}
        onSubmit={validate}
      >
        {!assignment && (
          <Field id="ret-assignment" label="Assignment" error={errors.assignmentId}>
            <select id="ret-assignment" className={control} value={assignmentId} onChange={(e) => setAssignmentId(e.target.value)}>
              <option value="">Select an open assignment</option>
              {open_.data?.map((a) => (
                <option key={a.id} value={a.id}>{a.assetTag} – {a.assetName} ({a.employeeName})</option>
              ))}
            </select>
          </Field>
        )}
        <Field id="ret-condition" label="Condition at return" error={errors.conditionAtReturn}>
          <select id="ret-condition" className={control} value={condition} onChange={(e) => setCondition(e.target.value)}>
            {RETURN_CONDITIONS.map((c) => (
              <option key={c} value={c}>{condLabel(c)}</option>
            ))}
          </select>
        </Field>
        {condition === 'damaged' && (
          <>
            <Field id="ret-damage" label="Damage details" error={errors.damageDetails}>
              <textarea id="ret-damage" className={area} maxLength={2000} value={damageDetails} onChange={(e) => setDamageDetails(e.target.value)} />
            </Field>
            <Field id="ret-outcome" label="Outcome for the damaged asset" error={errors.damagedOutcome}>
              <select id="ret-outcome" className={control} value={outcome} onChange={(e) => setOutcome(e.target.value)}>
                {DAMAGED_OUTCOMES.map((o) => (
                  <option key={o} value={o}>{condLabel(o)}</option>
                ))}
              </select>
            </Field>
          </>
        )}
        {reasonNeeded && (
          <Field id="ret-reason" label="Reason" error={errors.reason}>
            <textarea id="ret-reason" className={area} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
        )}
        <Field id="ret-remarks" label="Remarks" error={errors.remarks}>
          <textarea id="ret-remarks" className={area} maxLength={1000} value={remarks} onChange={(e) => setRemarks(e.target.value)} />
        </Field>
      </DialogShell>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Confirm return"
        description={`Record ${picked?.assetTag ?? 'this asset'} as returned in ${condLabel(condition).toLowerCase()} condition?`}
        confirmLabel="Record return"
        destructive={condition === 'lost'}
        onConfirm={submit}
      />
    </>
  );
}
