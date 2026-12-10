import { useEffect, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { Sidebar } from './Sidebar';
import { Topbar } from './Topbar';
import { applyTheme, readStoredDark } from '@/lib/theme';
import { MOBILE_QUERY, useMediaQuery } from '@/hooks/useMediaQuery';

function useTheme() {
  const [dark, setDark] = useState(readStoredDark);
  useEffect(() => applyTheme(dark), [dark]);
  return [dark, () => setDark((d) => !d)] as const;
}

export function AppShell() {
  const isMobile = useMediaQuery(MOBILE_QUERY);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [dark, toggleTheme] = useTheme();
  const { pathname } = useLocation();

  // Drawer is closed by default and whenever the viewport crosses the breakpoint or route changes.
  useEffect(() => setDrawerOpen(false), [isMobile, pathname]);

  return (
    <div className="flex h-full overflow-hidden">
      <Sidebar isMobile={isMobile} open={drawerOpen} onOpenChange={setDrawerOpen} />
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar
          isMobile={isMobile}
          drawerOpen={drawerOpen}
          onMenuClick={() => setDrawerOpen((o) => !o)}
          dark={dark}
          onToggleTheme={toggleTheme}
        />
        <main className="min-w-0 flex-1 overflow-auto p-4 md:p-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
