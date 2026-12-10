-- Up Migration

-- Shared trigger functions. Migrations never contain seed data.

CREATE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- Used by the append-only tables (audit_logs, asset_history). Fires for every role,
-- including the owner and superusers (unless session_replication_role=replica).
CREATE FUNCTION forbid_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = '42501';
END;
$$;

CREATE FUNCTION forbid_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'rows in % cannot be deleted', TG_TABLE_NAME USING ERRCODE = '42501';
END;
$$;

-- Down Migration

DROP FUNCTION forbid_delete();
DROP FUNCTION forbid_mutation();
DROP FUNCTION set_updated_at();
