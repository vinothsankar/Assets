import { useState } from 'react';
import { LoadingState } from '@/components/LoadingState';
import { ApiError } from '@/api/client';
import { useAuth, usePermission } from '@/auth/AuthProvider';
import { Button } from '@/components/ui/button';
import { toast } from '@/lib/toast';
import { ACTION_LABELS, useDecideApproval, usePendingApprovals } from './settingsApi';

export function ApprovalsList() {
  const { user } = useAuth();
  const canDecide = usePermission('approvals.decide');
  const { data, isLoading, error } = usePendingApprovals();
  const decide = useDecideApproval();
  const [notes, setNotes] = useState<Record<string, string>>({});

  const act = async (id: string, decision: 'approve' | 'reject') => {
    try {
      const r = await decide.mutateAsync({ id, decision, note: notes[id]?.trim() });
      if (r.status === 'failed') toast.error('The approved action could not be applied. See the request for details.');
      else toast.success(decision === 'approve' ? 'Request approved' : 'Request rejected');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not record the decision');
    }
  };

  return (
    <section aria-labelledby="approvals-heading" className="space-y-3">
      <h2 id="approvals-heading" className="text-lg font-semibold">Pending approvals</h2>
      {isLoading && <LoadingState label="Loading approvals" />}
      {error && <p role="alert" className="text-sm text-red-600">Could not load approvals.</p>}
      {data && data.data.length === 0 && <p className="text-sm text-muted-foreground">No pending approvals.</p>}
      {data && data.data.length > 0 && (
        <div className="overflow-x-auto rounded-md border">
        <table className="stack-table w-full text-sm">
          <thead>
            <tr className="border-b bg-muted text-left">
              <th className="px-3 py-2">Action</th>
              <th className="px-3 py-2">Requested by</th>
              <th className="px-3 py-2">Requested at</th>
              <th className="px-3 py-2">Note</th>
              <th>
                <span className="sr-only">Decision</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {data.data.map((a) => {
              const own = a.requestedBy === user?.id;
              return (
                <tr key={a.id} className="border-b align-top">
                  <td data-label="Action" className="px-3 py-2">{ACTION_LABELS[a.action] ?? a.action}</td>
                  <td data-label="Requested by" className="px-3 py-2">{a.requestedByEmail ?? a.requestedBy}</td>
                  <td data-label="Requested at" className="px-3 py-2">{new Date(a.requestedAt).toLocaleString()}</td>
                  <td data-label="Note" className="px-3 py-2">
                    <input
                      aria-label={`Note for ${ACTION_LABELS[a.action]}`}
                      className="h-8 w-full rounded-md border bg-background px-2"
                      maxLength={500}
                      value={notes[a.id] ?? ''}
                      disabled={!canDecide || own}
                      onChange={(e) => setNotes((n) => ({ ...n, [a.id]: e.target.value }))}
                    />
                  </td>
                  <td className="flex-wrap gap-2 px-3 py-2 sm:whitespace-nowrap">
                    {own ? (
                      <span className="text-muted-foreground">Awaiting another approver</span>
                    ) : (
                      <>
                        <Button size="sm" disabled={!canDecide || decide.isPending} onClick={() => act(a.id, 'approve')}>
                          Approve
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={!canDecide || decide.isPending}
                          onClick={() => act(a.id, 'reject')}
                        >
                          Reject
                        </Button>
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>
      )}
    </section>
  );
}
