-- Up Migration

CREATE TABLE assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_tag text NOT NULL UNIQUE,
  category_id uuid NOT NULL REFERENCES asset_categories (id) ON DELETE RESTRICT,
  name text NOT NULL,
  brand text,
  model text,
  serial_number text CHECK (serial_number IS NULL OR serial_number <> ''),
  specifications text,
  description text,
  condition text NOT NULL CHECK (condition IN ('new', 'good', 'fair', 'damaged')),
  status text NOT NULL DEFAULT 'available'
    CHECK (status IN ('available', 'assigned', 'reserved', 'under_repair', 'lost', 'retired')),
  status_reason text,
  assigned_employee_id uuid REFERENCES employees (id) ON DELETE RESTRICT,
  office_location_id uuid REFERENCES asset_locations (id) ON DELETE RESTRICT,
  storage_location_id uuid REFERENCES asset_locations (id) ON DELETE RESTRICT,
  warranty_start date,
  warranty_expiry date,
  remarks text,
  created_by uuid REFERENCES users (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1,
  CONSTRAINT assets_assigned_iff_employee CHECK ((status = 'assigned') = (assigned_employee_id IS NOT NULL)),
  CONSTRAINT assets_warranty_range CHECK (
    warranty_expiry IS NULL OR warranty_start IS NULL OR warranty_expiry >= warranty_start),
  CONSTRAINT assets_reason_for_lost_retired CHECK (
    status NOT IN ('lost', 'retired') OR (status_reason IS NOT NULL AND btrim(status_reason) <> ''))
);
CREATE UNIQUE INDEX assets_serial_uq ON assets (lower(serial_number)) WHERE serial_number IS NOT NULL;
CREATE INDEX assets_category_status_idx ON assets (category_id, status);
CREATE INDEX assets_status_idx ON assets (status);
CREATE INDEX assets_office_location_idx ON assets (office_location_id);
CREATE INDEX assets_storage_location_idx ON assets (storage_location_id);
CREATE INDEX assets_assigned_employee_idx ON assets (assigned_employee_id)
  WHERE assigned_employee_id IS NOT NULL;
CREATE INDEX assets_warranty_expiry_idx ON assets (warranty_expiry) WHERE warranty_expiry IS NOT NULL;
CREATE INDEX assets_brand_idx ON assets (lower(brand));
CREATE INDEX assets_model_idx ON assets (lower(model));
CREATE INDEX assets_created_idx ON assets (created_at DESC);

CREATE TRIGGER assets_set_updated_at BEFORE UPDATE ON assets
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER assets_forbid_delete BEFORE DELETE ON assets
  FOR EACH ROW EXECUTE FUNCTION forbid_delete();

-- Allowed status moves. Rows are seeded (src/db/seeds), never created by a migration.
CREATE TABLE asset_status_transitions (
  from_status text NOT NULL,
  to_status text NOT NULL,
  PRIMARY KEY (from_status, to_status),
  CHECK (from_status IN ('available', 'assigned', 'reserved', 'under_repair', 'lost', 'retired')),
  CHECK (to_status IN ('available', 'assigned', 'reserved', 'under_repair', 'lost', 'retired')),
  CHECK (from_status <> to_status)
);

CREATE FUNCTION assets_status_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> OLD.status AND NOT EXISTS (
    SELECT 1 FROM asset_status_transitions t
    WHERE t.from_status = OLD.status AND t.to_status = NEW.status
  ) THEN
    RAISE EXCEPTION 'ILLEGAL_STATUS_TRANSITION' USING ERRCODE = 'P0001',
      DETAIL = format('%s -> %s', OLD.status, NEW.status);
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER assets_status_guard BEFORE UPDATE OF status ON assets
  FOR EACH ROW EXECUTE FUNCTION assets_status_guard();

-- The tag and its category are baked into the physical label and never change.
CREATE FUNCTION assets_immutable_cols() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.asset_tag <> OLD.asset_tag OR NEW.category_id <> OLD.category_id THEN
    RAISE EXCEPTION 'asset_tag and category_id are immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER assets_immutable_cols BEFORE UPDATE ON assets
  FOR EACH ROW EXECUTE FUNCTION assets_immutable_cols();

-- A category code is part of every issued tag; it cannot change once any asset exists.
CREATE FUNCTION asset_categories_code_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.code <> OLD.code AND EXISTS (SELECT 1 FROM assets WHERE category_id = OLD.id) THEN
    RAISE EXCEPTION 'category code cannot change once assets exist' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER asset_categories_code_immutable BEFORE UPDATE OF code ON asset_categories
  FOR EACH ROW EXECUTE FUNCTION asset_categories_code_immutable();

-- Down Migration

DROP TRIGGER asset_categories_code_immutable ON asset_categories;
DROP FUNCTION asset_categories_code_immutable();
DROP TABLE asset_status_transitions;
DROP TABLE assets;
DROP FUNCTION assets_status_guard();
DROP FUNCTION assets_immutable_cols();
