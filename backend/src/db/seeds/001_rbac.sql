-- Idempotent seed: permission keys, the four fixed roles and their permission sets.
-- Role permissions are inserted only for roles created by this run; super_admin always
-- receives every permission key.

INSERT INTO permissions (key, group_name, description) VALUES
  ('dashboard.view', 'dashboard', 'View the dashboard'),
  ('employees.view', 'employees', 'View employees'),
  ('employees.create', 'employees', 'Create employees'),
  ('employees.update', 'employees', 'Edit employees'),
  ('employees.status', 'employees', 'Change employee status'),
  ('employees.import', 'employees', 'Bulk import employees'),
  ('departments.manage', 'departments', 'Manage departments'),
  ('categories.view', 'categories', 'View asset categories'),
  ('categories.manage', 'categories', 'Manage asset categories'),
  ('locations.view', 'locations', 'View locations'),
  ('locations.manage', 'locations', 'Manage locations'),
  ('assets.view', 'assets', 'View assets'),
  ('assets.create', 'assets', 'Create assets'),
  ('assets.update', 'assets', 'Edit assets'),
  ('assets.status', 'assets', 'Change asset status'),
  ('assets.bulk_update', 'assets', 'Bulk update assets'),
  ('assets.import', 'assets', 'Bulk import assets'),
  ('documents.view', 'documents', 'View and download documents'),
  ('documents.upload', 'documents', 'Upload documents'),
  ('documents.archive', 'documents', 'Archive documents'),
  ('vendors.view', 'vendors', 'View vendors'),
  ('vendors.manage', 'vendors', 'Manage vendors'),
  ('purchases.view', 'purchases', 'View purchases'),
  ('purchases.manage', 'purchases', 'Manage purchases'),
  ('assignments.view', 'assignments', 'View assignments'),
  ('assignments.create', 'assignments', 'Assign assets'),
  ('returns.view', 'returns', 'View returns'),
  ('returns.create', 'returns', 'Record returns'),
  ('reassignments.create', 'reassignments', 'Reassign assets'),
  ('stock.view', 'stock', 'View office stock'),
  ('stock.manage', 'stock', 'Reserve, release and move stock'),
  ('reports.view', 'reports', 'View non-financial reports'),
  ('reports.financial', 'reports', 'View purchase and price reports'),
  ('reports.export', 'reports', 'Export reports'),
  ('audit.view', 'audit', 'View audit logs'),
  ('audit.export', 'audit', 'Export audit logs'),
  ('users.view', 'users', 'View users'),
  ('users.manage', 'users', 'Manage users'),
  ('users.delete', 'users', 'Delete users'),
  ('roles.view', 'roles', 'View roles and permissions'),
  ('roles.manage', 'roles', 'Manage role permissions'),
  ('settings.view', 'settings', 'View settings'),
  ('settings.manage', 'settings', 'Manage settings'),
  ('notifications.view', 'notifications', 'View notifications'),
  ('notifications.manage', 'notifications', 'Refresh notifications and set thresholds'),
  ('approvals.view', 'approvals', 'View approval requests'),
  ('approvals.decide', 'approvals', 'Approve or reject approval requests')
ON CONFLICT (key) DO UPDATE SET group_name = EXCLUDED.group_name, description = EXCLUDED.description;

WITH new_roles AS (
  INSERT INTO roles (key, name, description, is_system) VALUES
    ('super_admin', 'Super Admin', 'Full access, including users and settings', true),
    ('it_admin', 'IT Admin', 'Day-to-day asset operations', true),
    ('it_manager', 'IT Manager', 'Read-only oversight and approvals', true),
    ('viewer', 'Viewer', 'Read-only dashboard, summaries and safe reports', true)
  ON CONFLICT (key) DO NOTHING
  RETURNING id, key
)
INSERT INTO role_permissions (role_id, permission_key)
SELECT r.id, p.permission_key
FROM new_roles r
JOIN (VALUES
  ('it_admin', ARRAY[
    'dashboard.view',
    'employees.view', 'employees.create', 'employees.update', 'employees.status', 'employees.import',
    'departments.manage', 'categories.view', 'categories.manage', 'locations.view', 'locations.manage',
    'assets.view', 'assets.create', 'assets.update', 'assets.status', 'assets.bulk_update', 'assets.import',
    'documents.view', 'documents.upload', 'documents.archive',
    'vendors.view', 'vendors.manage', 'purchases.view', 'purchases.manage',
    'assignments.view', 'assignments.create', 'returns.view', 'returns.create', 'reassignments.create',
    'stock.view', 'stock.manage',
    'reports.view', 'reports.financial', 'reports.export',
    'notifications.view', 'approvals.view'
  ]),
  ('it_manager', ARRAY[
    'dashboard.view', 'employees.view', 'categories.view', 'locations.view', 'assets.view',
    'documents.view', 'vendors.view', 'purchases.view', 'assignments.view', 'returns.view', 'stock.view',
    'reports.view', 'reports.financial', 'reports.export',
    'audit.view', 'notifications.view', 'approvals.view', 'approvals.decide'
  ]),
  ('viewer', ARRAY[
    'dashboard.view', 'employees.view', 'categories.view', 'locations.view', 'assets.view', 'stock.view',
    'reports.view', 'reports.export', 'notifications.view'
  ])
) AS p0(role_key, perms) ON p0.role_key = r.key
CROSS JOIN LATERAL unnest(p0.perms) AS p(permission_key)
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_key)
SELECT r.id, p.key FROM roles r CROSS JOIN permissions p WHERE r.key = 'super_admin'
ON CONFLICT DO NOTHING;
