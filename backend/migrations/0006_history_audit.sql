-- Up Migration

-- Both tables are append-only and deliberately have NO foreign keys: references are plain
-- ids, so rows survive any change to the referenced tables and tests can truncate and
-- reseed business tables without touching them.

CREATE TABLE asset_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  asset_id uuid NOT NULL,
  event_type text NOT NULL CHECK (event_type IN (
    'created', 'updated', 'purchased', 'assigned', 'returned', 'reassigned', 'status_changed',
    'condition_changed', 'location_moved', 'reserved', 'released', 'repair_opened', 'repair_closed',
    'document_added', 'document_archived', 'imported')),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  actor_id uuid,
  employee_id uuid,
  from_status text,
  to_status text,
  from_location_id uuid,
  to_location_id uuid,
  ref_type text,
  ref_id uuid,
  summary text NOT NULL,
  details jsonb
);
CREATE INDEX asset_history_asset_idx ON asset_history (asset_id, occurred_at DESC, id DESC);

CREATE TABLE audit_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  user_id uuid,
  user_email text,
  action text NOT NULL,
  record_type text NOT NULL,
  record_id text,
  previous_value jsonb,
  new_value jsonb,
  remarks text,
  ip inet,
  user_agent text,
  request_id text
);
CREATE INDEX audit_logs_occurred_idx ON audit_logs (occurred_at DESC);
CREATE INDEX audit_logs_user_idx ON audit_logs (user_id, occurred_at DESC);
CREATE INDEX audit_logs_record_idx ON audit_logs (record_type, record_id);
CREATE INDEX audit_logs_action_idx ON audit_logs (action);

CREATE TRIGGER asset_history_no_update_delete BEFORE UPDATE OR DELETE ON asset_history
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER asset_history_no_truncate BEFORE TRUNCATE ON asset_history
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER audit_logs_no_update_delete BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER audit_logs_no_truncate BEFORE TRUNCATE ON audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- Privileges: itam_app may only SELECT and INSERT. scripts/db-setup re-applies this after
-- every migration run (applyGrants); this block covers a role that already exists.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'itam_app') THEN
    REVOKE UPDATE, DELETE, TRUNCATE ON TABLE asset_history, audit_logs FROM itam_app;
  END IF;
END;
$$;

-- Down Migration

DROP TABLE audit_logs;
DROP TABLE asset_history;
