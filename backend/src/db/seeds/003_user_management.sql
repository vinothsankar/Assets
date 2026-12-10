-- Idempotent: IT Admin may view and manage regular (non-admin) users. Which roles and accounts that
-- covers is decided in src/domain/userPolicy.ts; this only grants the permission keys.
-- users.delete exists for Super Admin only (granted to it by 001_rbac.sql).
INSERT INTO role_permissions (role_id, permission_key)
SELECT r.id, k.key
FROM roles r
CROSS JOIN (VALUES ('users.view'), ('users.manage')) AS k(key)
WHERE r.key = 'it_admin'
ON CONFLICT DO NOTHING;