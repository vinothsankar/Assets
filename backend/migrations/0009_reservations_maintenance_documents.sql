-- Up Migration

CREATE TABLE asset_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id uuid NOT NULL REFERENCES assets (id) ON DELETE RESTRICT,
  reserved_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  intended_employee_id uuid REFERENCES employees (id) ON DELETE RESTRICT,
  intended_name text,
  notes text,
  reserved_at timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz,
  released_by uuid REFERENCES users (id) ON DELETE RESTRICT,
  release_note text,
  CONSTRAINT res_release_has_actor CHECK (released_at IS NULL OR released_by IS NOT NULL)
);
CREATE UNIQUE INDEX res_one_open_per_asset ON asset_reservations (asset_id) WHERE released_at IS NULL;
CREATE INDEX res_asset_idx ON asset_reservations (asset_id, reserved_at DESC);

CREATE TABLE asset_maintenance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id uuid NOT NULL REFERENCES assets (id) ON DELETE RESTRICT,
  source text NOT NULL CHECK (source IN ('return', 'manual')),
  return_id uuid REFERENCES asset_returns (id) ON DELETE RESTRICT,
  issue text NOT NULL,
  opened_at timestamptz NOT NULL DEFAULT now(),
  opened_by uuid REFERENCES users (id) ON DELETE RESTRICT,
  repair_vendor_id uuid REFERENCES vendors (id) ON DELETE RESTRICT,
  cost numeric(14, 2) CHECK (cost >= 0),
  currency char(3) CHECK (currency IS NULL OR currency ~ '^[A-Z]{3}$'),
  closed_at timestamptz,
  closed_by uuid REFERENCES users (id) ON DELETE RESTRICT,
  outcome text CHECK (outcome IN ('repaired', 'beyond_repair', 'lost')),
  resolution_notes text,
  CONSTRAINT maint_closed_iff_outcome CHECK ((closed_at IS NULL) = (outcome IS NULL))
);
CREATE UNIQUE INDEX maint_one_open_per_asset ON asset_maintenance (asset_id) WHERE closed_at IS NULL;
CREATE INDEX maint_asset_idx ON asset_maintenance (asset_id, opened_at DESC);

CREATE TABLE asset_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id uuid REFERENCES assets (id) ON DELETE RESTRICT,
  purchase_id uuid REFERENCES purchases (id) ON DELETE RESTRICT,
  doc_type text NOT NULL CHECK (doc_type IN ('invoice', 'warranty', 'other')),
  file_id uuid NOT NULL REFERENCES stored_files (id) ON DELETE RESTRICT,
  title text,
  uploaded_by uuid REFERENCES users (id) ON DELETE RESTRICT,
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  archived_by uuid REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT docs_has_owner CHECK (asset_id IS NOT NULL OR purchase_id IS NOT NULL)
);
CREATE INDEX docs_asset_idx ON asset_documents (asset_id);
CREATE INDEX docs_purchase_idx ON asset_documents (purchase_id);

-- Down Migration

DROP TABLE asset_documents;
DROP TABLE asset_maintenance;
DROP TABLE asset_reservations;
