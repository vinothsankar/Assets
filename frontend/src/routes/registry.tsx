import type { ComponentType } from 'react';
import {
  LayoutDashboard,
  Users,
  Laptop,
  ClipboardList,
  Undo2,
  Boxes,
  Store,
  ShoppingCart,
  BarChart3,
  ScrollText,
  UserCog,
  Settings,
  type LucideIcon,
} from 'lucide-react';
import { RequirePermission } from '@/auth/guards';
import { EmployeesPage } from '@/pages/employees/EmployeesPage';
import { AssetsPage } from '@/pages/assets/AssetsPage';
import { DashboardPage } from '@/pages/dashboard/DashboardPage';
import { SettingsPage } from '@/pages/settings/SettingsPage';
import { VendorsPage } from '@/pages/vendors/VendorsPage';
import { PurchasesPage } from '@/pages/purchases/PurchasesPage';
import { StockPage } from '@/pages/stock/StockPage';
import { AssignmentsPage } from '@/pages/lifecycle/AssignmentsPage';
import { ReturnsPage } from '@/pages/lifecycle/ReturnsPage';
import { ReportsPage } from '@/pages/reports/ReportsPage';
import { AuditLogsPage } from '@/pages/audit/AuditLogsPage';
import { UsersPage } from '@/pages/users/UsersPage';

const UsersRoute: ComponentType = () => (
  <RequirePermission permission="users.view">
    <UsersPage />
  </RequirePermission>
);

const AuditLogsRoute: ComponentType = () => (
  <RequirePermission permission="audit.view">
    <AuditLogsPage />
  </RequirePermission>
);

const ReportsRoute: ComponentType = () => (
  <RequirePermission permission="reports.view">
    <ReportsPage />
  </RequirePermission>
);

const AssignmentsRoute: ComponentType = () => (
  <RequirePermission permission="assignments.view">
    <AssignmentsPage />
  </RequirePermission>
);

const ReturnsRoute: ComponentType = () => (
  <RequirePermission permission="returns.view">
    <ReturnsPage />
  </RequirePermission>
);

const EmployeesRoute: ComponentType = () => (
  <RequirePermission permission="employees.view">
    <EmployeesPage />
  </RequirePermission>
);

const DashboardRoute: ComponentType = () => (
  <RequirePermission permission="dashboard.view">
    <DashboardPage />
  </RequirePermission>
);

const AssetsRoute: ComponentType = () => (
  <RequirePermission permission="assets.view">
    <AssetsPage />
  </RequirePermission>
);

const VendorsRoute: ComponentType = () => (
  <RequirePermission permission="vendors.view">
    <VendorsPage />
  </RequirePermission>
);

const PurchasesRoute: ComponentType = () => (
  <RequirePermission permission="purchases.view">
    <PurchasesPage />
  </RequirePermission>
);

const StockRoute: ComponentType = () => (
  <RequirePermission permission="stock.view">
    <StockPage />
  </RequirePermission>
);

export interface RouteDef {
  key: string;
  label: string;
  path: string;
  icon: LucideIcon;
  component: ComponentType;
}

/** The 12 sidebar items, in required order (Req 15.1). Later tasks swap in real pages. */
export const NAV_ROUTES: readonly RouteDef[] = [
  { key: 'dashboard', label: 'Dashboard', path: '/dashboard', icon: LayoutDashboard, component: DashboardRoute },
  { key: 'employees', label: 'Employees', path: '/employees', icon: Users, component: EmployeesRoute },
  { key: 'assets', label: 'Assets', path: '/assets', icon: Laptop, component: AssetsRoute },
  { key: 'assignments', label: 'Asset Assignments', path: '/assignments', icon: ClipboardList, component: AssignmentsRoute },
  { key: 'returns', label: 'Asset Returns', path: '/returns', icon: Undo2, component: ReturnsRoute },
  { key: 'stock', label: 'Office Stock', path: '/stock', icon: Boxes, component: StockRoute },
  { key: 'vendors', label: 'Vendors', path: '/vendors', icon: Store, component: VendorsRoute },
  { key: 'purchases', label: 'Purchases', path: '/purchases', icon: ShoppingCart, component: PurchasesRoute },
  { key: 'reports', label: 'Reports', path: '/reports', icon: BarChart3, component: ReportsRoute },
  { key: 'audit-logs', label: 'Audit Logs', path: '/audit-logs', icon: ScrollText, component: AuditLogsRoute },
  { key: 'users', label: 'User Management', path: '/users', icon: UserCog, component: UsersRoute },
  { key: 'settings', label: 'Settings', path: '/settings', icon: Settings, component: SettingsPage },
];
