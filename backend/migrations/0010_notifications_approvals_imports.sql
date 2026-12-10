-- Up Migration

-- Report and filter indexes (status, category, location, warranty expiry, assignment by
-- employee and asset, history by asset) already exist in 0005, 0006 and 0008:
--   assets_status_idx, assets_category_status_idx, assets_office_location_idx,
--   assets_storage_location_idx, assets_warranty_expiry_idx, asg_employee_assigned_idx,
--   asg_asset_assigned_idx, asset_history_asset_idx.
-- Only indexes for the new tables are created here. No FKs point from audit tables.

CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type text NOT NULL CHECK (type IN ('warranty_expiring', 'warranty_expired', 'pending_return',
    'resigned_with_assets', 'under_repair', 'low_stock', 'missing_info')),
  severity text NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'critical')),
  dedupe_key text NOT NULL,
  title text NOT NULL,
  message text NOT NULL,
  ref_type text,
  ref_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
-- One unresolved notification per condition; a resolved one may be followed by a new one.
CREATE UNIQUE INDEX notifications_dedupe_open_uq ON notifications (dedupe_key) WHERE resolved_at IS NULL;
CREATE INDEX notifications_type_open_idx ON notifications (type) WHERE resolved_at IS NULL;
CREATE INDEX notifications_created_idx ON notifications (created_at DESC, id DESC);

CREATE TABLE notification_states (
  notification_id uuid NOT NULL REFERENCES notifications (id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  read_at timestamptz,
  dismissed_at timestamptz,
  PRIMARY KEY (notification_id, user_id)
);
CREATE INDEX notification_states_user_idx ON notification_states (user_id);

CREATE TABLE import_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('assets', 'employees')),
  uploaded_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  original_name text NOT NULL,
  status text NOT NULL DEFAULT 'previewed' CHECK (status IN ('previewed', 'committed', 'expired', 'discarded')),
  rows jsonb NOT NULL,
  errors jsonb NOT NULL,
  summary jsonb NOT NULL,
  committed_at timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX import_batches_uploader_idx ON import_batches (uploaded_by, created_at DESC);
CREATE INDEX import_batches_expiry_idx ON import_batches (expires_at) WHERE status = 'previewed';

CREATE TABLE approval_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  action text NOT NULL CHECK (action IN ('retire', 'mark_lost', 'bulk_update')),
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'failed')),
  requested_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid REFERENCES users (id) ON DELETE RESTRICT,
  decided_at timestamptz,
  decision_note text,
  result jsonb,
  CONSTRAINT approvals_decider_differs CHECK (decided_by IS NULL OR decided_by <> requested_by)
);
CREATE INDEX approvals_status_idx ON approval_requests (status, requested_at DESC);
CREATE INDEX approvals_requester_idx ON approval_requests (requested_by, requested_at DESC);

CREATE TRIGGER notifications_set_updated_at BEFORE UPDATE ON notifications
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Down Migration

DROP TABLE approval_requests;
DROP TABLE import_batches;
DROP TABLE notification_states;
DROP TABLE notifications;
