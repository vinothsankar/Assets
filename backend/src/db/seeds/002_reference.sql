-- Idempotent seed: categories (counters start at 0), departments, locations, status
-- transitions and default settings.

INSERT INTO asset_categories (name, code) VALUES
  ('Laptop', 'LAP'),
  ('Mouse', 'MOU'),
  ('Keyboard', 'KEY'),
  ('Monitor', 'MON'),
  ('Headset', 'HDS'),
  ('Docking Station', 'DOC')
ON CONFLICT (lower(name)) DO NOTHING;

-- The insert trigger creates counters for new categories; this covers pre-existing rows.
INSERT INTO asset_id_counters (category_id, last_value)
SELECT id, 0 FROM asset_categories
ON CONFLICT (category_id) DO NOTHING;

INSERT INTO departments (name) VALUES
  ('IT'), ('HR'), ('Finance'), ('Sales'), ('Marketing'), ('Operations'), ('Engineering'), ('Admin')
ON CONFLICT (lower(name)) DO NOTHING;

INSERT INTO asset_locations (name, type) VALUES ('Head Office', 'office')
ON CONFLICT (lower(name)) DO NOTHING;

INSERT INTO asset_locations (name, type, parent_location_id)
SELECT s.name, 'storage', o.id
FROM (VALUES ('Storage Room A'), ('Storage Room B'), ('IT Cabinet')) AS s(name)
CROSS JOIN (SELECT id FROM asset_locations WHERE lower(name) = 'head office') o
ON CONFLICT (lower(name)) DO NOTHING;

-- Allowed asset status transitions (docs/design.md section 4.2).
INSERT INTO asset_status_transitions (from_status, to_status) VALUES
  ('available', 'assigned'), ('available', 'reserved'), ('available', 'under_repair'),
  ('available', 'lost'), ('available', 'retired'),
  ('assigned', 'available'), ('assigned', 'under_repair'), ('assigned', 'lost'), ('assigned', 'retired'),
  ('reserved', 'available'),
  ('under_repair', 'available'), ('under_repair', 'lost'), ('under_repair', 'retired'),
  ('lost', 'available'), ('lost', 'retired')
ON CONFLICT DO NOTHING;

INSERT INTO application_settings (key, value) VALUES
  ('default_currency', '"INR"'),
  ('supported_currencies', '["INR","USD","EUR","GBP","AED","SGD"]'),
  ('app_timezone', '"Asia/Kolkata"'),
  ('warranty_expiry_days', '30'),
  ('low_stock_threshold_default', '2'),
  ('low_stock_thresholds', '{}'),
  ('approval_workflow_enabled', 'false'),
  ('session_idle_minutes', '30'),
  ('session_absolute_hours', '12'),
  ('notification_refresh_minutes', '15'),
  ('company_name', '""'),
  ('receipt_footer', '""')
ON CONFLICT (key) DO NOTHING;
