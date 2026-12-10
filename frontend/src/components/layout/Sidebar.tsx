import { NavLink } from 'react-router-dom';
import { NAV_ROUTES } from '@/routes/registry';
import { useAuth } from '@/auth/AuthProvider';
import { NAV_PERMISSIONS } from '@/auth/navPermissions';
import { cn } from '@/lib/utils';

export function SidebarNav({ onNavigate }: { onNavigate?: () => void }) {
  const { permissions } = useAuth();
  const visible = NAV_ROUTES.filter((r) => {
    const need = NAV_PERMISSIONS[r.key];
    return !need || permissions.has(need);
  });
  return (
    <nav aria-label="Main navigation" className="flex-1 overflow-y-auto p-2">
      <ul className="space-y-1">
        {visible.map(({ key, label, path, icon: Icon }) => (
          <li key={key}>
            <NavLink
              to={path}
              onClick={onNavigate}
              className={({ isActive }) =>
                cn(
                  'flex items-center gap-3 rounded-md px-3 py-2 text-sm hover:bg-muted',
                  isActive && 'bg-muted font-medium text-primary',
                )
              }
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden />
              <span>{label}</span>
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/**
 * Fixed sidebar on wider viewports. On mobile (<= 767px) it is a drawer that is
 * closed by default and opened from the Topbar menu button (Req 15.12).
 */
export function Sidebar({
  isMobile,
  open,
  onOpenChange,
}: {
  isMobile: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  if (!isMobile) {
    return (
      <aside data-testid="sidebar" className="flex w-60 shrink-0 flex-col border-r bg-background">
        <div className="px-4 py-4 text-lg font-semibold">IT Assets</div>
        <SidebarNav />
      </aside>
    );
  }
  return (
    <>
      {open && (
        <div
          data-testid="sidebar-backdrop"
          className="fixed inset-0 z-30 bg-black/50"
          onClick={() => onOpenChange(false)}
        />
      )}
      <aside
        id="sidebar-drawer"
        data-testid="sidebar"
        aria-hidden={!open}
        // `hidden` while closed keeps links out of the tab order and accessibility tree.
        className={cn(
          'fixed inset-y-0 left-0 z-40 w-64 flex-col border-r bg-background',
          open ? 'flex' : 'hidden',
        )}
      >
        <div className="px-4 py-4 text-lg font-semibold">IT Assets</div>
        <SidebarNav onNavigate={() => onOpenChange(false)} />
      </aside>
    </>
  );
}
