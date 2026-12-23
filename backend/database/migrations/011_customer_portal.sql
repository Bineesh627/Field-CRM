-- Up Migration
-- Phase 5: the customer portal. The architecture calls this migration 009; 009 and 010 were
-- already used by workforce scheduling and the field app, so it is 011.
-- Portal links and sessions, the records a customer reads or writes that no earlier phase
-- created, and a second isolation layer between the customers of one company.
-- Rollback: not supported. Recover by restoring a backup.

CREATE TABLE portal_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  customer_id uuid NOT NULL,
  -- Only the hash is kept, so a copy of the database opens no portal.
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_by uuid,
  sent_to citext,  -- the address it was emailed to; NULL when staff copied it
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,customer_id,id),
  CHECK (expires_at > created_at),
  CHECK (revoked_by IS NULL OR revoked_at IS NOT NULL),
  FOREIGN KEY (tenant_id,customer_id) REFERENCES customers(tenant_id,id),
  FOREIGN KEY (tenant_id,created_by) REFERENCES users(tenant_id,id),
  FOREIGN KEY (tenant_id,revoked_by) REFERENCES users(tenant_id,id));
CREATE INDEX portal_links_customer_idx ON portal_links (tenant_id, customer_id, created_at DESC);

CREATE TABLE portal_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  customer_id uuid NOT NULL,
  link_id uuid NOT NULL,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  ip_address inet,
  user_agent text,
  UNIQUE (tenant_id,id),
  -- A session can only ever name the customer its link was issued for.
  FOREIGN KEY (tenant_id,customer_id,link_id) REFERENCES portal_links(tenant_id,customer_id,id));
CREATE INDEX portal_sessions_link_idx ON portal_sessions (tenant_id, link_id);

-- Invoices and payments are read by the portal. Staff create them in Phase 6, so the API may
-- only read them here. issued_at stays empty for a draft, which a customer never sees.
CREATE TABLE invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  number bigint NOT NULL,
  customer_id uuid NOT NULL,
  job_id uuid,
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  price_includes_tax boolean NOT NULL,
  lines jsonb NOT NULL CHECK (jsonb_typeof(lines) = 'array'),
  subtotal numeric(14,3) NOT NULL,
  tax numeric(14,3) NOT NULL DEFAULT 0,
  rounding_adjustment numeric(14,3) NOT NULL DEFAULT 0,
  total numeric(14,3) NOT NULL,
  base_currency char(3) NOT NULL,
  fx_rate numeric(18,8) NOT NULL DEFAULT 1 CHECK (fx_rate > 0),
  fx_rate_at timestamptz,
  base_total numeric(14,3) NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','void')),
  due_on date,
  issued_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,number),
  CHECK (total = subtotal + tax + rounding_adjustment),
  CHECK (currency <> base_currency OR (fx_rate = 1 AND base_total = total)),
  CHECK (currency = base_currency OR fx_rate_at IS NOT NULL),
  FOREIGN KEY (tenant_id,customer_id) REFERENCES customers(tenant_id,id),
  -- An invoice cannot name another customer's job.
  FOREIGN KEY (tenant_id,customer_id,job_id) REFERENCES jobs(tenant_id,customer_id,id));
CREATE INDEX invoices_customer_idx ON invoices (tenant_id, customer_id, issued_at DESC);

CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  invoice_id uuid NOT NULL,
  amount numeric(14,3) NOT NULL CHECK (amount > 0),  -- in the invoice currency
  method text NOT NULL,
  paid_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  FOREIGN KEY (tenant_id,invoice_id) REFERENCES invoices(tenant_id,id));
CREATE INDEX payments_invoice_idx ON payments (tenant_id, invoice_id);

-- Service and renewal requests, as the tickets of Revision 4 section 5.2. Assignment, comments
-- and SLA arrive with full ticket management in Phase 6.
CREATE TABLE service_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  number bigint NOT NULL,
  customer_id uuid NOT NULL,
  job_id uuid,
  asset_id uuid,
  category text NOT NULL CHECK (category IN ('service','renewal')),
  subject text NOT NULL CHECK (length(btrim(subject)) BETWEEN 1 AND 200),
  description text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 4000),
  preferred_on date,
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','assigned','in_progress','waiting_customer','resolved','closed')),
  assigned_to uuid,
  opened_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  closed_at timestamptz,
  resolution_summary text CHECK (length(resolution_summary) <= 2000),  -- the customer reads it
  created_by uuid,  -- NULL when the customer sent it
  version int NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,number),
  FOREIGN KEY (tenant_id,customer_id) REFERENCES customers(tenant_id,id),
  FOREIGN KEY (tenant_id,customer_id,job_id) REFERENCES jobs(tenant_id,customer_id,id),
  FOREIGN KEY (tenant_id,customer_id,asset_id) REFERENCES assets(tenant_id,customer_id,id),
  FOREIGN KEY (tenant_id,assigned_to) REFERENCES users(tenant_id,id),
  FOREIGN KEY (tenant_id,created_by) REFERENCES users(tenant_id,id));
CREATE INDEX service_tickets_customer_idx ON service_tickets (tenant_id, customer_id, opened_at DESC);
CREATE INDEX service_tickets_status_idx ON service_tickets (tenant_id, status, opened_at DESC);

-- What the customer thought afterwards, once per job. job_surveys stays what a technician
-- recorded on site.
CREATE TABLE job_feedback (
  tenant_id uuid NOT NULL REFERENCES tenants,
  job_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  rating int NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment text CHECK (length(comment) <= 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,job_id),
  FOREIGN KEY (tenant_id,customer_id,job_id) REFERENCES jobs(tenant_id,customer_id,id));

-- A customer's decision has no staff user behind it.
ALTER TABLE extra_work ADD COLUMN decided_by_customer uuid;
ALTER TABLE extra_work ADD CONSTRAINT extra_work_decider_customer_fk
  FOREIGN KEY (tenant_id,decided_by_customer) REFERENCES customers(tenant_id,id);
ALTER TABLE extra_work ADD CONSTRAINT extra_work_one_decider_check CHECK (
  decided_by_customer IS NULL OR (decided_by IS NULL AND decided_via = 'portal'));

CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON job_feedback
  FOR EACH ROW EXECUTE FUNCTION reject_append_only();
CREATE TRIGGER set_updated_at BEFORE UPDATE ON service_tickets
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER version BEFORE UPDATE ON service_tickets
  FOR EACH ROW EXECUTE FUNCTION bump_version();

GRANT SELECT, INSERT, UPDATE ON portal_links, portal_sessions, service_tickets TO cf_api;
GRANT SELECT, INSERT ON job_feedback TO cf_api;
GRANT SELECT ON invoices, payments TO cf_api;
-- The worker clears expired sessions.
GRANT DELETE ON portal_sessions TO cf_api;

SELECT apply_tenant_rls();

-- Row-level security separates companies only. These restrictive policies also separate the
-- customers inside one, while app.customer_id is set, which only portal transactions do. They
-- can take rows away and never add any, so a portal query that forgot a filter still returns
-- nothing that belongs to somebody else. Every new table with a customer_id or job_id column
-- needs one; the database checks fail without it.
DO $$
DECLARE
  unset constant text := $u$nullif(current_setting('app.customer_id', true), '') IS NULL$u$;
  me constant text := $m$nullif(current_setting('app.customer_id', true), '')::uuid$m$;
  t text;
BEGIN
  -- Tables that name their customer.
  FOREACH t IN ARRAY ARRAY['customer_contacts','customer_locations','assets','jobs','leads',
    'portal_links','portal_sessions','invoices','service_tickets','job_feedback']
  LOOP
    EXECUTE format('CREATE POLICY portal_customer ON %I AS RESTRICTIVE USING (%s OR customer_id = %s)',
      t, unset, me);
  END LOOP;
  EXECUTE format('CREATE POLICY portal_customer ON customers AS RESTRICTIVE USING (%s OR id = %s)',
    unset, me);

  -- Tables that belong to a job. The inner query is itself limited by the policy on jobs.
  FOREACH t IN ARRAY ARRAY['job_assignments','job_events','job_form_responses','attachments',
    'extra_work','job_readings','job_surveys']
  LOOP
    EXECUTE format('CREATE POLICY portal_customer ON %I AS RESTRICTIVE
      USING (%s OR job_id IN (SELECT j.id FROM jobs j))', t, unset);
  END LOOP;
  EXECUTE format('CREATE POLICY portal_customer ON payments AS RESTRICTIVE
    USING (%s OR invoice_id IN (SELECT i.id FROM invoices i))', unset);

  -- Held field work is between the worker and the office.
  EXECUTE format('CREATE POLICY portal_customer ON sync_reviews AS RESTRICTIVE USING (%s)', unset);
  -- The portal writes its own audit entries and never reads the log.
  EXECUTE format('CREATE POLICY portal_customer ON audit_log AS RESTRICTIVE FOR SELECT USING (%s)', unset);
END $$;

-- docs/RBAC_MATRIX.md section 3. Whoever holds a portal link can act as the customer, so only
-- the roles that may already approve extra work may issue one (PO-17).
INSERT INTO role_permissions (role, permission, scope) VALUES
  ('tenant_admin','portal.manage','all'),
  ('supervisor','portal.manage','all');
