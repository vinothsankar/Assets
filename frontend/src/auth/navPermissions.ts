/** Permission required to see each sidebar item (Req 12.7). Items not listed are always shown. */
export const NAV_PERMISSIONS: Record<string, string> = {
  dashboard: 'dashboard.view',
  employees: 'employees.view',
  assets: 'assets.view',
  assignments: 'assignments.view',
  returns: 'returns.view',
  stock: 'stock.view',
  vendors: 'vendors.view',
  purchases: 'purchases.view',
  reports: 'reports.view',
  'audit-logs': 'audit.view',
  users: 'users.view',
  settings: 'settings.view',
};
