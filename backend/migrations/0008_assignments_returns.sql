-- Up Migration

CREATE TABLE asset_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id uuid NOT NULL,
  asset_id uuid NOT NULL REFERENCES assets (id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES employees (id) ON DELETE RESTRICT,
  assignment_date date NOT NULL,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  assigned_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  condition_at_assignment text NOT NULL CHECK (condition_at_assignment IN ('new', 'good', 'fair', 'damaged')),
  accessories_included text,
  remarks text,
  acknowledgement_type text CHECK (acknowledgement_type IN ('typed', 'drawn')),
  acknowledgement_name text,
  acknowledgement_file_id uuid REFERENCES stored_files (id) ON DELETE RESTRICT,
  reassigned_from_assignment_id uuid REFERENCES asset_assignments (id) ON DELETE RESTRICT,
  reassignment_group_id uuid,
  returned_at timestamptz,
  exit_flag text CHECK (exit_flag IN ('return_pending', 'lost')),
  exit_flag_at timestamptz,
  exit_flag_by uuid REFERENCES users (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT asg_returned_after_assigned CHECK (returned_at IS NULL OR returned_at >= assigned_at),
  CONSTRAINT asg_lost_is_closed CHECK (exit_flag IS DISTINCT FROM 'lost' OR returned_at IS NOT NULL),
  CONSTRAINT asg_acknowledgement_complete CHECK (
    acknowledgement_type IS NULL
    OR (acknowledgement_type = 'typed' AND acknowledgement_name IS NOT NULL)
    OR (acknowledgement_type = 'drawn' AND acknowledgement_file_id IS NOT NULL))
);
CREATE UNIQUE INDEX asg_one_active_per_asset ON asset_assignments (asset_id) WHERE returned_at IS NULL;
CREATE INDEX asg_employee_open_idx ON asset_assignments (employee_id) WHERE returned_at IS NULL;
CREATE INDEX asg_employee_assigned_idx ON asset_assignments (employee_id, assigned_at DESC);
CREATE INDEX asg_asset_assigned_idx ON asset_assignments (asset_id, assigned_at DESC);
CREATE INDEX asg_assigned_at_idx ON asset_assignments (assigned_at);
CREATE INDEX asg_batch_idx ON asset_assignments (batch_id);
CREATE INDEX asg_reassignment_group_idx ON asset_assignments (reassignment_group_id)
  WHERE reassignment_group_id IS NOT NULL;

CREATE TABLE asset_returns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id uuid NOT NULL UNIQUE REFERENCES asset_assignments (id) ON DELETE RESTRICT,
  asset_id uuid NOT NULL REFERENCES assets (id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES employees (id) ON DELETE RESTRICT,
  returned_on date NOT NULL,
  returned_at timestamptz NOT NULL DEFAULT now(),
  received_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  condition_at_return text NOT NULL CHECK (condition_at_return IN ('new', 'good', 'fair', 'damaged', 'lost')),
  -- 'assigned' means the asset was reassigned onward in the same operation.
  resulting_status text NOT NULL CHECK (resulting_status IN ('available', 'under_repair', 'lost', 'retired', 'assigned')),
  accessories_returned text,
  missing_accessories text,
  damage_details text,
  remarks text,
  reassignment_group_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT returns_damage_details CHECK (condition_at_return <> 'damaged' OR damage_details IS NOT NULL)
);
CREATE INDEX returns_employee_idx ON asset_returns (employee_id, returned_at DESC);
CREATE INDEX returns_asset_idx ON asset_returns (asset_id, returned_at DESC);
CREATE INDEX returns_returned_on_idx ON asset_returns (returned_on);

CREATE TRIGGER asset_assignments_set_updated_at BEFORE UPDATE ON asset_assignments
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER asset_assignments_forbid_delete BEFORE DELETE ON asset_assignments
  FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER asset_returns_forbid_delete BEFORE DELETE ON asset_returns
  FOR EACH ROW EXECUTE FUNCTION forbid_delete();

-- At commit, assets.assigned_employee_id must equal the employee of the asset's single open
-- assignment (or NULL when there is none). Catches a service bug that updates one table only.
CREATE FUNCTION asset_assignment_consistency() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_asset uuid;
  v_actual uuid;
  v_expected uuid;
BEGIN
  IF TG_TABLE_NAME = 'assets' THEN
    v_asset := NEW.id;
  ELSE
    v_asset := NEW.asset_id;
  END IF;
  SELECT assigned_employee_id INTO v_actual FROM assets WHERE id = v_asset;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT employee_id INTO v_expected FROM asset_assignments WHERE asset_id = v_asset AND returned_at IS NULL;
  IF v_actual IS DISTINCT FROM v_expected THEN
    RAISE EXCEPTION 'assets.assigned_employee_id does not match the open assignment'
      USING ERRCODE = '23514', DETAIL = format('asset %s', v_asset);
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER asset_assignment_consistency
  AFTER INSERT OR UPDATE OF assigned_employee_id, status ON assets
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION asset_assignment_consistency();
CREATE CONSTRAINT TRIGGER asset_assignment_consistency
  AFTER INSERT OR UPDATE OF asset_id, employee_id, returned_at ON asset_assignments
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION asset_assignment_consistency();

-- Assignment and return rows are never deleted. Triggers above block it for every role;
-- this removes the privilege for itam_app as well (setup.applyGrants re-applies it).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'itam_app') THEN
    REVOKE DELETE, TRUNCATE ON TABLE asset_assignments, asset_returns FROM itam_app;
  END IF;
END;
$$;

-- Down Migration

DROP TRIGGER asset_assignment_consistency ON assets;
DROP TABLE asset_returns;
DROP TABLE asset_assignments;
DROP FUNCTION asset_assignment_consistency();
