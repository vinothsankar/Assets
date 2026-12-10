import { Menu, Moon, Sun } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/auth/AuthProvider';
import { GlobalSearch } from './GlobalSearch';
import { NotificationBell } from '@/pages/notifications/NotificationBell';

export function Topbar({
  isMobile,
  drawerOpen,
  onMenuClick,
  dark,
  onToggleTheme,
}: {
  isMobile: boolean;
  drawerOpen: boolean;
  onMenuClick: () => void;
  dark: boolean;
  onToggleTheme: () => void;
}) {
  const { logout } = useAuth();
  return (
    <header className="flex min-h-14 shrink-0 flex-wrap items-center gap-2 border-b px-2 py-2 sm:px-4">
      {isMobile && (
        <Button
          variant="ghost"
          size="icon"
          aria-label="Open menu"
          aria-expanded={drawerOpen}
          aria-controls="sidebar-drawer"
          onClick={onMenuClick}
        >
          <Menu className="h-5 w-5" />
        </Button>
      )}
      <div className="min-w-0 flex-1 md:max-w-sm md:flex-none"><GlobalSearch /></div>
      <div className="hidden flex-1 md:block" />
      <NotificationBell />
      <Link to="/account/password" className="text-sm underline">Change password</Link>
      <Button variant="outline" size="sm" onClick={() => void logout()}>Sign out</Button>
      <Button variant="ghost" size="icon" aria-label="Toggle dark mode" onClick={onToggleTheme}>
        {dark ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
      </Button>
    </header>
  );
}
