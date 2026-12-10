import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiPost, toFieldErrors, type FieldErrors } from '@/api/client';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { toast } from '@/lib/toast';
import {
  ASSIGN_CONDITIONS,
  condLabel,
  reassignSchema,
  todayIso,
  useActiveEmployeeOptions,
  type AssignmentLite,
} from './api';
import { DialogShell, Field, area, control } from './shared';

export function ReassignDialog({
  assignment,
  onOpenChange,
}: {
  assignment: AssignmentLite | null;
  onOpenChange: (o: boolean) => void;
}) {
  const qc = useQueryClient();
  const open = !!assignment;
  const [newEmployeeId, setNewEmployeeId] = useState('');
  const [condition, setCondition] = useState('good');
  const [damage, setDamage] = useState('');
  const [date, setDate] = useState(todayIso());
  const [accessories, setAccessories] = useState('');
  const [remarks, setRemarks] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const employees = useActiveEmployeeOptions(open);

  useEffect(() => {
    if (!assignment) return;
    setNewEmployeeId('');
    setCondition('good');
    setDamage('');
    setDate(todayIso());
    setAccessories('');
    setRemarks('');
    setErrors({});
    setFormError(null);
  }, [assignment?.id]);

  const mutation = useMutation({ mutationFn: (body: unknown) => apiPost('/reassignments', body) });
  const targets = (employees.data ?? []).filter((e) => e.id !== assignment?.employeeId);
  const target = targets.find((e) => e.id === newEmployeeId);

  function validate(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    const parsed = reassignSchema.safeParse({
      newEmployeeId,
      conditionAtReturn: condition,
      damageDetails: damage,
      assignmentDate: date,
      accessoriesIncluded: accessories,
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
    if (!assignment) return;
    try {
      await mutation.mutateAsync({
        assetId: assignment.assetId,
        assignmentId: assignment.id,
        newEmployeeId,
        conditionAtReturn: condition,
        damageDetails: condition === 'damaged' ? damage.trim() : null,
        assignmentDate: date,
        accessoriesIncluded: accessories.trim() || null,
        remarks: remarks.trim() || null,
      });
      await Promise.all(
        ['assignments', 'returns', 'assets', 'employees', 'stock'].map((k) => qc.invalidateQueries({ queryKey: [k] })),
      );
      toast.success('Asset reassigned');
      onOpenChange(false);
    } catch (err) {
      const fe = toFieldErrors(err);
      if (err instanceof ApiError && err.code === 'EMPLOYEE_NOT_ACTIVE') fe.newEmployeeId = err.message;
      setErrors(fe);
      setFormError(Object.keys(fe).length === 0 && err instanceof ApiError ? err.message : null);
    }
  }

  return (
    <>
      <DialogShell
        open={open}
        onOpenChange={onOpenChange}
        title="Reassign asset"
        description={
          assignment
            ? `Return ${assignment.assetTag} – ${assignment.assetName}${assignment.employeeName ? ` from ${assignment.employeeName}` : ''} and assign it to another employee.`
            : ''
        }
        submitLabel="Reassign"
        busy={mutation.isPending}
        formError={formError}
        onSubmit={validate}
      >
        <Field id="rea-employee" label="New employee" error={errors.newEmployeeId}>
          <select id="rea-employee" className={control} value={newEmployeeId} onChange={(e) => setNewEmployeeId(e.target.value)}>
            <option value="">Select an employee</option>
            {targets.map((m) => (
              <option key={m.id} value={m.id}>{m.fullName}</option>
            ))}
          </select>
        </Field>
        <Field id="rea-condition" label="Condition at return" error={errors.conditionAtReturn}>
          <select id="rea-condition" className={control} value={condition} onChange={(e) => setCondition(e.target.value)}>
            {ASSIGN_CONDITIONS.map((c) => (
              <option key={c} value={c}>{condLabel(c)}</option>
            ))}
          </select>
        </Field>
        {condition === 'damaged' && (
          <Field id="rea-damage" label="Damage details" error={errors.damageDetails}>
            <textarea id="rea-damage" className={area} maxLength={2000} value={damage} onChange={(e) => setDamage(e.target.value)} />
          </Field>
        )}
        <Field id="rea-date" label="Assignment date" error={errors.assignmentDate}>
          <input id="rea-date" type="date" max={todayIso()} className={control} value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field id="rea-accessories" label="Accessories included" error={errors.accessoriesIncluded}>
          <textarea id="rea-accessories" className={area} maxLength={1000} value={accessories} onChange={(e) => setAccessories(e.target.value)} />
        </Field>
        <Field id="rea-remarks" label="Remarks" error={errors.remarks}>
          <textarea id="rea-remarks" className={area} maxLength={1000} value={remarks} onChange={(e) => setRemarks(e.target.value)} />
        </Field>
      </DialogShell>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Confirm reassignment"
        description={`Reassign ${assignment?.assetTag ?? 'this asset'} to ${target?.fullName ?? 'the selected employee'}?`}
        confirmLabel="Reassign"
        onConfirm={submit}
      />
    </>
  );
}
