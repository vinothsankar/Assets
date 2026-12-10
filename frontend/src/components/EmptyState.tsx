import type { ReactNode } from 'react';
import { Inbox } from 'lucide-react';

export function EmptyState({
  message = 'No records found.',
  action,
}: {
  message?: string;
  action?: ReactNode;
}) {
  return (
    <div role="status" className="flex flex-col items-center justify-center gap-3 py-12 text-center text-muted-foreground">
      <Inbox className="h-8 w-8" aria-hidden />
      <p>{message}</p>
      {action}
    </div>
  );
}
