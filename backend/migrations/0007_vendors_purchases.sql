-- Up Migration

CREATE TABLE vendors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  contact_person text,
  email text,
  phone text,
  address text,
  gst_number text CHECK (gst_number IS NULL OR gst_number ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  website text,
  remarks text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX vendors_name_uq ON vendors (lower(name));

CREATE TABLE purchases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id uuid NOT NULL REFERENCES vendors (id) ON DELETE RESTRICT,
  invoice_number text,
  po_number text,
  purchase_date date NOT NULL,
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  tax_amount numeric(14, 2) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
  total_amount numeric(14, 2) NOT NULL CHECK (total_amount >= 0),
  remarks text,
  created_by uuid REFERENCES users (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX purchases_vendor_invoice_uq ON purchases (vendor_id, lower(invoice_number))
  WHERE invoice_number IS NOT NULL;
CREATE INDEX purchases_vendor_idx ON purchases (vendor_id);
CREATE INDEX purchases_date_idx ON purchases (purchase_date);

CREATE TABLE purchase_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_id uuid NOT NULL REFERENCES purchases (id) ON DELETE RESTRICT,
  asset_id uuid NOT NULL UNIQUE REFERENCES assets (id) ON DELETE RESTRICT,
  unit_price numeric(14, 2) NOT NULL CHECK (unit_price >= 0),
  line_no int NOT NULL,
  UNIQUE (purchase_id, line_no)
);
CREATE INDEX purchase_items_purchase_idx ON purchase_items (purchase_id);

CREATE TRIGGER vendors_set_updated_at BEFORE UPDATE ON vendors
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER purchases_set_updated_at BEFORE UPDATE ON purchases
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Down Migration

DROP TABLE purchase_items;
DROP TABLE purchases;
DROP TABLE vendors;
