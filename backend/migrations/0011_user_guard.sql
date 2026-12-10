-- Up Migration
-- Database-level guard: the last active Super Admin can never be deactivated, demoted or deleted,
-- whatever code or SQL does it. The advisory lock is the same one the API takes, so concurrent
-- changes (for example two Super Admins deactivating each other) are serialized.
CREATE FUNCTION users_keep_one_super_admin() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  sa uuid;
BEGIN
  SELECT id INTO sa FROM roles WHERE key = 'super_admin';
  IF OLD.role_id = sa AND OLD.is_active
     AND (TG_OP = 'DELETE' OR NEW.role_id <> sa OR NOT NEW.is_active) THEN
    PERFORM pg_advisory_xact_lock(hashtext('itam.super-admin-guard'));
    IF NOT EXISTS (SELECT 1 FROM users WHERE role_id = sa AND is_active AND id <> OLD.id) THEN
      RAISE EXCEPTION 'LAST_SUPER_ADMIN' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER users_keep_one_super_admin BEFORE UPDATE OR DELETE ON users
  FOR EACH ROW EXECUTE FUNCTION users_keep_one_super_admin();

-- Down Migration
DROP TRIGGER users_keep_one_super_admin ON users;
DROP FUNCTION users_keep_one_super_admin();