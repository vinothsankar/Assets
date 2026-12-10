import type { ReactNode } from 'react';
import { LoadingState } from '@/components/LoadingState';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth, usePermission } from './AuthProvider';

/** Layout route: sends anonymous users to /login, remembering where they were going. */
export function RequireAuth() {
  const { status } = useAuth();
  const location = useLocation();
  if (status === 'loading') return <LoadingState />;
  if (status === 'anonymous') return <Navigate to="/login" replace state={{ from: location }} />;
  return <Outlet />;
}

export function Forbidden() {
  return (
    <div role="alert" className="p-6">
      <h1 className="text-xl font-semibold">Access denied</h1>
      <p className="mt-1 text-sm text-muted-foreground">Your role does not have permission to view this page.</p>
    </div>
  );
}

/**
 * Route guard and element wrapper. With children it wraps an element; without
 * children it acts as a layout route and renders the nested routes.
 */
export function RequirePermission({
  permission,
  children,
  fallback,
}: {
  permission: string;
  children?: ReactNode;
  fallback?: ReactNode;
}) {
  const allowed = usePermission(permission);
  if (!allowed) return <>{fallback ?? <Forbidden />}</>;
  return <>{children ?? <Outlet />}</>;
}
