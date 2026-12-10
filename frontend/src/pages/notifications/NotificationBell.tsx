import { useState } from 'react';
import { Bell } from 'lucide-react';
import { usePermission } from '@/auth/AuthProvider';
import { Button } from '@/components/ui/button';
import { toast } from '@/lib/toast';
import { useDismiss, useMarkRead, useNotifications } from './api';

/** Topbar bell with the unread count and a dropdown to mark notifications read or dismiss them. */
export function NotificationBell() {
  const allowed = usePermission('notifications.view');
  const [open, setOpen] = useState(false);
  const { data, isError } = useNotifications(allowed);
  const read = useMarkRead();
  const dismiss = useDismiss();
  if (!allowed) return null;

  const unread = data?.unreadCount ?? 0;
  const fail = () => toast.error('The notification could not be updated. Please try again.');

  return (
    <div className="relative">
      <Button
        variant="ghost"
        size="icon"
        aria-label={`Notifications, ${unread} unread`}
        aria-expanded={open}
        aria-haspopup="true"
        onClick={() => setOpen((o) => !o)}
      >
        <span className="relative">
          <Bell className="h-5 w-5" aria-hidden />
          {unread > 0 && (
            <span
              data-testid="bell-unread-count"
              className="absolute -right-2 -top-2 min-w-4 rounded-full bg-destructive px-1 text-center text-[10px] leading-4 text-destructive-foreground"
            >
              {unread > 99 ? '99+' : unread}
            </span>
          )}
        </span>
      </Button>
      {open && (
        <div
          role="dialog"
          aria-label="Notifications"
          className="absolute right-0 z-50 mt-1 w-80 max-w-[90vw] rounded-lg border bg-background p-3 shadow-lg"
        >
          <h2 className="mb-2 text-sm font-semibold">Notifications</h2>
          {isError ? (
            <p role="alert" className="text-sm text-muted-foreground">Notifications could not be loaded.</p>
          ) : !data || data.data.length === 0 ? (
            <p className="text-sm text-muted-foreground">No notifications.</p>
          ) : (
            <ul className="max-h-80 divide-y overflow-y-auto text-sm">
              {data.data.map((n) => (
                <li key={n.id} className="py-2">
                  <p className={n.isRead ? '' : 'font-medium'}>{n.title}</p>
                  <p className="text-muted-foreground">{n.message}</p>
                  <div className="mt-1 flex gap-2">
                    {!n.isRead && (
                      <Button size="sm" variant="outline" onClick={() => read.mutate(n.id, { onError: fail })}>
                        Mark read
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" onClick={() => dismiss.mutate(n.id, { onError: fail })}>
                      Dismiss
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
