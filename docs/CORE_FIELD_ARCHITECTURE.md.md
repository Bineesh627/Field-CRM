# Core Field: Architecture, Schema, Roles and Phased Plan

Revision 4 (production architecture update) · 22 December 2026

## Where the prototype stands

The demo covers the screens well, but it is a UI mock-up. The production build keeps its flows and replaces its foundations.

| In the demo | In production |
| --- | --- |
| All data held in one in-memory object, lost on reload | PostgreSQL with tenant isolation |
| Role chosen by clicking a login button | Server sessions and permission checks on every endpoint |
| One global ID counter | Database-generated UUIDs plus per-tenant document numbers |
| Jobs linked to customers and technicians by name | Foreign keys |
| User text placed into HTML and inline `onclick` strings (XSS risk) | React rendering, no string-built handlers |
| Job logic tied to six status positions | Tenant-defined statuses mapped to fixed categories |
| AED, AC wording and Sharjah details hard-coded | Tenant settings and industry templates |
| Arabic only flips page direction | Translation files and RTL-safe layout |

## Architecture

```mermaid
flowchart TD
  A[Web admin: React] --> API
  F[Field app: offline-capable PWA] --> API
  C[Customer portal: magic link] --> PAPI[Portal API: separate auth]
  W[WhatsApp webhooks] --> API
  API[API: Node.js, NestJS modular monolith] --> DB[(PostgreSQL with row-level security)]
  PAPI --> DB
  API --> S[(S3-compatible file storage)]
  API --> Q[(Redis queue)]
  Q --> WK[Workers: reminders, messages, AI, imports, exports]
  WK --> DB
```

The Portal API is a separate module in the same deployment, not a separate service.

**Proposed stack.** TypeScript throughout: NestJS, React with Vite, PostgreSQL 16, Redis with BullMQ, and object storage for photos and signatures. PostgreSQL is recommended over MySQL because row-level security (RLS) and exclusion constraints enforce isolation and double-booking rules inside the database.

**Tenant isolation, in four layers**

1. The tenant is resolved from the subdomain (`acme.corefield.app`) and must match the session. It is never read from a request body.
2. Each request runs in a transaction that first calls `set_config('app.tenant_id', $1, true)`.
3. RLS is forced on every tenant table. The API's database role owns no tables and has no `BYPASSRLS`.
4. Foreign keys between tenant records include `tenant_id`, so a row cannot point at another tenant's row.

## Authentication boundary

Staff and customers are two different kinds of principal and never share a guard.

| | Staff | Customer portal |
| --- | --- | --- |
| Identity | `users` row | `customers` row |
| Sign-in | Password (Argon2id) | Expiring, revocable magic link |
| Session | Access token plus rotating refresh cookie | Short-lived HttpOnly cookie from `portal_sessions` |
| Token audience and key | `staff` | `portal`, separate signing key |
| Routes | `/api/v1/*` | `/portal/v1/*` |
| Guard | `StaffGuard` with RBAC | `PortalGuard` with a fixed list of actions |

- A portal token is rejected on staff routes, and a staff token on portal routes.
- Portal actions are limited to viewing own jobs, reports and bills, approving or rejecting own quotes and extra work, and requesting renewal.
- Every portal query filters by the session's `customer_id`. RLS only separates tenants, so automated tests must cover customer-to-customer access.
- Only hashes of link and session tokens are stored. Revoking a link also revokes its sessions, and both are checked on each request.

**Token lookups.** `token_hash` stays `UNIQUE`, but every lookup, revocation and expiry query on `portal_links` and `portal_sessions` must also filter by `tenant_id` in application code. The tenant comes from the subdomain, and RLS remains the second line of defence.

## Database schema

Times are `timestamptz`, shown in the tenant's timezone. The blocks below run in order.

### Identity and access

```sql
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE EXTENSION IF NOT EXISTS citext;

CREATE TYPE role_key AS ENUM ('tenant_admin','supervisor','dispatcher','sales_support',
  'field_worker','surveyor','accounts','storekeeper','customer');

CREATE TABLE tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug citext NOT NULL UNIQUE, name text NOT NULL,
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  currency_decimals smallint NOT NULL DEFAULT 2 CHECK (currency_decimals BETWEEN 0 AND 3),
  price_includes_tax boolean NOT NULL DEFAULT false,
  rounding_mode text NOT NULL DEFAULT 'half_up' CHECK (rounding_mode IN ('half_up','half_even')),
  rounding_level text NOT NULL DEFAULT 'line' CHECK (rounding_level IN ('line','document')),
  cash_increment numeric(14,3) NOT NULL DEFAULT 0 CHECK (cash_increment >= 0),
  currency_display text NOT NULL DEFAULT 'code' CHECK (currency_display IN ('code','symbol')),
  timezone text NOT NULL, locale text NOT NULL DEFAULT 'en',
  branding jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE tax_rates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants,
  name text NOT NULL, rate_percent numeric(7,4) NOT NULL CHECK (rate_percent >= 0),
  is_default boolean NOT NULL DEFAULT false, active boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id,id));
CREATE UNIQUE INDEX one_default_tax ON tax_rates (tenant_id) WHERE is_default AND active;

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  name text NOT NULL, email citext, phone text, password_hash text,
  locale text, area text, skills text[] NOT NULL DEFAULT '{}',
  active boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id,id), UNIQUE (tenant_id,email), UNIQUE (tenant_id,phone));

CREATE TABLE user_roles (
  tenant_id uuid NOT NULL REFERENCES tenants, user_id uuid NOT NULL,
  role role_key NOT NULL CHECK (role <> 'customer'),
  PRIMARY KEY (tenant_id,user_id,role),
  FOREIGN KEY (tenant_id,user_id) REFERENCES users(tenant_id,id));

-- 'customer' keeps a label here, but can never be granted to a user
CREATE TABLE tenant_role_labels (
  tenant_id uuid NOT NULL REFERENCES tenants, role role_key NOT NULL,
  locale text NOT NULL DEFAULT 'en', label text NOT NULL,
  PRIMARY KEY (tenant_id,role,locale));

-- Platform-wide, seeded from code; staff roles only
CREATE TABLE role_permissions (
  role role_key NOT NULL CHECK (role <> 'customer'), permission text NOT NULL,
  scope text NOT NULL CHECK (scope IN ('all','assigned','own')),
  PRIMARY KEY (role,permission));

CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants, user_id uuid NOT NULL,
  refresh_hash text NOT NULL, expires_at timestamptz NOT NULL, revoked_at timestamptz,
  FOREIGN KEY (tenant_id,user_id) REFERENCES users(tenant_id,id));

CREATE TABLE idempotency_keys (
  tenant_id uuid NOT NULL REFERENCES tenants, principal_id uuid NOT NULL, key uuid NOT NULL,
  request_hash text NOT NULL, response_status int, response_body jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,principal_id,key));
```

### Templates, CRM and assets

```sql
CREATE TABLE workflows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants,
  name text NOT NULL, UNIQUE (tenant_id,id));

CREATE TABLE workflow_statuses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants,
  workflow_id uuid NOT NULL, label text NOT NULL, position int NOT NULL,
  category text NOT NULL CHECK (category IN
    ('pending','accepted','en_route','on_site','in_progress','done','cancelled')),
  UNIQUE (tenant_id,id), UNIQUE (tenant_id,workflow_id,position),
  FOREIGN KEY (tenant_id,workflow_id) REFERENCES workflows(tenant_id,id));

CREATE TABLE form_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants,
  name text NOT NULL, version int NOT NULL DEFAULT 1,
  fields jsonb NOT NULL,  -- key, type, label, required, options
  UNIQUE (tenant_id,id), UNIQUE (tenant_id,name,version));

CREATE TABLE job_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants,
  name text NOT NULL, workflow_id uuid NOT NULL, form_template_id uuid,
  default_minutes int NOT NULL DEFAULT 60,
  UNIQUE (tenant_id,id), UNIQUE (tenant_id,name),
  FOREIGN KEY (tenant_id,workflow_id) REFERENCES workflows(tenant_id,id),
  FOREIGN KEY (tenant_id,form_template_id) REFERENCES form_templates(tenant_id,id));

CREATE TABLE customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants,
  name text NOT NULL, phone text, email citext, address text,
  lat numeric(9,6), lng numeric(9,6), UNIQUE (tenant_id,id));

CREATE TABLE leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants,
  name text NOT NULL, phone text, service text, notes text,
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','called','follow_up','converted')),
  follow_up_at timestamptz, customer_id uuid, UNIQUE (tenant_id,id),
  FOREIGN KEY (tenant_id,customer_id) REFERENCES customers(tenant_id,id));

CREATE TABLE assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants,
  customer_id uuid NOT NULL, code text NOT NULL, name text NOT NULL,
  attributes jsonb NOT NULL DEFAULT '{}', installed_on date,
  UNIQUE (tenant_id,id), UNIQUE (tenant_id,code),
  FOREIGN KEY (tenant_id,customer_id) REFERENCES customers(tenant_id,id));

CREATE TABLE portal_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants,
  customer_id uuid NOT NULL, token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL, revoked_at timestamptz,
  UNIQUE (tenant_id,id),
  FOREIGN KEY (tenant_id,customer_id) REFERENCES customers(tenant_id,id));

CREATE TABLE portal_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants,
  link_id uuid NOT NULL, token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL, revoked_at timestamptz,
  FOREIGN KEY (tenant_id,link_id) REFERENCES portal_links(tenant_id,id));
```

### Contracts, jobs and dispatch

```sql
CREATE TABLE contracts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants,
  customer_id uuid NOT NULL, starts_on date NOT NULL, ends_on date NOT NULL,
  visits_total int NOT NULL, visits_used int NOT NULL DEFAULT 0, next_visit_on date,
  UNIQUE (tenant_id,id), CHECK (ends_on >= starts_on),
  CHECK (visits_used BETWEEN 0 AND visits_total),
  FOREIGN KEY (tenant_id,customer_id) REFERENCES customers(tenant_id,id));

CREATE TABLE contract_assets (
  tenant_id uuid NOT NULL REFERENCES tenants, contract_id uuid NOT NULL, asset_id uuid NOT NULL,
  PRIMARY KEY (tenant_id,contract_id,asset_id),
  FOREIGN KEY (tenant_id,contract_id) REFERENCES contracts(tenant_id,id),
  FOREIGN KEY (tenant_id,asset_id) REFERENCES assets(tenant_id,id));

CREATE TABLE jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants,
  number bigint NOT NULL, customer_id uuid NOT NULL, asset_id uuid, contract_id uuid,
  job_type_id uuid NOT NULL, status_id uuid NOT NULL, form_template_id uuid,
  description text, starts_at timestamptz, ends_at timestamptz,
  exception text CHECK (exception IN ('no_show','on_hold','revisit')),
  exception_reason text, parent_job_id uuid, version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id,id), UNIQUE (tenant_id,number),
  CHECK ((starts_at IS NULL AND ends_at IS NULL) OR
         (starts_at IS NOT NULL AND ends_at IS NOT NULL AND ends_at > starts_at)),
  FOREIGN KEY (tenant_id,customer_id) REFERENCES customers(tenant_id,id),
  FOREIGN KEY (tenant_id,asset_id) REFERENCES assets(tenant_id,id),
  FOREIGN KEY (tenant_id,contract_id) REFERENCES contracts(tenant_id,id),
  FOREIGN KEY (tenant_id,job_type_id) REFERENCES job_types(tenant_id,id),
  FOREIGN KEY (tenant_id,status_id) REFERENCES workflow_statuses(tenant_id,id),
  FOREIGN KEY (tenant_id,form_template_id) REFERENCES form_templates(tenant_id,id),
  FOREIGN KEY (tenant_id,parent_job_id) REFERENCES jobs(tenant_id,id));

CREATE TABLE job_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants,
  job_id uuid NOT NULL, user_id uuid NOT NULL, during tstzrange NOT NULL,
  active boolean NOT NULL DEFAULT true,
  CHECK (NOT isempty(during) AND NOT lower_inf(during) AND NOT upper_inf(during)),
  FOREIGN KEY (tenant_id,job_id) REFERENCES jobs(tenant_id,id),
  FOREIGN KEY (tenant_id,user_id) REFERENCES users(tenant_id,id),
  EXCLUDE USING gist (tenant_id WITH =, user_id WITH =, during WITH &&)
    WHERE (active AND NOT isempty(during)));

CREATE TABLE job_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants,
  job_id uuid NOT NULL, kind text NOT NULL, data jsonb NOT NULL DEFAULT '{}',
  actor_id uuid, at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id,job_id) REFERENCES jobs(tenant_id,id),
  FOREIGN KEY (tenant_id,actor_id) REFERENCES users(tenant_id,id));

CREATE TABLE job_form_responses (
  tenant_id uuid NOT NULL REFERENCES tenants, job_id uuid NOT NULL,
  answers jsonb NOT NULL DEFAULT '{}', version int NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id,job_id),
  FOREIGN KEY (tenant_id,job_id) REFERENCES jobs(tenant_id,id));

CREATE TABLE attachments (
  id uuid PRIMARY KEY,  -- generated on the device
  tenant_id uuid NOT NULL REFERENCES tenants, job_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('before','after','form','signature')),
  storage_key text NOT NULL, sha256 text NOT NULL,
  upload_state text NOT NULL DEFAULT 'pending' CHECK (upload_state IN ('pending','stored')),
  signed_job_version int, uploaded_by uuid,
  captured_at timestamptz NOT NULL, received_at timestamptz NOT NULL DEFAULT now(),
  CHECK (kind <> 'signature' OR signed_job_version IS NOT NULL),
  FOREIGN KEY (tenant_id,job_id) REFERENCES jobs(tenant_id,id),
  FOREIGN KEY (tenant_id,uploaded_by) REFERENCES users(tenant_id,id));
CREATE UNIQUE INDEX one_signature ON attachments (tenant_id,job_id) WHERE kind = 'signature';

CREATE TABLE extra_work (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants,
  job_id uuid NOT NULL, description text NOT NULL, amount numeric(14,3) NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  decided_at timestamptz, decided_via text, version int NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id,job_id) REFERENCES jobs(tenant_id,id));

CREATE FUNCTION bump_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.version := OLD.version + 1; RETURN NEW; END $$;
CREATE TRIGGER v BEFORE UPDATE ON jobs FOR EACH ROW EXECUTE FUNCTION bump_version();
CREATE TRIGGER v BEFORE UPDATE ON job_form_responses FOR EACH ROW EXECUTE FUNCTION bump_version();
CREATE TRIGGER v BEFORE UPDATE ON extra_work FOR EACH ROW EXECUTE FUNCTION bump_version();
```

### Sales, inventory and billing

```sql
CREATE TABLE quotations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants,
  number bigint NOT NULL, customer_id uuid NOT NULL, job_id uuid,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','approved','rejected')),
  currency char(3) NOT NULL, price_includes_tax boolean NOT NULL,
  lines jsonb NOT NULL,  -- each line snapshots its tax name and rate
  subtotal numeric(14,3) NOT NULL, tax numeric(14,3) NOT NULL DEFAULT 0,
  rounding_adjustment numeric(14,3) NOT NULL DEFAULT 0, total numeric(14,3) NOT NULL,
  UNIQUE (tenant_id,id), UNIQUE (tenant_id,number),
  CHECK (total = subtotal + tax + rounding_adjustment),
  FOREIGN KEY (tenant_id,customer_id) REFERENCES customers(tenant_id,id),
  FOREIGN KEY (tenant_id,job_id) REFERENCES jobs(tenant_id,id));

CREATE TABLE items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants,
  sku text NOT NULL, name text NOT NULL, min_qty numeric(12,3) NOT NULL DEFAULT 0,
  UNIQUE (tenant_id,id), UNIQUE (tenant_id,sku));

CREATE TABLE stock_locations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants,
  kind text NOT NULL CHECK (kind IN ('head_office','van')), name text NOT NULL, user_id uuid,
  UNIQUE (tenant_id,id), FOREIGN KEY (tenant_id,user_id) REFERENCES users(tenant_id,id));

CREATE TABLE purchase_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants,
  number bigint NOT NULL, supplier text NOT NULL, lines jsonb NOT NULL,
  status text NOT NULL DEFAULT 'ordered' CHECK (status IN ('ordered','partial','received','cancelled')),
  UNIQUE (tenant_id,id), UNIQUE (tenant_id,number));

-- Append-only ledger; stock on hand is the sum of movements. GRNs are 'grn' rows.
CREATE TABLE stock_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants,
  item_id uuid NOT NULL, from_location uuid, to_location uuid,
  qty numeric(12,3) NOT NULL CHECK (qty > 0),
  reason text NOT NULL CHECK (reason IN ('grn','issue','use','return','adjust')),
  po_id uuid, job_id uuid, actor_id uuid, at timestamptz NOT NULL DEFAULT now(),
  CHECK (from_location IS NOT NULL OR to_location IS NOT NULL),
  CHECK (from_location IS DISTINCT FROM to_location),
  FOREIGN KEY (tenant_id,item_id) REFERENCES items(tenant_id,id),
  FOREIGN KEY (tenant_id,from_location) REFERENCES stock_locations(tenant_id,id),
  FOREIGN KEY (tenant_id,to_location) REFERENCES stock_locations(tenant_id,id),
  FOREIGN KEY (tenant_id,po_id) REFERENCES purchase_orders(tenant_id,id),
  FOREIGN KEY (tenant_id,job_id) REFERENCES jobs(tenant_id,id),
  FOREIGN KEY (tenant_id,actor_id) REFERENCES users(tenant_id,id));

CREATE TABLE invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants,
  number bigint NOT NULL, customer_id uuid NOT NULL, job_id uuid,
  currency char(3) NOT NULL, price_includes_tax boolean NOT NULL,
  lines jsonb NOT NULL,
  subtotal numeric(14,3) NOT NULL, tax numeric(14,3) NOT NULL DEFAULT 0,
  rounding_adjustment numeric(14,3) NOT NULL DEFAULT 0, total numeric(14,3) NOT NULL,
  base_currency char(3) NOT NULL, fx_rate numeric(18,8) NOT NULL DEFAULT 1 CHECK (fx_rate > 0),
  fx_rate_at timestamptz, base_total numeric(14,3) NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','void')),
  due_on date, UNIQUE (tenant_id,id), UNIQUE (tenant_id,number),
  CHECK (total = subtotal + tax + rounding_adjustment),
  CHECK (currency <> base_currency OR (fx_rate = 1 AND base_total = total)),
  CHECK (currency = base_currency OR fx_rate_at IS NOT NULL),
  FOREIGN KEY (tenant_id,customer_id) REFERENCES customers(tenant_id,id),
  FOREIGN KEY (tenant_id,job_id) REFERENCES jobs(tenant_id,id));

-- Amounts are in the invoice currency
CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants,
  invoice_id uuid NOT NULL, amount numeric(14,3) NOT NULL CHECK (amount > 0),
  method text NOT NULL, paid_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id,invoice_id) REFERENCES invoices(tenant_id,id));
```

### Messaging, AI and audit

```sql
CREATE TABLE whatsapp_channels (
  tenant_id uuid NOT NULL REFERENCES tenants, provider_number_id text NOT NULL UNIQUE,
  PRIMARY KEY (tenant_id,provider_number_id));

CREATE TABLE webhook_events (
  tenant_id uuid NOT NULL REFERENCES tenants, provider text NOT NULL,
  event_key text NOT NULL,  -- message id, plus status for delivery updates
  payload jsonb NOT NULL, received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz, attempts int NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id,provider,event_key));

-- Inbound: unique provider_id stops duplicates. Rate limits are applied per
-- sender before bot or AI processing; limited messages are still stored.
CREATE TABLE messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants,
  direction text NOT NULL CHECK (direction IN ('in','out')), phone text NOT NULL,
  template text, body text, provider_id text, dedupe_key text,
  status text CHECK (status IN ('queued','sent','delivered','read','failed')),
  throttled boolean NOT NULL DEFAULT false,
  at timestamptz NOT NULL DEFAULT now(),
  CHECK (direction = 'out' OR provider_id IS NOT NULL),
  UNIQUE (tenant_id,provider_id), UNIQUE (tenant_id,dedupe_key));
CREATE INDEX messages_sender_rate ON messages (tenant_id,phone,at) WHERE direction = 'in';

CREATE TABLE bot_sessions (
  tenant_id uuid NOT NULL REFERENCES tenants, user_id uuid NOT NULL,
  state text NOT NULL, job_id uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (tenant_id,user_id),
  FOREIGN KEY (tenant_id,user_id) REFERENCES users(tenant_id,id),
  FOREIGN KEY (tenant_id,job_id) REFERENCES jobs(tenant_id,id));

CREATE TABLE ai_suggestions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants,
  kind text NOT NULL, payload jsonb NOT NULL,
  confidence numeric(4,3) CHECK (confidence BETWEEN 0 AND 1),  -- NULL if not scored
  source_type text NOT NULL CHECK (source_type IN ('model','rules')),
  model text, prompt_version text, source_refs jsonb NOT NULL DEFAULT '[]',
  target_entity text, target_id uuid, target_version int,
  status text NOT NULL DEFAULT 'proposed'
    CHECK (status IN ('proposed','accepted','rejected','expired','stale')),
  reviewed_by uuid, reviewed_at timestamptz, applied_at timestamptz,
  expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status NOT IN ('accepted','rejected')
         OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)),
  CHECK ((status = 'accepted') = (applied_at IS NOT NULL)),
  FOREIGN KEY (tenant_id,reviewed_by) REFERENCES users(tenant_id,id));

CREATE TABLE number_sequences (
  tenant_id uuid NOT NULL REFERENCES tenants, kind text NOT NULL,
  last bigint NOT NULL DEFAULT 0, PRIMARY KEY (tenant_id,kind));

CREATE TABLE audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants, at timestamptz NOT NULL DEFAULT now(),
  user_id uuid, actor_type text NOT NULL DEFAULT 'user'
    CHECK (actor_type IN ('user','customer','system')),
  action text NOT NULL, entity text NOT NULL, entity_id uuid, changes jsonb);
```

### Row-level security, grants and privileged functions

```sql
-- Call at the end of every migration that adds a table
CREATE FUNCTION apply_tenant_rls() RETURNS void LANGUAGE plpgsql AS $f$
DECLARE t text; BEGIN
  FOR t IN SELECT c.table_name FROM information_schema.columns c
           JOIN information_schema.tables x USING (table_schema, table_name)
           WHERE c.table_schema='public' AND c.column_name='tenant_id'
             AND x.table_type='BASE TABLE' LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
      USING (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid)
      WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid)$p$, t);
  END LOOP;
END $f$;
REVOKE ALL ON FUNCTION apply_tenant_rls() FROM PUBLIC;
SELECT apply_tenant_rls();

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY own_tenant ON tenants
  USING (id = nullif(current_setting('app.tenant_id',true),'')::uuid);

CREATE ROLE cf_api NOLOGIN NOBYPASSRLS;          -- login roles inherit from this
CREATE ROLE cf_ai NOLOGIN NOBYPASSRLS;           -- AI workers
CREATE ROLE cf_provisioner NOLOGIN NOBYPASSRLS;  -- owns the lookup functions

GRANT USAGE ON SCHEMA public TO cf_api, cf_ai, cf_provisioner;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO cf_api;
REVOKE INSERT, UPDATE, DELETE ON role_permissions FROM cf_api;
REVOKE INSERT, DELETE ON tenants FROM cf_api;
REVOKE UPDATE, DELETE ON audit_log, stock_movements FROM cf_api;

GRANT SELECT ON jobs, customers, contracts, messages, job_events TO cf_ai;
GRANT SELECT, INSERT ON ai_suggestions TO cf_ai;

GRANT SELECT (id, slug) ON tenants TO cf_provisioner;
GRANT INSERT ON tenants, users, user_roles, audit_log TO cf_provisioner;
GRANT SELECT ON whatsapp_channels TO cf_provisioner;
CREATE POLICY prov_read ON tenants FOR SELECT TO cf_provisioner USING (true);
CREATE POLICY prov_add ON tenants FOR INSERT TO cf_provisioner WITH CHECK (true);
CREATE POLICY prov_add ON users FOR INSERT TO cf_provisioner WITH CHECK (true);
CREATE POLICY prov_add ON user_roles FOR INSERT TO cf_provisioner WITH CHECK (true);
CREATE POLICY prov_add ON audit_log FOR INSERT TO cf_provisioner WITH CHECK (true);
CREATE POLICY prov_read ON whatsapp_channels FOR SELECT TO cf_provisioner USING (true);

CREATE FUNCTION lookup_tenant(p_slug text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS
$$ SELECT id FROM public.tenants WHERE slug = p_slug::public.citext $$;

CREATE FUNCTION lookup_channel(p_number_id text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS
$$ SELECT tenant_id FROM public.whatsapp_channels WHERE provider_number_id = p_number_id $$;

CREATE FUNCTION signup_tenant(p_slug text, p_company text, p_currency text,
  p_timezone text, p_admin text, p_email text, p_password_hash text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE t uuid := gen_random_uuid(); u uuid := gen_random_uuid(); BEGIN
  INSERT INTO public.tenants (id,slug,name,currency,timezone)
    VALUES (t,p_slug,p_company,p_currency,p_timezone);
  INSERT INTO public.users (id,tenant_id,name,email,password_hash)
    VALUES (u,t,p_admin,p_email,p_password_hash);
  INSERT INTO public.user_roles VALUES (t,u,'tenant_admin');
  INSERT INTO public.audit_log (tenant_id,user_id,actor_type,action,entity,entity_id)
    VALUES (t,u,'system','tenant.signup','tenant',t);
  RETURN t;
END $$;

GRANT CREATE ON SCHEMA public TO cf_provisioner;
ALTER FUNCTION lookup_tenant(text) OWNER TO cf_provisioner;
ALTER FUNCTION lookup_channel(text) OWNER TO cf_provisioner;
ALTER FUNCTION signup_tenant(text,text,text,text,text,text,text) OWNER TO cf_provisioner;
REVOKE CREATE ON SCHEMA public FROM cf_provisioner;
REVOKE ALL ON FUNCTION lookup_tenant(text), lookup_channel(text),
  signup_tenant(text,text,text,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lookup_tenant(text), lookup_channel(text),
  signup_tenant(text,text,text,text,text,text,text) TO cf_api;
```

**The signup and lookup path.** These three functions are the only way to act before a tenant context exists. They are owned by a role that cannot log in or bypass RLS, and holds narrow grants and its own policies.

- Signup writes its audit row in the same transaction. The endpoint also needs email verification, a reserved-slug list and rate limiting.
- Lookups return only an ID. The API logs and rate-limits them; they do not write to `audit_log`.
- A CI test fails if any table with `tenant_id` lacks forced RLS.

## Offline sync and idempotency

Offline support is designed into the API in Phase 2 and the field app in Phase 4.

**Rules for every offline write**

- The device creates a UUID `Idempotency-Key` when the user acts, and reuses it on every retry.
- The server saves the key in the same transaction as the change. A repeat returns the saved response; the same key with a different body returns `422`.
- Updates to jobs, checklists and extra work send the `version` they were based on. A mismatch returns `409` with the current record.
- Keys are kept for at least 30 days, longer than the longest offline period supported.

The device stores today's jobs, forms, assets and an outbox in IndexedDB. It sends each job's actions in order, backing off with jitter on network errors, `429` and `5xx`. Other errors stop that job's queue and show the worker what happened. The app requests persistent storage, shows the unsynced count and blocks logout while items are waiting.

| Item | Retry | Conflict |
| --- | --- | --- |
| Status change | Same key; already at that status counts as success | Cancelled or reassigned job: keep local work, send to supervisor |
| Checklist | Same key; after a merge, a new key | Merge fields changed on one side; the worker chooses where both changed |
| Photo | Same attachment ID; marked `stored` only when the checksum matches | Photos only add, never overwrite |
| Signature | Same attachment ID and checksum | Records the job version the customer saw; if price or scope changed, hold for supervisor review |
| Extra work | Same key | Customer approval applies only to the version shown |

**WhatsApp webhooks**

1. Verify the provider signature, then find the tenant with `lookup_channel`.
2. Insert into `webhook_events`. A duplicate is acknowledged and not queued again; a sweeper re-queues unprocessed rows.
3. Reply quickly with success and process in a worker.
4. Delivery status only moves forward: `sent`, `delivered`, `read`. A late `sent` is ignored.

Outbound sends carry a `dedupe_key` and are throttled per tenant. If a worker dies after the provider accepts a message but before recording it, a duplicate is still possible unless the provider supports idempotent sends.

**Writing to `messages`**

- Inbound rows must always carry the provider's non-blank `provider_id`, as `CHECK (direction = 'out' OR provider_id IS NOT NULL)` requires. Insert with `ON CONFLICT (tenant_id, provider_id) DO NOTHING`.
- Outbound rows may be queued with a `NULL` `provider_id` and are deduplicated by `dedupe_key`. The worker updates the same row once the provider assigns an ID.
- Delivery updates only update an existing row. If the ID is not stored yet, leave the webhook event unprocessed and retry.

## Stock rules

Head-office and van-kit stock may not be taken below zero by `issue` or `use`.

- The service locks the item row (`SELECT ... FOR UPDATE`), sums the source location's movements and inserts, all in one transaction. The lock stops two requests spending the same stock.
- Explicit `adjust` and `return` entries are exempt, so records can be corrected. They need inventory permission or, for a return, the van's own worker, and are audit-logged.
- An offline `use` that would go negative is not discarded. It is held for the storekeeper to adjust stock and then post.

## Billing and tax

| Rule | Design |
| --- | --- |
| Storage | `numeric(14,3)`; arithmetic uses a decimal library, never floating point |
| Decimals | Per tenant, 0 to 3 |
| Tax | Tenant-managed rates; inclusive or exclusive pricing; each line keeps the rate used |
| Rounding | Half-up or half-even, per line or per document; optional cash increment recorded as `rounding_adjustment` |
| Display | Tenant locale decides number format; code or symbol is a tenant setting |
| Foreign currency | Rate, time and base-currency total are frozen when the invoice is issued |

An issued invoice is never recalculated when settings change; corrections void it and issue a new one. Payments are accepted only in the invoice currency. Country e-invoicing rules are not covered yet.

## AI guardrails

The AI worker's database role can read selected tables and insert suggestions. It cannot change core records. Inbound message text is treated as untrusted, and the model gets no write tools.

Approval is one transaction, run by a signed-in person through the API:

1. Lock the suggestion and confirm it is `proposed` and not expired.
2. Check the reviewer holds the permission for the underlying action.
3. Compare `target_version`; if the record changed, mark the suggestion `stale` and stop.
4. Apply the change through the normal service, with its usual validation.
5. Mark it `accepted` with reviewer and time, write the audit row, and commit.

Confidence only orders and labels suggestions. No score applies a change automatically.

## Role permission matrix

**F** full control · **E** view, create, edit · **V** view · **A** approve or reject · **O** own or assigned records only · **-** no access

Columns: TA tenant_admin, SV supervisor, DP dispatcher, SS sales_support, FW field_worker, SR surveyor, AC accounts, SK storekeeper. The ninth role, `customer`, is in the portal table below.

| Area | TA | SV | DP | SS | FW | SR | AC | SK |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Settings, templates, role labels | F | - | - | - | - | - | - | - |
| Users and roles | F | V | V | - | - | - | - | - |
| Leads | F | V | V | E | - | - | - | - |
| Customers and assets | F | V | E | E | O view | O edit | V | - |
| Jobs | F | E | E | V, create | O view | O view | V | V |
| Assignment and dispatch | F | E | E | - | - | - | - | - |
| Job execution | F | V | V | - | O edit | O edit | V | - |
| Extra work | F | A | V | V | O request | O request | V | - |
| Exceptions | F | A | E | - | O raise | O raise | - | - |
| Quotations | F | A | V | E | - | O draft | V | - |
| Contracts | F | V | V | E | - | - | V | - |
| Invoices and payments | F | V | - | - | - | - | E | - |
| Inventory and procurement | F | V | V | - | O van kit | - | V | E |
| Messages | F | V | E | E | - | - | E, billing only | - |
| AI suggestions | F | A | A, dispatch | A, leads | - | - | - | - |
| Reports | F | V | V, operations | V, sales | O view | O view | V, finance | V, stock |
| Audit log | V | V | - | - | - | - | - | - |

| Customer portal (own records only) | Allowed |
| --- | --- |
| Job status, report, bill | View |
| Quotes and extra work | Approve or reject |
| Contract | View, request renewal |

**Rules the grid cannot show**

- A user may hold several staff roles, so a small business can combine dispatcher and sales_support.
- Nobody can approve their own extra-work request or quotation, except a tenant_admin, and that override is logged.
- The last tenant_admin cannot be removed or deactivated.

**Mapping the demo roles.** Owner becomes `tenant_admin`, Technician `field_worker`, Sales Executive `sales_support`, and Store Keeper `storekeeper`. Office Staff has no direct match; the suggestion is `dispatcher` plus `sales_support`. `surveyor` is new.

## Role labels and enforcement

Role keys never change and are the only thing code checks. Labels come from `tenant_role_labels`, falling back to the platform default. A car wash can call `field_worker` "Washer" without changing any permission.

```ts
@Post('jobs/:id/assign')
@UseGuards(StaffGuard)
@Requires('job.assign')
assign(@Param('id') id: string, @Body() dto: AssignDto) { ... }

@Post('extra-work/:id/approve')   // under /portal/v1
@UseGuards(PortalGuard)
approve(@Portal() who: PortalPrincipal, @Param('id') id: string) { ... }
```

`StaffGuard` resolves permission and scope, and denies by default. `PortalPrincipal` carries no roles. A route with no declared guard or `@Public` fails the build's route test.

## Industry templates

A starter template (AC/HVAC, Car Wash, Solar, Pest Control, IT Support, Inspection) is copied into the tenant at signup, then edited freely.

| Part | Car Wash example |
| --- | --- |
| Job types | Express wash, Full detail |
| Statuses (category) | Booked (pending), On the Way (en_route), Washing (in_progress), Done (done) |
| Form fields | Before photo (required), Interior vacuumed (checkbox), Package (dropdown) |
| Role label | field_worker shown as Washer |

Reports, billing and the portal read the status category, never the label. Editing a form creates a new version, so finished jobs keep the form they were completed with.

## Phased plan

Each phase ends only when its checks pass.

| Phase | Builds | Done when |
| --- | --- | --- |
| 1. Foundation | Repository, Docker, migrations, signup, staff login, RLS, guards, role labels, idempotency layer, tax and currency settings, audit log, AC/HVAC seed | Cross-tenant tests are refused, every role matches the matrix, a repeated request has one effect |
| 2. Core operations API | Customers, assets, CSV import, leads, templates, jobs, assignments, exceptions, uploads, version checks | A lead converts to customer and job; overlapping and stale writes are refused |
| 3. Web admin | Dashboard, CRM, dispatch list, calendar and map, settings, translations and RTL | A dispatcher runs a full day in English and Arabic |
| 4. Field app | Job queue, asset scan, checklist, photos, extra work, signature, survey readings, offline outbox and conflicts | A job is finished in flight mode and syncs once, including after forced retries |
| 5. Customer portal | Portal auth, live status, approvals, report, bill status, renewal request | A customer approves work with no password; automated tests attempt cross-customer access (IDOR) on every `/portal/v1/*` endpoint and all are refused |
| 6. Commercial | Quotations, contracts, inventory, PO and GRN, invoices, payments, reminders, CSV exports, KPI reports | Stock, tax and invoice totals reconcile |
| 7. WhatsApp and AI | Webhooks, deduplication and rate limits, templates, delivery status, bot, AI drafts and scoring | Replayed webhooks have no extra effect; no AI change happens without approval |

### Migrations

The SQL above is the target schema. It will be split into numbered, per-module migrations, not run as one script.

| Migration | Contents | Phase |
| --- | --- | --- |
| 001 | Extensions, `role_key`, database roles, `apply_tenant_rls()` | 1 |
| 002 | `tenants`, `tax_rates` | 1 |
| 003 | Users, roles, labels, permissions, staff sessions | 1 |
| 004 | `audit_log`, `idempotency_keys`, `number_sequences` | 1 |
| 005 | `signup_tenant`, `lookup_tenant` and provisioner policies | 1 |
| 006 | Workflows, forms, job types, AC/HVAC seed | 1 |
| 007 | Customers, leads, assets | 2 |
| 008 | Jobs, assignments, events, responses, attachments, extra work, version triggers | 2 |
| 009 | Portal links and sessions | 5 |
| 010 | Contracts, quotations, inventory, invoices, payments | 6 |
| 011 | `messages` (for reminders) | 6 |
| 012 | WhatsApp channels, webhook events, bot sessions, `lookup_channel` | 7 |
| 013 | `ai_suggestions` and `cf_ai` grants | 7 |

- Each migration carries its own grants, revokes and policies, then calls `apply_tenant_rls()`.
- `jobs.contract_id` starts as a plain column in 008; migration 010 adds its foreign key.
- Phase 1 CI covers auth, RLS and idempotency on migrations 001 to 006 only. It does not depend on billing, messaging or AI tables. Later phases add their own tests.

## Decisions to confirm before Phase 1

1. **Stack:** NestJS, React and PostgreSQL as above?
2. **Tenant address:** one subdomain per company (proposed), or a shared login with a company code?
3. **Office Staff:** is the dispatcher plus sales_support mapping right?
4. **Offline window:** is 30 days of key retention enough for your longest time without signal?
5. **First tax market:** which country's invoice rules should Phase 6 meet first?

## Changelog (revision 3)

- **Messages:** added the insert and update rules for `provider_id`.
- **Portal tokens:** added the `tenant_id` filtering rule and Phase 5 IDOR tests on every portal endpoint.
- **Inventory:** added the negative-stock rule, with row locking and offline handling.
- **Migrations:** added the numbered per-module plan and limited Phase 1 CI to Phase 1 tables.

## Changelog (revision 2)

**Isolation and schema**

- `payments`: added the reference to `tenants`. It already had `tenant_id`, RLS coverage and the composite invoice key.
- `job_assignments`: composite keys were already present. Added the `tenants` reference, a check rejecting empty or unbounded ranges, and `NOT isempty(during)` on the exclusion.
- `jobs`: start and end must be both empty, or both set and in order.
- `stock_movements`: requires at least one location, and the two must differ.
- Added missing keys for actor and uploader columns, a date-order check on contracts, and explicit `WITH CHECK` in RLS.
- Added database roles, grants, forced RLS on `tenants`, and the signup, tenant and WhatsApp channel functions.

**Auth**

- Separate portal routes, guard, sessions and signing key.
- `customer` cannot be assigned to a user or given staff permissions.

**Offline and webhooks**

- Added idempotency keys, version triggers, device-generated attachment IDs, checksums and conflict rules.
- Added webhook event storage, channel mapping and forward-only delivery status.

**Billing and AI**

- Added tax rates, rounding, display and FX rules, and total checks.
- Added message deduplication and rate-limit support.
- Added AI confidence, source and expiry fields, a restricted database role and the approval transaction.

**Plan**

- Kept the seven phases; offline work is now in scope.


---

# Revision 4: Production Architecture Amendments

This section is normative and supersedes conflicting Revision 3 statements. Revision 3 material is retained for traceability. Where this section adds a rule, the rule applies to the production implementation.

## Revision 4 scope and status

Revision 4 strengthens the existing architecture without replacing its modular-monolith approach, four-layer tenant isolation, separate staff and customer authentication boundaries, offline-first design, append-only inventory ledger, human-approved AI workflow, or seven-phase delivery model.

The following labels are used:

- **MUST**: required for production correctness or security.
- **SHOULD**: recommended unless a documented product constraint prevents it.
- **OPTIONAL**: may be deferred without blocking the core product.

No country-specific tax, accounting, privacy, or e-invoicing compliance is claimed by this document. The first commercial jurisdiction must be confirmed before the relevant financial acceptance tests are finalized.

## 1. Architecture decisions and module boundaries

The system remains a TypeScript modular monolith:

- NestJS API with explicit domain modules.
- React and Vite web administration application.
- Installable offline-capable PWA for field workers.
- Customer portal with a separate authentication boundary.
- PostgreSQL as the transactional source of truth.
- Redis and BullMQ for asynchronous work.
- S3-compatible object storage for photos, signatures, reports, and documents.

The portal API may be a separately routed module in the same deployment. It is not a separate microservice.

### 1.1 Recommended backend modules

| Module | Responsibilities |
| --- | --- |
| Authentication | Staff credentials, sessions, refresh rotation, password reset |
| Tenants | Tenant provisioning, tenant settings, branding, locale |
| Users and RBAC | Staff identities, roles, permissions, scopes |
| CRM and Leads | Lead capture, assignment, activities, follow-ups, conversion |
| Customers | Customer profiles, contacts, locations |
| Assets | Customer equipment, identifiers, service history |
| Workflows | Job types, templates, statuses, transition policies |
| Jobs | Work orders, lifecycle, events, forms, attachments |
| Scheduling and Dispatch | Availability, shifts, assignments, route planning |
| Field Operations | Checklists, readings, photos, signatures, offline actions |
| Contracts and SLA | Service contracts, entitlements, SLA clocks and escalations |
| Inventory | Items, stock locations, reservations, movements, procurement |
| Quotations | Quote revisions, line snapshots, approval |
| Billing | Invoices, payments, credit notes, refunds |
| Complaints | Tickets, escalation, resolution and feedback |
| Workforce | Attendance, shifts, leave and technician availability |
| Notifications | Email, in-app notifications and reminders |
| WhatsApp | Channels, inbound/outbound messages and webhooks |
| AI | Suggestions, scoring, summaries and approval workflow |
| Reports | Operational, financial, SLA and workforce reporting |
| Audit | Append-only security and business audit trail |

Modules MUST call one another through application services or explicit domain interfaces. A module must not bypass another module's authorization or business validation by writing directly to its tables.

## 2. Database integrity amendments

The SQL in this section is migration guidance. Apply it after the corresponding Revision 3 tables exist. Names and migration ordering must be reconciled with the actual migration files before execution.

### 2.1 Job type and workflow status consistency

The existing foreign keys ensure that both a job type and status belong to the same tenant, but they do not ensure that the status belongs to the workflow configured for that job type.

Add a unique key that allows a composite reference to the workflow/status pair:

```sql
ALTER TABLE workflow_statuses
  ADD CONSTRAINT workflow_statuses_tenant_workflow_id_id_uq
  UNIQUE (tenant_id, workflow_id, id);

ALTER TABLE jobs
  ADD COLUMN workflow_id uuid;

-- Backfill workflow_id from the job type before making it NOT NULL.
UPDATE jobs j
SET workflow_id = jt.workflow_id
FROM job_types jt
WHERE jt.tenant_id = j.tenant_id
  AND jt.id = j.job_type_id;

ALTER TABLE jobs
  ALTER COLUMN workflow_id SET NOT NULL;

ALTER TABLE jobs
  ADD CONSTRAINT jobs_type_workflow_fk
  FOREIGN KEY (tenant_id, job_type_id, workflow_id)
  REFERENCES job_types (tenant_id, id, workflow_id);

ALTER TABLE job_types
  ADD CONSTRAINT job_types_tenant_id_workflow_uq
  UNIQUE (tenant_id, id, workflow_id);

ALTER TABLE jobs
  ADD CONSTRAINT jobs_status_workflow_fk
  FOREIGN KEY (tenant_id, workflow_id, status_id)
  REFERENCES workflow_statuses (tenant_id, workflow_id, id);
```

The composite unique constraint on `job_types` must be created before `jobs_type_workflow_fk`. If the database already has duplicate or invalid data, the migration must stop and report those rows rather than silently repairing them.

When a job type is changed, the service must also validate that the existing status is valid in the new workflow. A type change that cannot preserve a valid status must be rejected or performed as an explicit audited transition.

### 2.2 Customer, asset and contract consistency

Prevent jobs from linking a customer to another customer's asset or contract.

```sql
ALTER TABLE assets
  ADD CONSTRAINT assets_tenant_customer_id_id_uq
  UNIQUE (tenant_id, customer_id, id);

ALTER TABLE contracts
  ADD CONSTRAINT contracts_tenant_customer_id_id_uq
  UNIQUE (tenant_id, customer_id, id);

ALTER TABLE jobs
  ADD CONSTRAINT jobs_customer_asset_fk
  FOREIGN KEY (tenant_id, customer_id, asset_id)
  REFERENCES assets (tenant_id, customer_id, id);

ALTER TABLE jobs
  ADD CONSTRAINT jobs_customer_contract_fk
  FOREIGN KEY (tenant_id, customer_id, contract_id)
  REFERENCES contracts (tenant_id, customer_id, id);
```

Because nullable composite foreign-key columns use the default `MATCH SIMPLE` behaviour, a null asset or contract remains allowed. If the product requires an asset for a particular job type, enforce that as a job-type-specific rule.

The existing `contract_assets` relationship must also be restricted to assets belonging to the contract customer. Add `customer_id` to the association row and use composite foreign keys, or enforce the same invariant in a database trigger. Prefer the association-row approach:

```sql
ALTER TABLE contract_assets
  ADD COLUMN customer_id uuid;

UPDATE contract_assets ca
SET customer_id = c.customer_id
FROM contracts c
WHERE c.tenant_id = ca.tenant_id
  AND c.id = ca.contract_id;

ALTER TABLE contract_assets
  ALTER COLUMN customer_id SET NOT NULL;

ALTER TABLE contract_assets
  ADD CONSTRAINT contract_assets_contract_customer_fk
  FOREIGN KEY (tenant_id, customer_id, contract_id)
  REFERENCES contracts (tenant_id, customer_id, id);

ALTER TABLE contract_assets
  ADD CONSTRAINT contract_assets_asset_customer_fk
  FOREIGN KEY (tenant_id, customer_id, asset_id)
  REFERENCES assets (tenant_id, customer_id, id);
```

### 2.3 Lead conversion and activity history

Add conversion metadata, lost reasons, assignment and a durable activity timeline.

```sql
ALTER TABLE leads
  ADD COLUMN converted_at timestamptz,
  ADD COLUMN converted_by uuid,
  ADD COLUMN conversion_source text,
  ADD COLUMN lost_reason text,
  ADD COLUMN next_follow_up_at timestamptz,
  ADD COLUMN assigned_to uuid,
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE leads
  ADD CONSTRAINT leads_converted_customer_check
  CHECK ((status = 'converted') = (customer_id IS NOT NULL));

ALTER TABLE leads
  ADD CONSTRAINT leads_converted_metadata_check
  CHECK (
    status <> 'converted'
    OR (converted_at IS NOT NULL AND converted_by IS NOT NULL)
  );

ALTER TABLE leads
  ADD CONSTRAINT leads_converted_by_fk
  FOREIGN KEY (tenant_id, converted_by) REFERENCES users (tenant_id, id);

ALTER TABLE leads
  ADD CONSTRAINT leads_assigned_to_fk
  FOREIGN KEY (tenant_id, assigned_to) REFERENCES users (tenant_id, id);

CREATE TABLE lead_activities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  lead_id uuid NOT NULL,
  actor_id uuid,
  activity_type text NOT NULL CHECK (
    activity_type IN (
      'created','called','email_sent','message_sent','note_added',
      'status_changed','assigned','follow_up_scheduled',
      'converted','marked_lost'
    )
  ),
  details jsonb NOT NULL DEFAULT '{}',
  occurred_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, lead_id) REFERENCES leads (tenant_id, id),
  FOREIGN KEY (tenant_id, actor_id) REFERENCES users (tenant_id, id)
);

CREATE INDEX lead_activities_timeline_idx
  ON lead_activities (tenant_id, lead_id, occurred_at DESC);
```

Lead conversion MUST execute in one database transaction. It must lock the lead row, verify that the lead is not already converted, create or reuse the intended customer according to an explicit duplicate policy, update conversion metadata, and append the activity record. The endpoint must support idempotent retries. A unique customer-per-lead reference may be added if the business rule is one customer created from exactly one lead; do not add it if customers can legitimately consolidate multiple leads.

`lost_reason` is required when status becomes a lost state. If a `lost` status is introduced, update the status constraint and add a matching check. Do not overload `converted` to represent lost leads.

### 2.4 Job lifecycle and audit fields

```sql
ALTER TABLE jobs
  ADD COLUMN priority text NOT NULL DEFAULT 'normal'
    CHECK (priority IN ('low','normal','high','urgent')),
  ADD COLUMN actual_started_at timestamptz,
  ADD COLUMN actual_completed_at timestamptz,
  ADD COLUMN cancelled_at timestamptz,
  ADD COLUMN cancellation_reason text,
  ADD COLUMN created_by uuid,
  ADD COLUMN updated_by uuid,
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE jobs
  ADD CONSTRAINT jobs_created_by_fk
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id);

ALTER TABLE jobs
  ADD CONSTRAINT jobs_updated_by_fk
  FOREIGN KEY (tenant_id, updated_by) REFERENCES users (tenant_id, id);

ALTER TABLE jobs
  ADD CONSTRAINT jobs_actual_time_order_check
  CHECK (
    actual_started_at IS NULL
    OR actual_completed_at IS NULL
    OR actual_completed_at >= actual_started_at
  );

ALTER TABLE jobs
  ADD CONSTRAINT jobs_cancel_reason_check
  CHECK (
    (cancelled_at IS NULL AND cancellation_reason IS NULL)
    OR (cancelled_at IS NOT NULL AND nullif(trim(cancellation_reason), '') IS NOT NULL)
  );
```

`starts_at` and `ends_at` remain scheduled time fields. The new `actual_*` fields represent execution time. The service must set actual timestamps when the corresponding lifecycle transition is accepted. A cancelled job must not be treated as completed. Reopening a completed or cancelled job requires an explicit permission and an audit event.

Use `job_events` as an append-only event timeline. Add indexes for common queries:

```sql
CREATE INDEX jobs_dispatch_schedule_idx
  ON jobs (tenant_id, starts_at, status_id);

CREATE INDEX jobs_customer_history_idx
  ON jobs (tenant_id, customer_id, created_at DESC);

CREATE INDEX job_events_job_timeline_idx
  ON job_events (tenant_id, job_id, at DESC);
```

### 2.5 Workflow transition policy

Add an explicit transition table. The fixed status `category` remains the stable reporting and integration value; tenant labels remain display-only.

```sql
CREATE TABLE workflow_transitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  workflow_id uuid NOT NULL,
  from_status_id uuid NOT NULL,
  to_status_id uuid NOT NULL,
  permission text NOT NULL,
  requires_reason boolean NOT NULL DEFAULT false,
  required_fields text[] NOT NULL DEFAULT '{}',
  active boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, workflow_id, from_status_id, to_status_id),
  FOREIGN KEY (tenant_id, workflow_id) REFERENCES workflows (tenant_id, id),
  FOREIGN KEY (tenant_id, workflow_id, from_status_id)
    REFERENCES workflow_statuses (tenant_id, workflow_id, id),
  FOREIGN KEY (tenant_id, workflow_id, to_status_id)
    REFERENCES workflow_statuses (tenant_id, workflow_id, id),
  CHECK (from_status_id <> to_status_id)
);
```

Every status-changing API command must load the current status and an active matching transition, authorize the actor for `permission`, validate required fields and reason, update the job with optimistic concurrency, and append a `job_events` record in the same transaction. A general `job.edit` permission does not imply permission to perform every transition.

### 2.6 Scheduling, availability and workforce

Keep `job_assignments` as the source of assignment intervals and retain its exclusion constraint. Add workforce availability records and shift/leave records. Availability validation is performed transactionally by the scheduling service; it must not be treated as a substitute for the assignment overlap exclusion constraint.

```sql
CREATE TABLE staff_shifts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  user_id uuid NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  shift_type text NOT NULL DEFAULT 'working'
    CHECK (shift_type IN ('working','break','on_call')),
  status text NOT NULL DEFAULT 'planned'
    CHECK (status IN ('planned','confirmed','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id)
);

CREATE TABLE staff_leave (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  user_id uuid NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  leave_type text NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected','cancelled')),
  approved_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, approved_by) REFERENCES users (tenant_id, id)
);

CREATE TABLE staff_attendance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  user_id uuid NOT NULL,
  check_in_at timestamptz NOT NULL,
  check_out_at timestamptz,
  check_in_lat numeric(9,6),
  check_in_lng numeric(9,6),
  check_out_lat numeric(9,6),
  check_out_lng numeric(9,6),
  source text NOT NULL CHECK (source IN ('mobile','web','admin')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (check_out_at IS NULL OR check_out_at >= check_in_at),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id)
);

CREATE INDEX staff_shifts_user_time_idx
  ON staff_shifts (tenant_id, user_id, starts_at, ends_at);

CREATE INDEX staff_leave_user_time_idx
  ON staff_leave (tenant_id, user_id, starts_at, ends_at);

CREATE INDEX staff_attendance_user_time_idx
  ON staff_attendance (tenant_id, user_id, check_in_at DESC);
```

A user may not be assigned to a job when an approved leave or non-working interval conflicts with the assignment. The service must check tenant timezone, shift boundaries, breaks and approved leave. For concurrent scheduling, lock the relevant user/availability rows or use a serializable transaction with bounded retry. Keep the database exclusion constraint as the final protection against overlapping active assignments.

Travel-time and route optimization are advisory planning inputs. A route recommendation must never silently override an assignment or working-hours rule.

### 2.7 Contract visit consumption

`visits_used` must not be incremented with an unsafe read-modify-write sequence. Use a single guarded update inside the transaction that completes the eligible visit:

```sql
UPDATE contracts
SET visits_used = visits_used + 1,
    next_visit_on = $3
WHERE tenant_id = $1
  AND id = $2
  AND visits_used < visits_total
  AND ends_on >= CURRENT_DATE
RETURNING id, visits_used, visits_total;
```

The service must require exactly one returned row, and must use a unique job/contract visit-consumption record so that retries cannot consume the same visit twice. Define whether cancelled, no-show and revisit jobs consume a visit before implementation.

### 2.8 Inventory ledger semantics and reservations

The stock ledger remains append-only. Every movement is a positive quantity with a source, destination, or both:

- Goods receipt: supplier/receiving process to warehouse location.
- Warehouse-to-van transfer: warehouse source and van destination.
- Van-to-warehouse return: van source and warehouse destination.
- Job consumption: van or warehouse source and no destination.
- Stock correction: explicit adjustment with a reason and approval.

The service must validate allowed reason/location combinations. Do not infer movement direction from free-text fields. A transfer is one ledger row with both locations set. Consumption has a source and null destination. A receipt has a null source and a destination.

For reservations, add a separate table. Reservations do not change physical on-hand stock; they reduce available-to-promise quantity.

```sql
CREATE TABLE stock_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  item_id uuid NOT NULL,
  stock_location_id uuid NOT NULL,
  job_id uuid NOT NULL,
  qty numeric(12,3) NOT NULL CHECK (qty > 0),
  status text NOT NULL DEFAULT 'reserved'
    CHECK (status IN ('reserved','released','consumed','expired')),
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, item_id) REFERENCES items (tenant_id, id),
  FOREIGN KEY (tenant_id, stock_location_id) REFERENCES stock_locations (tenant_id, id),
  FOREIGN KEY (tenant_id, job_id) REFERENCES jobs (tenant_id, id)
);

CREATE INDEX stock_reservations_active_idx
  ON stock_reservations (tenant_id, item_id, stock_location_id)
  WHERE status = 'reserved';
```

All stock-changing commands must lock a stable per-item/location balance key or serialize through a dedicated balance row, calculate on-hand from committed movements, subtract active reservations where relevant, validate the operation, and append the movement in the same transaction. The initial ledger-sum approach is correct but may become expensive. If a cached balance table is introduced later, it must be transactionally maintained and periodically reconciled against the immutable ledger.

Optional batch and serial tracking should be added only for industries that need traceability. If enabled, every movement must reference the relevant batch/serial identity and quantity rules must prevent a serial-numbered unit from being moved or consumed twice.

### 2.9 Financial line items and payment integrity

The existing JSONB line snapshots may remain as a document snapshot for rendering, but normalized line rows are required for reliable financial reporting and reconciliation.

```sql
CREATE TABLE invoice_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  invoice_id uuid NOT NULL,
  line_number int NOT NULL CHECK (line_number > 0),
  description text NOT NULL,
  item_id uuid,
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),
  unit_price numeric(14,3) NOT NULL CHECK (unit_price >= 0),
  discount_amount numeric(14,3) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  tax_name text,
  tax_rate_percent numeric(7,4) NOT NULL DEFAULT 0 CHECK (tax_rate_percent >= 0),
  net_amount numeric(14,3) NOT NULL,
  tax_amount numeric(14,3) NOT NULL,
  gross_amount numeric(14,3) NOT NULL,
  UNIQUE (tenant_id, invoice_id, line_number),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices (tenant_id, id),
  FOREIGN KEY (tenant_id, item_id) REFERENCES items (tenant_id, id),
  CHECK (discount_amount <= quantity * unit_price),
  CHECK (gross_amount = net_amount + tax_amount)
);

ALTER TABLE payments
  ADD COLUMN payment_reference text,
  ADD COLUMN provider text,
  ADD COLUMN provider_payment_id text,
  ADD COLUMN received_by uuid,
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE payments
  ADD CONSTRAINT payments_received_by_fk
  FOREIGN KEY (tenant_id, received_by) REFERENCES users (tenant_id, id);

CREATE UNIQUE INDEX payments_provider_payment_uq
  ON payments (tenant_id, provider, provider_payment_id)
  WHERE provider_payment_id IS NOT NULL;
```

The payment service must lock the invoice row before accepting a payment, calculate the already-settled amount in invoice currency, reject an amount that exceeds the outstanding balance unless an explicit overpayment policy exists, and use provider idempotency/reference checks. Payment status must not be inferred from a client-supplied value.

Add credit notes and refunds as separate records with references to the original invoice/payment. Never delete or rewrite a settled payment to represent a refund. Refunds must be separately authorized, idempotent and auditable.

The `invoices.status` value should be derived or maintained transactionally from issue, void and payment state. Consider separating document state (`draft`, `issued`, `void`) from settlement state (`unpaid`, `part_paid`, `paid`, `overdue`) rather than overloading one status column.

### 2.10 Idempotency principal and retention

Add a principal type to distinguish staff, portal customers and system integrations:

```sql
ALTER TABLE idempotency_keys
  ADD COLUMN principal_type text NOT NULL DEFAULT 'staff'
    CHECK (principal_type IN ('staff','customer','system','integration'));
```

The uniqueness boundary remains tenant, principal and key. The API must verify that a repeated key has the same normalized request hash. A mismatch returns `422`; an identical completed request returns the stored response. Key retention must exceed the maximum supported offline period plus a safety margin. Cleanup must not delete keys for requests that are still processing.

### 2.11 Consistent timestamps and soft deletion

New mutable business tables should have `created_at` and `updated_at`. Use a shared trigger or application service to maintain `updated_at`; do not rely on developers remembering to set it.

Do not use soft deletion indiscriminately. Financial, inventory, audit and job-history records should be immutable or archived according to explicit retention rules. For master data such as customers, assets, users and items, prefer an `active` or `archived_at` field where historical references must remain valid.

Every user-facing list endpoint must exclude archived records by default while allowing authorized historical access.

## 3. Audit model and database roles

### 3.1 Audit actor model

The existing audit log has an `actor_type` but only a staff `user_id`. Add a customer principal reference and request metadata. Keep the table append-only.

```sql
ALTER TABLE audit_log
  ADD COLUMN customer_id uuid,
  ADD COLUMN request_id text,
  ADD COLUMN source text,
  ADD COLUMN ip_address inet,
  ADD COLUMN user_agent text;

ALTER TABLE audit_log
  ADD CONSTRAINT audit_customer_fk
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id);

ALTER TABLE audit_log
  ADD CONSTRAINT audit_actor_consistency_check
  CHECK (
    (actor_type = 'user' AND user_id IS NOT NULL AND customer_id IS NULL)
    OR (actor_type = 'customer' AND customer_id IS NOT NULL AND user_id IS NULL)
    OR (actor_type = 'system' AND user_id IS NULL AND customer_id IS NULL)
  );
```

If a background worker acts on behalf of a staff member, record the worker as the system actor and include the initiating principal in structured `changes` or dedicated metadata. Do not misrepresent a system action as a direct human action.

Audit sensitive actions including role changes, login/session events, customer data exports, job transitions, quote approvals, extra-work approvals, inventory adjustments, invoice issue/void, payments, refunds and AI suggestion decisions.

### 3.2 Enforce append-only behaviour

The application role must not update or delete audit rows. Add a trigger that rejects updates and deletes as defence in depth. A separately controlled retention/archival process may operate under a dedicated privileged role with an approved retention policy. The API role must not own tables, policies, or privileged functions.

### 3.3 Explicit LOGIN roles and memberships

The existing `cf_api`, `cf_ai` and `cf_provisioner` roles are group roles with `NOLOGIN`. Production provisioning must create separate login roles and grant membership explicitly. Passwords or secrets must be supplied by the deployment secret manager, never committed to migrations.

Example role shape, to be executed by a database administrator in the deployment environment:

```sql
CREATE ROLE cf_api_login LOGIN INHERIT NOBYPASSRLS;
GRANT cf_api TO cf_api_login;

CREATE ROLE cf_ai_login LOGIN INHERIT NOBYPASSRLS;
GRANT cf_ai TO cf_ai_login;

CREATE ROLE cf_provisioner_login LOGIN INHERIT NOBYPASSRLS;
GRANT cf_provisioner TO cf_provisioner_login;
```

The exact deployment may use managed identity or certificate-based authentication instead of static passwords. The runtime login roles must not own tenant tables and must not have `BYPASSRLS`.

Review default privileges for every migration owner. Ensure future tables do not accidentally grant access to `PUBLIC`. The migration owner, runtime API, AI worker and provisioning roles must remain distinct.

The provisioning functions are privileged boundaries. Review their ownership, `EXECUTE` grants, input validation, slug reservation, email verification and rate limits. A `SECURITY DEFINER` function must have a fixed safe `search_path`, narrowly scoped privileges, and no dynamic SQL built from untrusted input.

### 3.4 RLS test requirements

CI must connect using the same LOGIN roles used in deployment, not a superuser or table owner. Tests must verify:

- Missing tenant context returns no tenant rows and cannot insert tenant rows.
- Tenant A cannot read, insert, update or delete Tenant B rows.
- Composite foreign keys reject cross-tenant references.
- Provisioning functions cannot be used to enumerate sensitive tenant data.
- AI role can read only approved tables and cannot mutate core records.
- Portal access is restricted to the session's customer, not merely the tenant.
- Every new table with `tenant_id` has forced RLS and an appropriate policy.
- Migration and maintenance roles are not accidentally available to the application.

## 4. Offline device and synchronization security

Add a device registry. The server must be able to revoke a lost, stolen or retired device.

```sql
CREATE TABLE user_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  user_id uuid NOT NULL,
  device_key_hash text NOT NULL,
  device_label text,
  platform text,
  registered_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz,
  revoked_at timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, device_key_hash),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id)
);

CREATE INDEX user_devices_user_active_idx
  ON user_devices (tenant_id, user_id)
  WHERE revoked_at IS NULL;
```

The device credential must be stored hashed on the server. Do not treat a device ID as proof of identity. Device revocation must invalidate future synchronization and refresh operations for that device.

### 4.1 Local data protection

The PWA must:

- Cache only the minimum data needed for assigned work.
- Avoid storing passwords, refresh tokens or raw magic-link tokens in IndexedDB.
- Use platform-provided secure storage where available for sensitive key material.
- Encrypt sensitive local data where the supported platform permits a defensible key-management model.
- Clear or cryptographically invalidate tenant data on logout, user revocation or device revocation when the device is online.
- Apply a documented local retention period.
- Show the user whether work is local, queued, uploading, synchronized or in conflict.

Browser-side encryption is not a complete defence against a compromised device or active XSS. The threat model must state this limitation. Apply a strict Content Security Policy, avoid unsafe HTML injection, validate uploads and keep dependencies patched.

### 4.2 Offline session expiry and recovery

An expired session must not cause queued work to be deleted. The app must preserve the encrypted outbox, pause synchronization, request reauthentication and resume only after the server confirms the user's active status and device authorization.

If the user or device has been revoked, the app must not upload new business changes. Preserve a recoverable local export or supervisor-assisted recovery path where policy allows, and clearly mark the work as blocked. Do not silently discard captured work.

### 4.3 Attachment upload recovery

Use stable device-generated attachment IDs, SHA-256 checksums and upload state. For large files, use multipart or resumable uploads when supported by the storage provider. The server must verify file size, declared and detected MIME type, ownership, tenant, job access and checksum before marking the attachment stored.

Signatures must retain the job version and customer approval context that was shown at capture time. A material scope or price change requires renewed approval.

## 5. SLA and complaint management

### 5.1 SLA policies

SLA management is part of Phase 6. The initial data model should support policies, targets, business calendars and escalation rules.

```sql
CREATE TABLE sla_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  name text NOT NULL,
  priority text NOT NULL CHECK (priority IN ('low','normal','high','urgent')),
  response_minutes int NOT NULL CHECK (response_minutes > 0),
  resolution_minutes int NOT NULL CHECK (resolution_minutes > 0),
  business_hours_only boolean NOT NULL DEFAULT true,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE TABLE job_sla_instances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  job_id uuid NOT NULL,
  sla_policy_id uuid NOT NULL,
  response_due_at timestamptz NOT NULL,
  resolution_due_at timestamptz NOT NULL,
  first_response_at timestamptz,
  resolved_at timestamptz,
  response_breached_at timestamptz,
  resolution_breached_at timestamptz,
  paused_minutes int NOT NULL DEFAULT 0 CHECK (paused_minutes >= 0),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','paused','met','breached','cancelled')),
  FOREIGN KEY (tenant_id, job_id) REFERENCES jobs (tenant_id, id),
  FOREIGN KEY (tenant_id, sla_policy_id) REFERENCES sla_policies (tenant_id, id),
  UNIQUE (tenant_id, job_id)
);

CREATE TABLE sla_escalation_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  sla_policy_id uuid NOT NULL,
  threshold_percent numeric(5,2) NOT NULL
    CHECK (threshold_percent > 0 AND threshold_percent <= 100),
  notify_role role_key,
  notify_user_id uuid,
  channel text NOT NULL CHECK (channel IN ('in_app','email','whatsapp')),
  active boolean NOT NULL DEFAULT true,
  FOREIGN KEY (tenant_id, sla_policy_id) REFERENCES sla_policies (tenant_id, id),
  FOREIGN KEY (tenant_id, notify_user_id) REFERENCES users (tenant_id, id)
);
```

Business-hour calculations must use the tenant's configured timezone and calendar, including holidays and approved pauses. SLA clock start, pause, resume and stop conditions must be defined per service type. Persist the calculated due timestamps and the policy snapshot used so later policy edits do not rewrite historical SLA outcomes.

### 5.2 Complaints and service tickets

```sql
CREATE TABLE service_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  number bigint NOT NULL,
  customer_id uuid NOT NULL,
  job_id uuid,
  category text NOT NULL,
  subject text NOT NULL,
  description text NOT NULL,
  priority text NOT NULL DEFAULT 'normal'
    CHECK (priority IN ('low','normal','high','urgent')),
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','assigned','in_progress','waiting_customer','resolved','closed')),
  assigned_to uuid,
  opened_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  closed_at timestamptz,
  resolution_summary text,
  created_by uuid,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  FOREIGN KEY (tenant_id, job_id) REFERENCES jobs (tenant_id, id),
  FOREIGN KEY (tenant_id, assigned_to) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id)
);

CREATE TABLE service_ticket_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  ticket_id uuid NOT NULL,
  actor_id uuid,
  event_type text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}',
  occurred_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES service_tickets (tenant_id, id),
  FOREIGN KEY (tenant_id, actor_id) REFERENCES users (tenant_id, id)
);
```

Tickets need assignment history, comments, attachments, escalation events and customer-visible updates. Ticket status changes must use a transition policy comparable to job transitions.

## 6. Reporting and technician performance

Technician performance is derived from auditable operational events, not manually entered scores. Reports should include:

- Jobs completed per period.
- First-time fix rate, with a documented denominator and revisit window.
- Revisit rate.
- Average time from actual start to completion.
- On-time arrival rate, with a defined appointment tolerance.
- Travel time where location collection and consent/policy permit it.
- Customer feedback and rating distribution.
- Attendance and scheduled-versus-actual working time.
- SLA compliance.

Do not use a single opaque productivity score as the sole basis for employment or compensation decisions. Show metric definitions, date ranges, excluded jobs and data completeness.

Reports should use indexed queries or read models. Do not add a complex analytics warehouse until operational query volume justifies it.

## 7. API conventions

All APIs must be versioned. Staff endpoints remain under `/api/v1/*`; customer portal endpoints remain under `/portal/v1/*`.

### 7.1 Validation and errors

Use NestJS DTO validation and a shared validation schema strategy. Validate all path parameters, query parameters, request bodies and uploaded metadata. Reject unknown or unexpected fields for security-sensitive commands.

Use a consistent error envelope:

```json
{
  "error": {
    "code": "JOB_VERSION_CONFLICT",
    "message": "The job has changed since it was loaded.",
    "request_id": "request-correlation-id",
    "details": {
      "current_version": 4
    }
  }
}
```

Do not expose stack traces, SQL errors, secrets, internal storage paths or cross-tenant record existence.

Recommended status codes:

| Condition | HTTP |
| --- | --- |
| Invalid request | 400 |
| Unauthenticated | 401 |
| Authenticated but forbidden | 403 |
| Record not found or not visible | 404 |
| Version or state conflict | 409 |
| Idempotency key reused with different body | 422 |
| Rate limited | 429 |
| Unexpected server failure | 500 |

### 7.2 Pagination and filtering

Use bounded pagination with a stable sort. Cursor pagination is preferred for large event timelines and message histories. Every list endpoint must enforce tenant and permission scope before applying user-supplied filters. Validate sort keys against an allowlist; never interpolate arbitrary SQL identifiers.

### 7.3 API documentation

Generate OpenAPI documentation from DTOs and route metadata. Document authentication schemes, permissions, idempotency requirements, conflict responses, rate limits and upload flows. The generated API contract must be tested against the implementation in CI.

## 8. RBAC amendments

Retain the existing role keys and role-label separation. Add explicit permissions for the new modules and map each permission to a role and scope.

Recommended permission families:

| Permission | Purpose |
| --- | --- |
| `job.transition` | Perform an allowed job status transition |
| `schedule.manage` | Create and change technician schedules |
| `schedule.view` | View schedules within permitted scope |
| `staff.attendance.manage` | Correct or approve attendance records |
| `staff.leave.approve` | Approve or reject leave |
| `sla.manage` | Configure SLA policies |
| `sla.view` | View SLA performance |
| `ticket.manage` | Assign and manage service tickets |
| `ticket.resolve` | Resolve tickets |
| `inventory.reserve` | Reserve stock for jobs |
| `inventory.adjust` | Post approved stock adjustments |
| `payment.record` | Record a payment |
| `payment.refund` | Approve and process refunds |
| `invoice.issue` | Issue an invoice |
| `invoice.void` | Void an invoice |
| `report.export` | Export permitted reports |
| `device.revoke` | Revoke a registered field device |

The role matrix must be updated to include SLA, complaints, workforce, scheduling, devices and the new financial actions. Keep least privilege as the default. A user with view access must not be able to trigger a state-changing command.

The last active tenant administrator protection must be enforced transactionally, including concurrent attempts to deactivate or demote administrators.

## 9. Revised phased delivery plan

The seven-phase structure is retained.

| Phase | Scope additions and emphasis | Exit criteria |
| --- | --- | --- |
| 1. Foundation and security | Role provisioning, RLS, sessions, audit model, permissions, idempotency, migration framework | Tests run under real runtime login roles; cross-tenant access and unauthorized mutations are refused |
| 2. CRM and field operations API | Lead activity/conversion, customers, assets, job lifecycle, workflow transitions, attachments | Lead conversion is idempotent; cross-customer asset links and invalid transitions are rejected |
| 3. Admin dashboard, dispatch and scheduling | Calendar, availability, shifts, leave, dispatch board, map and technician assignment | Conflicting assignments and assignments during approved leave are refused |
| 4. Field worker app | PWA, device registry, offline outbox, checklists, photos, signatures, stock usage | Offline work survives app closure and session expiry; authorized recovery and sync are verified |
| 5. Customer portal | Customer-scoped access, quotes, approvals, reports, bills and ticket submission | Cross-customer IDOR tests fail safely on every portal endpoint |
| 6. Commercial operations | Contracts, SLA, tickets, inventory reservations, procurement, invoices, payments, credit notes, refunds, workforce reporting | Stock, payment, invoice and SLA calculations reconcile under concurrency tests |
| 7. WhatsApp and AI | Webhooks, messaging, bot, AI suggestions, scoring and reporting automation | Replayed events have no duplicate effect; AI cannot write core records without human approval |

### 9.1 Migration ordering

Add the following migration groups to the existing sequence. Exact numbering may be adjusted if the repository already has applied migrations, but applied migrations must never be edited in place.

| Migration group | Contents | Phase |
| --- | --- | --- |
| 014 | Lead metadata and lead activities | 2 |
| 015 | Job lifecycle fields and integrity constraints | 2 |
| 016 | Workflow transition policies | 2 |
| 017 | Scheduling, shifts, leave and attendance | 3 |
| 018 | Device registry and offline security support | 4 |
| 019 | SLA policies, SLA instances and escalation rules | 6 |
| 020 | Service tickets and ticket events | 5 or 6 |
| 021 | Invoice line items, payment controls, credit notes and refunds | 6 |
| 022 | Stock reservations and optional traceability extensions | 6 |
| 023 | Reporting indexes and approved read models | 6 |
| 024 | Final permission seed and role-matrix verification | Relevant phase |

Every migration must include its grants, revokes, RLS policy and indexes, then run the RLS coverage check. Backfills must be deterministic, observable and safe to retry. Use expand-and-contract migrations for changes to populated tables.

## 10. Testing strategy

Testing is a release gate, not a final-phase activity.

### 10.1 Unit tests

Test domain calculations and rules, including:

- Workflow transition evaluation.
- SLA business-hour calculations.
- Tax, discount, rounding and currency calculations.
- Stock availability and reservation calculations.
- Contract visit consumption.
- Permission and scope resolution.
- Idempotency request hashing.

### 10.2 Integration tests

Use PostgreSQL for tests involving RLS, exclusion constraints, locking, composite foreign keys and triggers. SQLite is not an adequate substitute for these production-specific behaviours.

Test:

- RLS under actual API, AI and provisioning login roles.
- Tenant and customer isolation.
- Concurrent job assignment.
- Concurrent stock consumption.
- Concurrent payment recording.
- Duplicate lead conversion.
- Duplicate webhook delivery.
- Idempotent offline retry.
- Stale job and form versions.
- Revoked device synchronization.
- Audit immutability.
- Workflow and SLA transitions.

### 10.3 End-to-end tests

Use browser automation for:

- Lead-to-customer-to-job flow.
- Dispatch and technician reassignment.
- Offline job completion and later synchronization.
- Customer quote and extra-work approval.
- Complaint submission and resolution.
- Invoice issue and partial payment.
- Role-specific access restrictions.

## 11. Production operations and reliability

### 11.1 Backups and recovery

Production MUST have:

- Automated encrypted database backups.
- Point-in-time recovery where supported by the PostgreSQL hosting platform.
- Object-storage versioning or an equivalent recovery strategy for critical files.
- Documented recovery point objective (RPO) and recovery time objective (RTO).
- Regular restore drills.
- Separate backup credentials and access controls.

A backup is not considered validated until a restore test has succeeded.

### 11.2 Observability

Use structured logs with request IDs and tenant-safe correlation fields. Do not log passwords, tokens, magic links, payment credentials, signatures or unnecessary personal data.

Monitor:

- API latency and error rate.
- Database connection saturation and slow queries.
- Redis availability and queue depth.
- Worker failures and retry counts.
- Webhook processing delay.
- Offline synchronization failures.
- Object-storage upload failures.
- SLA breach job processing.
- Authentication anomalies.

### 11.3 Deployment

Use separate development, staging and production environments. Run migrations as a controlled deployment step using a migration identity, not the runtime API role. Use health checks, graceful shutdown, worker draining and rollback procedures.

Database migrations are not always safely reversible. Each migration must document whether rollback is supported and what recovery action is required.

## 12. Product decisions requiring owner confirmation

The following decisions remain product-owner inputs and must not be guessed by the implementation team:

1. First tax and invoicing jurisdiction: India, UAE, or both.
2. Tenant entry point: company subdomain, shared login with tenant selection, or both.
3. Whether a customer may have multiple portal users and contacts.
4. Whether a job can have multiple service visits and multiple technicians.
5. Which job outcomes consume a contract visit: completed, no-show, revisit or cancelled.
6. Maximum supported offline duration and local-data retention period.
7. Whether GPS tracking is required, optional or disabled, including consent and retention policy.
8. Whether stock reservations are mandatory for every scheduled job or optional.
9. Whether payment collection is manual, gateway-based or both.
10. Which industries require batch or serial-number traceability.
11. Whether customer complaints are a standalone ticket or always linked to a job.
12. Whether the field application remains PWA-only or gains a native wrapper later.

## 13. Revision 4 changelog

### Architecture and scope

- Retained the NestJS modular monolith, React/Vite, PostgreSQL, Redis/BullMQ and object storage.
- Added explicit module boundaries for scheduling, workforce, SLA, complaints and financial operations.
- Retained the seven-phase roadmap.

### Database and integrity

- Added workflow/status consistency requirements.
- Added customer/asset/contract consistency constraints.
- Expanded lead conversion and activity history.
- Added job lifecycle fields and transition policies.
- Added workforce schedules, leave and attendance.
- Added stock reservations and clarified stock movement semantics.
- Added normalized invoice lines and payment controls.
- Added principal type to idempotency records.
- Added audit actor consistency and lifecycle timestamp standards.

### Security and offline

- Added explicit LOGIN role provisioning and role membership requirements.
- Strengthened RLS testing requirements.
- Added audit immutability controls.
- Added device registration and revocation.
- Added offline session-expiry, local-data and upload-recovery rules.

### Product capabilities

- Added SLA management.
- Added complaints and service tickets.
- Added technician performance reporting.
- Added scheduling and workforce management.

### Delivery and operations

- Expanded migration ordering.
- Added PostgreSQL-specific integration tests.
- Added backup, recovery, monitoring and deployment requirements.
- Identified product-owner decisions that remain open.

---

# Revision 4 implementation gate

Revision 4 is an architecture specification, not proof that the system is implemented or that every SQL fragment has been executed against a production database.

Before Phase 1 is declared complete, the engineering team MUST:

1. Convert the schema into ordered migrations.
2. Run migrations against a clean PostgreSQL instance.
3. Run migrations against a representative populated upgrade database.
4. Test all constraints and RLS policies using actual runtime roles.
5. Verify every foreign-key target has the required unique key.
6. Test concurrency-sensitive operations using parallel transactions.
7. Confirm that the RBAC matrix and seeded permissions agree.
8. Generate and review the OpenAPI contract.
9. Run automated security and end-to-end tests.
10. Record any deferred requirements as explicit, approved backlog items.

Any SQL example that requires adaptation to existing production data must be implemented as a reviewed migration with a preflight query and a deterministic backfill. Do not run the examples blindly against production.
