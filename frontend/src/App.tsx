import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from '@/components/layout/AppShell';
import { NAV_ROUTES } from '@/routes/registry';
import { CategoriesPage } from '@/pages/settings/CategoriesPage';
import { LocationsPage } from '@/pages/settings/LocationsPage';
import { Toaster } from '@/lib/toast';
import { AuthProvider, usePermission } from '@/auth/AuthProvider';
import { RequireAuth, RequirePermission } from '@/auth/guards';
import { EmployeeDetailPage } from '@/pages/employees/EmployeeDetailPage';
import { EmployeeCreatePage, EmployeeEditPage } from '@/pages/employees/EmployeeFormPage';
import { AssetDetailPage } from '@/pages/assets/AssetDetailPage';
import { AssetCreatePage, AssetEditPage } from '@/pages/assets/AssetFormPage';
import { VendorDetailPage } from '@/pages/vendors/VendorDetailPage';
import { VendorCreatePage, VendorEditPage } from '@/pages/vendors/VendorFormPage';
import { PurchaseDetailPage } from '@/pages/purchases/PurchaseDetailPage';
import { PurchaseCreatePage } from '@/pages/purchases/PurchaseFormPage';
import { ImportPage } from '@/pages/imports/ImportPage';
import { ChangePasswordPage, ForgotPasswordPage, LoginPage, ResetPasswordPage } from '@/pages/auth/AuthPages';

export const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});

function CategoriesRoute() {
  return <CategoriesPage canManage={usePermission('categories.manage')} />;
}

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route element={<RequireAuth />}>
      <Route element={<AppShell />}>
        <Route index element={<Navigate to="/dashboard" replace />} />
        {NAV_ROUTES.map(({ key, path, component: C }) => (
          <Route key={key} path={path} element={<C />} />
        ))}
        <Route element={<RequirePermission permission="employees.view" />}>
          <Route path="/employees/:id" element={<EmployeeDetailPage />} />
        </Route>
        <Route element={<RequirePermission permission="employees.create" />}>
          <Route path="/employees/new" element={<EmployeeCreatePage />} />
        </Route>
        <Route element={<RequirePermission permission="employees.import" />}>
          <Route path="/employees/import" element={<ImportPage kind="employees" />} />
        </Route>
        <Route element={<RequirePermission permission="assets.import" />}>
          <Route path="/assets/import" element={<ImportPage kind="assets" />} />
        </Route>
        <Route element={<RequirePermission permission="employees.update" />}>
          <Route path="/employees/:id/edit" element={<EmployeeEditPage />} />
        </Route>
        <Route element={<RequirePermission permission="assets.view" />}>
          <Route path="/assets/:id" element={<AssetDetailPage />} />
        </Route>
        <Route element={<RequirePermission permission="assets.create" />}>
          <Route path="/assets/new" element={<AssetCreatePage />} />
        </Route>
        <Route element={<RequirePermission permission="assets.update" />}>
          <Route path="/assets/:id/edit" element={<AssetEditPage />} />
        </Route>
        <Route element={<RequirePermission permission="vendors.view" />}>
          <Route path="/vendors/:id" element={<VendorDetailPage />} />
        </Route>
        <Route element={<RequirePermission permission="vendors.manage" />}>
          <Route path="/vendors/new" element={<VendorCreatePage />} />
          <Route path="/vendors/:id/edit" element={<VendorEditPage />} />
        </Route>
        <Route element={<RequirePermission permission="purchases.view" />}>
          <Route path="/purchases/:id" element={<PurchaseDetailPage />} />
        </Route>
        <Route element={<RequirePermission permission="purchases.manage" />}>
          <Route path="/purchases/new" element={<PurchaseCreatePage />} />
        </Route>
        <Route path="/settings/categories" element={<CategoriesRoute />} />
        <Route path="/settings/locations" element={<LocationsPage />} />
        <Route path="/account/password" element={<ChangePasswordPage />} />
        <Route path="*" element={<Navigate to="/dashboard" replace />} />
      </Route>
      </Route>
    </Routes>
  );
}

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>{children}</AuthProvider>
      <Toaster />
    </QueryClientProvider>
  );
}
