-- Up Migration

CREATE TABLE employees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_code text NOT NULL,
  full_name text NOT NULL,
  work_email text NOT NULL,
  department_id uuid NOT NULL REFERENCES departments (id) ON DELETE RESTRICT,
  designation text,
  location_id uuid REFERENCES asset_locations (id) ON DELETE RESTRICT,
  joining_date date,
  contact_number text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'resigned')),
  exit_date date,
  status_reason text,
  profile_photo_file_id uuid REFERENCES stored_files (id) ON DELETE RESTRICT,
  remarks text,
  created_by uuid REFERENCES users (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1,
  CHECK (exit_date IS NULL OR status <> 'active')
);
CREATE UNIQUE INDEX employees_code_uq ON employees (lower(employee_code));
CREATE UNIQUE INDEX employees_email_uq ON employees (lower(work_email));
CREATE INDEX employees_status_idx ON employees (status);
CREATE INDEX employees_department_idx ON employees (department_id);
CREATE INDEX employees_location_idx ON employees (location_id);
CREATE INDEX employees_name_idx ON employees (lower(full_name) text_pattern_ops);
CREATE INDEX employees_updated_idx ON employees (updated_at DESC);

CREATE TRIGGER employees_set_updated_at BEFORE UPDATE ON employees
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Down Migration

DROP TABLE employees;
