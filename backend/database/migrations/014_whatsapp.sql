-- Up Migration
-- Phase 7, architecture group 012 (WhatsApp channels, webhook events, bot sessions, lookup_channel)
-- with the messages table of group 011, which Phase 6 did not need. The request calls it 012; 012
-- and 013 were already used by the commercial phase, so it is 014 (section 9.1).
-- Decided 2026-12-22 (PO-30): Meta's Cloud API, and a bot that answers customers.
-- Rollback: not supported. Recover by restoring a backup.

-- A company's WhatsApp number. The access token is encrypted by the application with a key the
-- database never sees. A number belongs to one company only once Meta has confirmed that the
-- company's token may use it, so nobody can claim a number by typing it in.
CREATE TABLE whatsapp_channels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  provider text NOT NULL DEFAULT 'meta' CHECK (provider = 'meta'),
  provider_number_id text NOT NULL CHECK (provider_number_id ~ '^[0-9]{5,32}$'),
  business_account_id text NOT NULL CHECK (business_account_id ~ '^[0-9]{5,32}$'),
  access_token text NOT NULL,  -- sealed; never returned by the API
  display_number text,
  verified_name text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','disabled')),
  bot_enabled boolean NOT NULL DEFAULT false,
  messages_per_minute int NOT NULL DEFAULT 60 CHECK (messages_per_minute BETWEEN 1 AND 600),
  problem text,  -- why Meta last refused the token or the number
  verified_at timestamptz,
  created_by uuid NOT NULL,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,provider_number_id),
  CHECK (status <> 'active' OR verified_at IS NOT NULL),
  FOREIGN KEY (tenant_id,created_by) REFERENCES users(tenant_id,id));
CREATE UNIQUE INDEX one_company_per_number ON whatsapp_channels (provider_number_id) WHERE status = 'active';

-- Who the company talks to. Meta leaves out the phone number of some people who use a username, so
-- its own user ID identifies them as well.
CREATE TABLE whatsapp_contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  phone text CHECK (phone ~ '^[1-9][0-9]{6,14}$'),
  provider_user_id text CHECK (length(provider_user_id) BETWEEN 1 AND 200),
  profile_name text CHECK (length(profile_name) <= 200),  -- what the person calls themselves
  customer_id uuid,
  linked_by uuid,  -- NULL when the number matched one customer by itself
  opted_out_at timestamptz,
  needs_person_at timestamptz,  -- waiting for an answer from the office
  last_channel_id uuid,
  last_inbound_at timestamptz,
  last_message_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  CHECK (num_nonnulls(phone, provider_user_id) > 0),
  CHECK (linked_by IS NULL OR customer_id IS NOT NULL),
  FOREIGN KEY (tenant_id,customer_id) REFERENCES customers(tenant_id,id),
  FOREIGN KEY (tenant_id,linked_by) REFERENCES users(tenant_id,id),
  FOREIGN KEY (tenant_id,last_channel_id) REFERENCES whatsapp_channels(tenant_id,id));
CREATE UNIQUE INDEX whatsapp_contacts_phone_uq ON whatsapp_contacts (tenant_id, phone) WHERE phone IS NOT NULL;
CREATE UNIQUE INDEX whatsapp_contacts_user_uq ON whatsapp_contacts (tenant_id, provider_user_id)
  WHERE provider_user_id IS NOT NULL;
CREATE INDEX whatsapp_contacts_recent_idx ON whatsapp_contacts (tenant_id, last_message_at DESC NULLS LAST, id);
CREATE INDEX whatsapp_contacts_customer_idx ON whatsapp_contacts (tenant_id, customer_id);

-- Copies of the templates Meta has reviewed. They are written and approved at Meta.
CREATE TABLE message_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  business_account_id text NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 512),
  language text NOT NULL CHECK (length(language) BETWEEN 2 AND 20),
  category text NOT NULL,
  body text NOT NULL,
  parameters jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(parameters) = 'array'),  -- names in order
  named boolean NOT NULL DEFAULT false,
  provider_status text NOT NULL,
  usable boolean NOT NULL,  -- approved, and made of nothing this app cannot fill in
  synced_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,business_account_id,name,language));

-- What Meta reported, once for each message and each step of its delivery. Written before
-- anything happens because of it; the unique key is what makes a repeat harmless.
CREATE TABLE webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  provider text NOT NULL CHECK (provider = 'meta'),
  event_key text NOT NULL CHECK (length(event_key) BETWEEN 1 AND 400),
  channel_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('message','status')),
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'received' CHECK (status IN ('received','processed','dead')),
  attempts int NOT NULL DEFAULT 0,
  last_error text,
  received_at timestamptz NOT NULL DEFAULT now(),
  queued_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,provider,event_key),
  CHECK ((status = 'processed') = (processed_at IS NOT NULL)),
  FOREIGN KEY (tenant_id,channel_id) REFERENCES whatsapp_channels(tenant_id,id));
CREATE INDEX webhook_events_waiting_idx ON webhook_events (tenant_id, queued_at) WHERE status = 'received';
CREATE INDEX webhook_events_dead_idx ON webhook_events (tenant_id, received_at DESC) WHERE status = 'dead';

CREATE TABLE messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,  -- the order of arrival, as Meta's times are whole seconds
  tenant_id uuid NOT NULL REFERENCES tenants,
  channel_id uuid NOT NULL,
  contact_id uuid NOT NULL,
  customer_id uuid,  -- whose history it belongs to; it stays there if the number changes hands
  direction text NOT NULL CHECK (direction IN ('in','out')),
  origin text NOT NULL CHECK (origin IN ('customer','staff','bot','ai')),
  kind text NOT NULL CHECK (kind IN ('text','template','other')),
  body text CHECK (length(body) <= 4096),
  template_id uuid,
  parameters jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(parameters) = 'array'),
  sent_by uuid,
  provider_id text CHECK (length(btrim(provider_id)) BETWEEN 1 AND 300),
  dedupe_key text CHECK (length(dedupe_key) BETWEEN 1 AND 200),
  throttled boolean NOT NULL DEFAULT false,
  status text CHECK (status IN ('queued','sending','sent','delivered','read','failed')),
  attempts int NOT NULL DEFAULT 0,
  next_attempt_at timestamptz,
  error_code text,
  error text,
  at timestamptz NOT NULL DEFAULT now(),
  claimed_at timestamptz,
  sent_at timestamptz,
  delivered_at timestamptz,
  read_at timestamptz,
  failed_at timestamptz,
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,provider_id),
  UNIQUE (tenant_id,dedupe_key),
  CONSTRAINT messages_shape_check CHECK (CASE direction
    WHEN 'in' THEN provider_id IS NOT NULL AND origin = 'customer' AND status IS NULL AND sent_by IS NULL
    ELSE dedupe_key IS NOT NULL AND origin <> 'customer' AND status IS NOT NULL END),
  CONSTRAINT messages_sender_check CHECK (origin NOT IN ('staff','ai') OR sent_by IS NOT NULL),
  CONSTRAINT messages_template_check CHECK ((kind = 'template') = (template_id IS NOT NULL)),
  CONSTRAINT messages_waiting_check CHECK ((status = 'queued') = (next_attempt_at IS NOT NULL) OR direction = 'in'),
  FOREIGN KEY (tenant_id,channel_id) REFERENCES whatsapp_channels(tenant_id,id),
  FOREIGN KEY (tenant_id,contact_id) REFERENCES whatsapp_contacts(tenant_id,id),
  FOREIGN KEY (tenant_id,customer_id) REFERENCES customers(tenant_id,id),
  FOREIGN KEY (tenant_id,template_id) REFERENCES message_templates(tenant_id,id),
  FOREIGN KEY (tenant_id,sent_by) REFERENCES users(tenant_id,id));
CREATE INDEX messages_thread_idx ON messages (tenant_id, contact_id, at DESC, seq DESC);
CREATE INDEX messages_customer_idx ON messages (tenant_id, customer_id, at DESC, seq DESC) WHERE customer_id IS NOT NULL;
CREATE INDEX messages_due_idx ON messages (tenant_id, channel_id, next_attempt_at) WHERE status = 'queued';
CREATE INDEX messages_claimed_idx ON messages (tenant_id, channel_id, claimed_at) WHERE direction = 'out';

-- What was said is never rewritten, and delivery only moves forward. A message whose fate was
-- unknown may still turn out to have been sent.
CREATE FUNCTION protect_message() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  delivery constant text[] := ARRAY['status','provider_id','attempts','next_attempt_at','claimed_at','error_code','error',
    'sent_at','delivered_at','read_at','failed_at','customer_id'];
  steps constant text[] := ARRAY['queued','sending','sent','delivered','read'];
BEGIN
  IF to_jsonb(NEW) - delivery IS DISTINCT FROM to_jsonb(OLD) - delivery
     OR (OLD.provider_id IS NOT NULL AND NEW.provider_id IS DISTINCT FROM OLD.provider_id)
     OR (OLD.customer_id IS NOT NULL AND NEW.customer_id IS DISTINCT FROM OLD.customer_id) THEN
    RAISE EXCEPTION 'a message is not rewritten' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN RETURN NEW; END IF;
  IF OLD.direction = 'in'
     OR (OLD.status = 'failed' AND OLD.error_code IS DISTINCT FROM 'OUTCOME_UNKNOWN')
     OR (OLD.status = 'failed' AND NEW.status IN ('queued','sending'))
     OR (NEW.status = 'failed' AND OLD.status IN ('delivered','read'))
     OR (NEW.status <> 'failed' AND OLD.status <> 'failed'
         AND array_position(steps, NEW.status) < array_position(steps, OLD.status)
         AND NOT (OLD.status = 'sending' AND NEW.status = 'queued')) THEN
    RAISE EXCEPTION 'delivery only moves forward' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER protect BEFORE UPDATE ON messages FOR EACH ROW EXECUTE FUNCTION protect_message();
CREATE TRIGGER no_delete BEFORE DELETE ON messages FOR EACH ROW EXECUTE FUNCTION reject_append_only();

-- Where the bot is with one contact. It is only ever a customer's side of a menu; it holds no
-- right to change anything.
CREATE TABLE bot_sessions (
  tenant_id uuid NOT NULL REFERENCES tenants,
  contact_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('menu','describe_request','person')),
  language text NOT NULL CHECK (language IN ('en','ar')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id,contact_id),
  FOREIGN KEY (tenant_id,contact_id) REFERENCES whatsapp_contacts(tenant_id,id));

CREATE TRIGGER set_updated_at BEFORE UPDATE ON whatsapp_channels FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER version BEFORE UPDATE ON whatsapp_channels FOR EACH ROW EXECUTE FUNCTION bump_version();

GRANT SELECT, INSERT, UPDATE ON whatsapp_channels, whatsapp_contacts, message_templates, messages TO cf_api;
GRANT SELECT, INSERT, UPDATE, DELETE ON webhook_events, bot_sessions TO cf_api;

SELECT apply_tenant_rls();

-- The portal shows no messages; staff notes and other people's numbers are in the same tables.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['whatsapp_channels','whatsapp_contacts','message_templates','webhook_events','messages','bot_sessions'] LOOP
    EXECUTE format($p$CREATE POLICY portal_customer ON %I AS RESTRICTIVE
      USING (nullif(current_setting('app.customer_id', true), '') IS NULL)$p$, t);
  END LOOP;
END $$;

-- The only way to learn whose number a webhook is about. It answers for confirmed numbers only.
GRANT SELECT (tenant_id, provider_number_id, status) ON whatsapp_channels TO cf_provisioner;
CREATE POLICY prov_read ON whatsapp_channels FOR SELECT TO cf_provisioner USING (true);
CREATE FUNCTION lookup_channel(p_number_id text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS
$$ SELECT tenant_id FROM public.whatsapp_channels WHERE provider_number_id = p_number_id AND status = 'active' $$;
REVOKE ALL ON FUNCTION lookup_channel(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lookup_channel(text) TO cf_api;
GRANT CREATE ON SCHEMA public TO cf_provisioner;
ALTER FUNCTION lookup_channel(text) OWNER TO cf_provisioner;
REVOKE CREATE ON SCHEMA public FROM cf_provisioner;
