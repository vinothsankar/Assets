import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiPost } from '@/api/client';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Button } from '@/components/ui/button';
import { toast } from '@/lib/toast';
import { EMPLOYEES_KEY, type Employee, type EmployeeAssignment, type EmployeeStatus } from '@/pages/employees/api';
import { resolutionReasonSchema, todayIso, type AssignmentLite } from './api';
import { ReturnDialog } from './ReturnDialog';

type Action = '' | 'returned' | 'return_pending' | 'lost';

const field = 'mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm';

/**
 * Status change and resignation flow. Leaving the active state asks, per open assignment,
 * whether the asset was returned, is return pending or is lost.
 */
export function StatusChangeForm({
  employee,
  assignments,
  onClose,
}: {
  employee: Employee;
  /** Open (not yet returned) assignments of the employee. */
  assignments: EmployeeAssignment[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<EmployeeStatus>(employee.status);
  const [exitDate, setExitDate] = useState(employee.exitDate ?? todayIso());
  const [reason, setReason] = useState('');
  const [actions, setActions] = useState<Record<string, Action>>({});
  const [lostReasons, setLostReasons] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [returning, setReturning] = useState<AssignmentLite | null>(null);

  const leaving = status !== 'active';
  const open = assignments.filter((a) => !a.returnedAt);
  const actionOf = (a: EmployeeAssignment): Action => actions[a.id] ?? (a.exitFlag === 'return_pending' ? 'return_pending' : '');

  const save = useMutation({
    mutationFn: (body: unknown) => apiPost<Employee>(`/employees/${employee.id}/status`, body),
  });

  function validate(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    const errs: Record<string, string> = {};
    if (leaving) {
      for (const a of open) {
        const act = actionOf(a);
        if (!act) errs[a.id] = 'Choose what happened to this asset';
        else if (act === 'returned') errs[a.id] = 'Record the return first, then continue';
        else if (act === 'lost') {
          const r = resolutionReasonSchema.safeParse(lostReasons[a.id] ?? '');
          if (!r.success) errs[a.id] = r.error.issues[0]!.message;
        }
      }
      if (reason.length > 500) errs.reason = 'Reason must be at most 500 characters';
    }
    setErrors(errs);
    if (Object.keys(errs).length === 0) setConfirmOpen(true);
  }

  async function submit() {
    const body = {
      status,
      version: employee.version,
      exitDate: leaving ? exitDate || null : null,
      reason: leaving ? reason.trim() || null : null,
      resolutions: leaving
        ? open.map((a) => {
            const action = actionOf(a) as Exclude<Action, ''>;
            return {
              assignmentId: a.id,
              action,
              reason: action === 'lost' ? (lostReasons[a.id] ?? '').trim() : undefined,
            };
          })
        : [],
    };
    try {
      await save.mutateAsync(body);
      await Promise.all(
        [EMPLOYEES_KEY[0], 'assignments', 'assets', 'stock'].map((k) => qc.invalidateQueries({ queryKey: [k] })),
      );
      toast.success('Employee status updated');
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'ASSETS_UNRESOLVED') {
        const tags = (err.details as { assetTags?: string[] } | undefined)?.assetTags ?? [];
        setMessage(`Resolve the assigned assets first: ${tags.join(', ')}`);
      } else if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        setMessage('This employee was changed by someone else. Close this dialog and reload.');
      } else {
        const fields = (err as ApiError).details as { fields?: Record<string, string> } | undefined;
        setMessage(
          fields?.fields?.exitDate ?? fields?.fields?.resolutions ?? (err instanceof ApiError ? err.message : 'Could not update the status'),
        );
      }
    }
  }

  const changed = status !== employee.status;
  return (
    <>
      <form onSubmit={validate} noValidate className="space-y-4">
        <div>
          <label htmlFor="st-status" className="text-sm font-medium">Status</label>
          <select id="st-status" className={field} value={status} onChange={(e) => setStatus(e.target.value as EmployeeStatus)}>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
            <option value="resigned">Resigned</option>
          </select>
        </div>
        {leaving && (
          <>
            <div>
              <label htmlFor="st-exit" className="text-sm font-medium">Exit date</label>
              <input id="st-exit" type="date" className={field} value={exitDate} onChange={(e) => setExitDate(e.target.value)} />
            </div>
            <div>
              <label htmlFor="st-reason" className="text-sm font-medium">Reason</label>
              <textarea
                id="st-reason"
                rows={2}
                maxLength={500}
                className={`${field} h-auto py-2`}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
              {errors.reason && <p role="alert" className="mt-1 text-sm text-red-600">{errors.reason}</p>}
            </div>
            {open.length > 0 && (
              <fieldset className="space-y-3">
                <legend className="text-sm font-medium">Assigned assets ({open.length})</legend>
                {open.map((a) => {
                  const act = actionOf(a);
                  return (
                    <div key={a.id} className="space-y-2 rounded-md border p-3" data-assignment={a.id}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-sm">{a.assetTag} – {a.assetName}</span>
                        <select
                          aria-label={`Action for ${a.assetTag}`}
                          className="h-9 rounded-md border bg-background px-2 text-sm"
                          value={act}
                          onChange={(e) => setActions((s) => ({ ...s, [a.id]: e.target.value as Action }))}
                        >
                          <option value="">Choose…</option>
                          <option value="returned">Returned</option>
                          <option value="return_pending">Return pending</option>
                          <option value="lost">Lost</option>
                        </select>
                      </div>
                      {act === 'returned' && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            setReturning({ id: a.id, assetId: a.assetId, assetTag: a.assetTag, assetName: a.assetName })
                          }
                        >
                          Record return for {a.assetTag}
                        </Button>
                      )}
                      {act === 'lost' && (
                        <input
                          aria-label={`Lost reason for ${a.assetTag}`}
                          className="h-9 w-full rounded-md border bg-background px-3 text-sm"
                          placeholder="Reason (1-500 characters)"
                          maxLength={500}
                          value={lostReasons[a.id] ?? ''}
                          onChange={(e) => setLostReasons((s) => ({ ...s, [a.id]: e.target.value }))}
                        />
                      )}
                      {errors[a.id] && <p role="alert" className="text-sm text-red-600">{errors[a.id]}</p>}
                    </div>
                  );
                })}
              </fieldset>
            )}
          </>
        )}
        {message && <p role="alert" className="text-sm text-red-600">{message}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={save.isPending || !changed}>Update status</Button>
        </div>
      </form>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Confirm status change"
        description={`Change ${employee.fullName} to ${status}?${leaving && open.length ? ` ${open.length} assigned asset(s) will be resolved as chosen.` : ''}`}
        confirmLabel="Update status"
        destructive={leaving}
        onConfirm={submit}
      />
      <ReturnDialog
        open={!!returning}
        onOpenChange={(o) => !o && setReturning(null)}
        assignment={returning}
        onReturned={() => {
          if (returning) setActions((s) => ({ ...s, [returning.id]: '' }));
        }}
      />
    </>
  );
}
