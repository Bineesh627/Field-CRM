-- Up Migration
-- Architecture groups 007 and 014: customers, contacts, locations, assets, leads, lead
-- activities and CSV import records (G-13, G-16).
-- Rollback: not supported. Recover by restoring a backup.

CREATE FUNCTION bump_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.version := OLD.version + 1; RETURN NEW; END $$;

CREATE FUNCTION reject_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END $$;

-- Digits without leading zeros, so "+971 50-123" and "00971 50123" compare equal.
CREATE FUNCTION normalize_phone(p text) RETURNS text LANGUAGE sql IMMUTABLE AS
$$ SELECT nullif(ltrim(regexp_replace(coalesce(p,''), '[^0-9]', '', 'g'), '0'), '') $$;
GRANT EXECUTE ON FUNCTION normalize_phone(text) TO cf_api;

CREATE TABLE customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  phone text,
  phone_normalized text GENERATED ALWAYS AS (normalize_phone(phone)) STORED,
  email citext,
  address text,
  lat numeric(9,6) CHECK (lat BETWEEN -90 AND 90),
  lng numeric(9,6) CHECK (lng BETWEEN -180 AND 180),
  notes text,
  archived_at timestamptz,
  version int NOT NULL DEFAULT 1,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  FOREIGN KEY (tenant_id,created_by) REFERENCES users(tenant_id,id));
CREATE INDEX customers_phone_idx ON customers (tenant_id, phone_normalized);
CREATE INDEX customers_email_idx ON customers (tenant_id, email);
CREATE INDEX customers_list_idx ON customers (tenant_id, created_at DESC, id);

CREATE TABLE customer_contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  customer_id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  title text,
  phone text,
  phone_normalized text GENERATED ALWAYS AS (normalize_phone(phone)) STORED,
  email citext,
  is_primary boolean NOT NULL DEFAULT false,
  archived_at timestamptz,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  FOREIGN KEY (tenant_id,customer_id) REFERENCES customers(tenant_id,id));
CREATE UNIQUE INDEX one_primary_contact ON customer_contacts (tenant_id, customer_id)
  WHERE is_primary AND archived_at IS NULL;
CREATE INDEX customer_contacts_phone_idx ON customer_contacts (tenant_id, phone_normalized);
CREATE INDEX customer_contacts_email_idx ON customer_contacts (tenant_id, email);

CREATE TABLE customer_locations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  customer_id uuid NOT NULL,
  label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 100),
  address text NOT NULL CHECK (length(btrim(address)) BETWEEN 1 AND 500),
  lat numeric(9,6) CHECK (lat BETWEEN -90 AND 90),
  lng numeric(9,6) CHECK (lng BETWEEN -180 AND 180),
  is_primary boolean NOT NULL DEFAULT false,
  archived_at timestamptz,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,customer_id,id),
  FOREIGN KEY (tenant_id,customer_id) REFERENCES customers(tenant_id,id));
CREATE UNIQUE INDEX one_primary_location ON customer_locations (tenant_id, customer_id)
  WHERE is_primary AND archived_at IS NULL;

CREATE TABLE assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  customer_id uuid NOT NULL,
  location_id uuid,
  code text NOT NULL CHECK (length(btrim(code)) BETWEEN 1 AND 60),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  attributes jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(attributes) = 'object'),
  installed_on date,
  archived_at timestamptz,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,code),
  UNIQUE (tenant_id,customer_id,id),
  FOREIGN KEY (tenant_id,customer_id) REFERENCES customers(tenant_id,id),
  FOREIGN KEY (tenant_id,customer_id,location_id)
    REFERENCES customer_locations(tenant_id,customer_id,id));
CREATE INDEX assets_customer_idx ON assets (tenant_id, customer_id);

CREATE TABLE leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  phone text,
  phone_normalized text GENERATED ALWAYS AS (normalize_phone(phone)) STORED,
  email citext,
  service text,
  notes text,
  source text,
  status text NOT NULL DEFAULT 'new'
    CHECK (status IN ('new','called','follow_up','converted','lost')),
  next_follow_up_at timestamptz,
  assigned_to uuid,
  customer_id uuid,
  converted_at timestamptz,
  converted_by uuid,
  conversion_source text,
  lost_reason text,
  version int NOT NULL DEFAULT 1,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  CONSTRAINT leads_converted_customer_check CHECK ((status = 'converted') = (customer_id IS NOT NULL)),
  CONSTRAINT leads_converted_metadata_check
    CHECK (status <> 'converted' OR (converted_at IS NOT NULL AND converted_by IS NOT NULL)),
  CONSTRAINT leads_lost_reason_check
    CHECK ((status = 'lost') = (nullif(btrim(lost_reason), '') IS NOT NULL)),
  FOREIGN KEY (tenant_id,customer_id) REFERENCES customers(tenant_id,id),
  FOREIGN KEY (tenant_id,assigned_to) REFERENCES users(tenant_id,id),
  FOREIGN KEY (tenant_id,converted_by) REFERENCES users(tenant_id,id),
  FOREIGN KEY (tenant_id,created_by) REFERENCES users(tenant_id,id));
CREATE INDEX leads_list_idx ON leads (tenant_id, created_at DESC, id);
CREATE INDEX leads_follow_up_idx ON leads (tenant_id, next_follow_up_at)
  WHERE next_follow_up_at IS NOT NULL;
CREATE INDEX leads_phone_idx ON leads (tenant_id, phone_normalized);
CREATE INDEX leads_email_idx ON leads (tenant_id, email);

-- A converted lead is a historical fact.
CREATE FUNCTION reject_converted_lead_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'converted' THEN
    RAISE EXCEPTION 'a converted lead cannot change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER converted_is_final BEFORE UPDATE ON leads
  FOR EACH ROW EXECUTE FUNCTION reject_converted_lead_change();

CREATE TABLE lead_activities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  lead_id uuid NOT NULL,
  actor_id uuid,
  activity_type text NOT NULL CHECK (activity_type IN (
    'created','called','email_sent','message_sent','note_added','status_changed',
    'assigned','follow_up_scheduled','converted','marked_lost')),
  details jsonb NOT NULL DEFAULT '{}',
  occurred_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  FOREIGN KEY (tenant_id,lead_id) REFERENCES leads(tenant_id,id),
  FOREIGN KEY (tenant_id,actor_id) REFERENCES users(tenant_id,id));
CREATE INDEX lead_activities_timeline_idx ON lead_activities (tenant_id, lead_id, occurred_at DESC);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON lead_activities
  FOR EACH ROW EXECUTE FUNCTION reject_append_only();

CREATE TABLE import_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  kind text NOT NULL CHECK (kind IN ('leads','customers')),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','completed','failed')),
  content text,  -- cleared once processed
  total_rows int NOT NULL DEFAULT 0,
  created_rows int NOT NULL DEFAULT 0,
  duplicate_rows int NOT NULL DEFAULT 0,
  failed_rows int NOT NULL DEFAULT 0,
  failure text,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  UNIQUE (tenant_id,id),
  FOREIGN KEY (tenant_id,created_by) REFERENCES users(tenant_id,id));

CREATE TABLE import_row_results (
  tenant_id uuid NOT NULL REFERENCES tenants,
  import_id uuid NOT NULL,
  row_number int NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('duplicate','error')),
  message text NOT NULL,
  matched_id uuid,
  PRIMARY KEY (tenant_id,import_id,row_number),
  FOREIGN KEY (tenant_id,import_id) REFERENCES import_jobs(tenant_id,id));

-- The key that audit_log has been waiting for (C-02).
ALTER TABLE audit_log ADD CONSTRAINT audit_customer_fk
  FOREIGN KEY (tenant_id,customer_id) REFERENCES customers(tenant_id,id);

CREATE TRIGGER set_updated_at BEFORE UPDATE ON customers
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER set_updated_at BEFORE UPDATE ON customer_contacts
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER set_updated_at BEFORE UPDATE ON customer_locations
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER set_updated_at BEFORE UPDATE ON assets
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER set_updated_at BEFORE UPDATE ON leads
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER set_updated_at BEFORE UPDATE ON import_jobs
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER version BEFORE UPDATE ON customers
  FOR EACH ROW EXECUTE FUNCTION bump_version();
CREATE TRIGGER version BEFORE UPDATE ON customer_contacts
  FOR EACH ROW EXECUTE FUNCTION bump_version();
CREATE TRIGGER version BEFORE UPDATE ON customer_locations
  FOR EACH ROW EXECUTE FUNCTION bump_version();
CREATE TRIGGER version BEFORE UPDATE ON assets
  FOR EACH ROW EXECUTE FUNCTION bump_version();
CREATE TRIGGER version BEFORE UPDATE ON leads
  FOR EACH ROW EXECUTE FUNCTION bump_version();

GRANT SELECT, INSERT, UPDATE ON customers, customer_contacts, customer_locations, assets,
  leads, import_jobs TO cf_api;
GRANT SELECT, INSERT ON lead_activities, import_row_results TO cf_api;

SELECT apply_tenant_rls();
