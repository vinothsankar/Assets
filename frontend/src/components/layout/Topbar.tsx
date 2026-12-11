import { KeyRound, LogOut, Menu, Moon, Sun } from 'lucide-react';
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
    <header className="flex shrink-0 flex-wrap items-center gap-x-1 gap-y-2 border-b bg-background px-2 py-2 sm:px-4 md:flex-nowrap md:gap-x-2">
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
      {isMobile && <span className="mr-auto text-base font-semibold">IT Assets</span>}
      {/* On phones the search gets its own full-width row; from tablet up it sits in the bar. */}
      <div className="order-last w-full min-w-0 md:order-none md:w-auto md:max-w-sm md:flex-1">
        <GlobalSearch />
      </div>
      {!isMobile && <div className="flex-1" />}
      <NotificationBell />
      <Button asChild variant="ghost" size="icon" className="lg:w-auto lg:px-3">
        <Link to="/account/password" aria-label="Change password" title="Change password">
          <KeyRound className="h-5 w-5 lg:hidden" aria-hidden />
          <span className="hidden text-sm underline lg:inline">Change password</span>
        </Link>
      </Button>
      <Button variant="ghost" size="icon" aria-label="Toggle dark mode" onClick={onToggleTheme}>
        {dark ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
      </Button>
      <Button variant="outline" size="icon" className="lg:w-auto lg:px-4" aria-label="Sign out" title="Sign out" onClick={() => void logout()}>
        <LogOut className="h-5 w-5 lg:hidden" aria-hidden />
        <span className="hidden lg:inline">Sign out</span>
      </Button>
    </header>
  );
}