-- Up Migration

CREATE TABLE departments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX departments_name_uq ON departments (lower(name));

CREATE TABLE asset_locations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  type text NOT NULL CHECK (type IN ('office', 'storage')),
  parent_location_id uuid REFERENCES asset_locations (id) ON DELETE RESTRICT,
  address text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((type = 'office' AND parent_location_id IS NULL) OR type = 'storage')
);
CREATE UNIQUE INDEX asset_locations_name_uq ON asset_locations (lower(name));
CREATE INDEX asset_locations_parent_idx ON asset_locations (parent_location_id)
  WHERE parent_location_id IS NOT NULL;

-- A storage location's parent, when given, must be an office location.
CREATE FUNCTION asset_locations_parent_chk() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.parent_location_id IS NOT NULL THEN
    IF NEW.parent_location_id = NEW.id THEN
      RAISE EXCEPTION 'a location cannot be its own parent' USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM asset_locations WHERE id = NEW.parent_location_id AND type = 'office') THEN
      RAISE EXCEPTION 'parent location must be of type office' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER asset_locations_parent_chk BEFORE INSERT OR UPDATE ON asset_locations
  FOR EACH ROW EXECUTE FUNCTION asset_locations_parent_chk();

CREATE TABLE asset_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  code text NOT NULL CHECK (code ~ '^[A-Z]{2,5}$'),
  description text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX asset_categories_name_uq ON asset_categories (lower(name));
-- Codes are upper-case by CHECK, so lower() makes the uniqueness explicitly case-insensitive.
CREATE UNIQUE INDEX asset_categories_code_uq ON asset_categories (lower(code));

-- last_value is capped at 9999 (four-digit tags) and may only increase.
CREATE TABLE asset_id_counters (
  category_id uuid PRIMARY KEY REFERENCES asset_categories (id) ON DELETE RESTRICT,
  last_value int NOT NULL DEFAULT 0 CHECK (last_value >= 0 AND last_value <= 9999)
);

CREATE FUNCTION asset_id_counters_monotonic() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.last_value < OLD.last_value THEN
    RAISE EXCEPTION 'asset_id_counters.last_value may only increase' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER asset_id_counters_monotonic BEFORE UPDATE ON asset_id_counters
  FOR EACH ROW EXECUTE FUNCTION asset_id_counters_monotonic();

CREATE FUNCTION asset_categories_create_counter() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO asset_id_counters (category_id, last_value) VALUES (NEW.id, 0)
  ON CONFLICT (category_id) DO NOTHING;
  RETURN NEW;
END;
$$;
CREATE TRIGGER asset_categories_create_counter AFTER INSERT ON asset_categories
  FOR EACH ROW EXECUTE FUNCTION asset_categories_create_counter();

CREATE TABLE application_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_by uuid REFERENCES users (id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE stored_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  storage_key text NOT NULL UNIQUE,
  driver text NOT NULL CHECK (driver IN ('local', 's3')),
  original_name text NOT NULL,
  mime_type text NOT NULL CHECK (mime_type IN ('application/pdf', 'image/png', 'image/jpeg')),
  size_bytes int NOT NULL CHECK (size_bytes > 0),
  sha256 text NOT NULL,
  uploaded_by uuid REFERENCES users (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER departments_set_updated_at BEFORE UPDATE ON departments
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER asset_locations_set_updated_at BEFORE UPDATE ON asset_locations
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER asset_categories_set_updated_at BEFORE UPDATE ON asset_categories
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Down Migration

DROP TABLE stored_files;
DROP TABLE application_settings;
DROP TABLE asset_id_counters;
DROP FUNCTION asset_id_counters_monotonic();
DROP TABLE asset_categories;
DROP FUNCTION asset_categories_create_counter();
DROP TABLE asset_locations;
DROP FUNCTION asset_locations_parent_chk();
DROP TABLE departments;
