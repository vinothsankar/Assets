import { useState, type ReactNode } from 'react';
import { LoadingState } from '@/components/LoadingState';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ApiError, apiGet } from '@/api/client';
import { usePermission } from '@/auth/AuthProvider';
import { DateText } from '@/components/DateText';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { AssignDialog } from '@/pages/lifecycle/AssignDialog';
import { ReassignDialog } from '@/pages/lifecycle/ReassignDialog';
import { ReturnDialog } from '@/pages/lifecycle/ReturnDialog';
import { StatusChangeForm } from '@/pages/lifecycle/StatusChangeForm';
import { ReceiptLink } from '@/pages/lifecycle/shared';
import { assignmentReceiptUrl, type AssignmentLite } from '@/pages/lifecycle/api';
import { EMPLOYEES_KEY, type Employee, type EmployeeAssignment } from './api';

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs uppercase text-muted-foreground">{label}</dt>
      <dd className="text-sm">{children || '—'}</dd>
    </div>
  );
}

export function ExitFlag({ flag }: { flag: string | null }) {
  if (!flag) return <span>—</span>;
  const label = flag === 'return_pending' ? 'Return pending' : flag.replace(/_/g, ' ');
  return (
    <span
      data-exit-flag={flag}
      className="inline-flex rounded-full bg-orange-100 px-2 py-0.5 text-xs font-medium text-orange-900 dark:bg-orange-900/40 dark:text-orange-300"
    >
      {label}
    </span>
  );
}

function AssignmentTable({
  rows,
  history,
  actions,
}: {
  rows: EmployeeAssignment[];
  history?: boolean;
  actions?: (a: EmployeeAssignment) => ReactNode;
}) {
  return (
    <div className="overflow-x-auto rounded-md border">
      <table className="stack-table w-full text-sm">
        <thead className="bg-muted text-left">
          <tr>
            <th scope="col" className="px-3 py-2">Asset tag</th>
            <th scope="col" className="px-3 py-2">Asset</th>
            <th scope="col" className="px-3 py-2">Assigned</th>
            {history ? (
              <th scope="col" className="px-3 py-2">Returned</th>
            ) : (
              <th scope="col" className="px-3 py-2">Exit flag</th>
            )}
            {actions && <th scope="col" className="px-3 py-2"><span className="sr-only">Actions</span></th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((a) => (
            <tr key={a.id} className="border-t">
              <td data-label="Asset tag" className="px-3 py-2">{a.assetTag}</td>
              <td data-label="Asset" className="px-3 py-2">{a.assetName}</td>
              <td data-label="Assigned" className="px-3 py-2"><DateText value={a.assignmentDate} /></td>
              <td data-label={history ? 'Returned' : 'Exit flag'} className="px-3 py-2">
                {history ? (
                  a.returnedAt ? <DateText value={a.returnedAt} /> : <span>Not returned</span>
                ) : (
                  <ExitFlag flag={a.exitFlag} />
                )}
              </td>
              {actions && <td className="px-3 py-2"><div className="flex flex-wrap gap-2">{actions(a)}</div></td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function EmployeeDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const canUpdate = usePermission('employees.update');
  const canStatus = usePermission('employees.status');
  const canAssign = usePermission('assignments.create');
  const canViewAssignments = usePermission('assignments.view');
  const canReturn = usePermission('returns.create');
  const canReassign = usePermission('reassignments.create');
  const [statusOpen, setStatusOpen] = useState(false);
  const [assignOpen, setAssignOpen] = useState(false);
  const [returning, setReturning] = useState<AssignmentLite | null>(null);
  const [reassigning, setReassigning] = useState<AssignmentLite | null>(null);

  const emp = useQuery({
    queryKey: [...EMPLOYEES_KEY, id],
    queryFn: ({ signal }) => apiGet<Employee>(`/employees/${id}`, undefined, signal),
  });
  const current = useQuery({
    queryKey: [...EMPLOYEES_KEY, id, 'assets'],
    queryFn: ({ signal }) => apiGet<{ data: EmployeeAssignment[] }>(`/employees/${id}/assets`, undefined, signal),
  });
  const history = useQuery({
    queryKey: [...EMPLOYEES_KEY, id, 'assignments'],
    queryFn: ({ signal }) =>
      apiGet<{ data: EmployeeAssignment[] }>(`/employees/${id}/assignments`, undefined, signal),
  });

  if (emp.isLoading) return <LoadingState />;
  if (emp.error || !emp.data) {
    const notFound = emp.error instanceof ApiError && emp.error.status === 404;
    return (
      <div role="alert" className="space-y-2">
        <p className="text-sm text-red-600">{notFound ? 'Employee not found.' : 'Could not load the employee.'}</p>
        <Link className="text-sm text-primary underline" to="/employees">Back to employees</Link>
      </div>
    );
  }
  const e = emp.data;
  const flagged = (current.data?.data ?? []).filter((a) => a.exitFlag).length;

  return (
    <div className="space-y-6">
      <div className="page-header">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <h1 className="text-2xl font-semibold">{e.fullName}</h1>
          <StatusBadge kind="employeeStatus" value={e.status} />
          {flagged > 0 && <ExitFlag flag="return_pending" />}
        </div>
        <div className="page-actions">
          {canUpdate && <Button variant="outline" onClick={() => navigate(`/employees/${e.id}/edit`)}>Edit</Button>}
          {canAssign && e.status === 'active' && <Button onClick={() => setAssignOpen(true)}>Assign assets</Button>}
          {canStatus && <Button variant="outline" onClick={() => setStatusOpen(true)}>Change status</Button>}
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 lg:grid-cols-3">
        <Detail label="Employee code">{e.employeeCode}</Detail>
        <Detail label="Work email">{e.workEmail}</Detail>
        <Detail label="Contact number">{e.contactNumber}</Detail>
        <Detail label="Department">{e.department}</Detail>
        <Detail label="Designation">{e.designation}</Detail>
        <Detail label="Office location">{e.location}</Detail>
        <Detail label="Joining date"><DateText value={e.joiningDate} /></Detail>
        <Detail label="Exit date"><DateText value={e.exitDate} /></Detail>
        <Detail label="Status reason">{e.statusReason}</Detail>
        <Detail label="Remarks">{e.remarks}</Detail>
      </dl>

      <section aria-labelledby="cur-assets" className="space-y-2">
        <h2 id="cur-assets" className="text-lg font-semibold">Current assets</h2>
        {current.isLoading ? (
          <LoadingState />
        ) : current.error ? (
          <p role="alert" className="text-sm text-red-600">Could not load current assets.</p>
        ) : current.data!.data.length === 0 ? (
          <p className="text-sm text-muted-foreground">No assets are currently assigned.</p>
        ) : (
          <AssignmentTable
            rows={current.data!.data}
            actions={(a) => {
              const lite: AssignmentLite = {
                id: a.id,
                assetId: a.assetId,
                assetTag: a.assetTag,
                assetName: a.assetName,
                employeeId: e.id,
                employeeName: e.fullName,
              };
              return (
                <>
                  {canViewAssignments && <ReceiptLink href={assignmentReceiptUrl(a.id)} label={`Receipt ${a.assetTag}`} />}
                  {canReturn && (
                    <Button size="sm" variant="outline" aria-label={`Return ${a.assetTag}`} onClick={() => setReturning(lite)}>
                      Return
                    </Button>
                  )}
                  {canReassign && (
                    <Button size="sm" variant="outline" aria-label={`Reassign ${a.assetTag}`} onClick={() => setReassigning(lite)}>
                      Reassign
                    </Button>
                  )}
                </>
              );
            }}
          />
        )}
      </section>

      <section aria-labelledby="asg-history" className="space-y-2">
        <h2 id="asg-history" className="text-lg font-semibold">Assignment history</h2>
        {history.isLoading ? (
          <LoadingState />
        ) : history.error ? (
          <p role="alert" className="text-sm text-red-600">Could not load assignment history.</p>
        ) : history.data!.data.length === 0 ? (
          <p className="text-sm text-muted-foreground">No assignment history.</p>
        ) : (
          <AssignmentTable rows={history.data!.data} history />
        )}
      </section>

      <Dialog open={statusOpen} onOpenChange={setStatusOpen}>
        <DialogContent>
          <DialogTitle className="text-lg font-semibold">Change status</DialogTitle>
          <DialogDescription className="sr-only">Activate, deactivate or resign the employee</DialogDescription>
          <div className="mt-4">
            {statusOpen && (
              <StatusChangeForm
                employee={e}
                assignments={(current.data?.data ?? []).filter((a) => !a.returnedAt)}
                onClose={() => setStatusOpen(false)}
              />
            )}
          </div>
        </DialogContent>
      </Dialog>
      {canAssign && (
        <AssignDialog open={assignOpen} onOpenChange={setAssignOpen} employeeId={e.id} employeeName={e.fullName} />
      )}
      {canReturn && (
        <ReturnDialog open={!!returning} onOpenChange={(o) => !o && setReturning(null)} assignment={returning} />
      )}
      {canReassign && <ReassignDialog assignment={reassigning} onOpenChange={(o) => !o && setReassigning(null)} />}
    </div>
  );
}
