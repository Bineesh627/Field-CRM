-- Up Migration
-- Decision D3 (product owner, 2026-12-23): no WhatsApp conversation is started without an explicit
-- opt-in, with separate consent for service messages and for marketing. Not part of the architecture's
-- groups. The rules and how they are read: docs/PHASE7_COMPLETION_PLAN.md, step 2.
--
-- Existing contacts are not assumed to have agreed. Those who sent STOP are recorded as withdrawn.
-- Rollback: not supported. Recover by restoring a backup.

-- Every time somebody agreed or stopped agreeing. Never changed; the newest row for a purpose counts.
CREATE TABLE whatsapp_consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  tenant_id uuid NOT NULL REFERENCES tenants,
  contact_id uuid NOT NULL,
  -- Whose number it was and which, at that moment. Filled in by the trigger below.
  customer_id uuid,
  phone text,
  provider_user_id text,
  purpose text NOT NULL CHECK (purpose IN ('service','marketing')),
  -- 'invalid' ends a consent whose number has come to belong to somebody else.
  status text NOT NULL CHECK (status IN ('granted','withdrawn','invalid')),
  source text NOT NULL CHECK (source IN ('paper','web_form','phone','in_person','email','whatsapp','portal','system')),
  obtained_at timestamptz NOT NULL,  -- when the person said it
  recorded_at timestamptz NOT NULL DEFAULT now(),
  recorded_by uuid,
  message_id uuid,  -- the message in which they said it
  wording text CHECK (length(btrim(wording)) BETWEEN 1 AND 1000),  -- what they agreed to
  note text CHECK (length(note) <= 1000),
  UNIQUE (tenant_id,id),
  CONSTRAINT whatsapp_consents_names_somebody CHECK (num_nonnulls(phone, provider_user_id) > 0),
  CONSTRAINT whatsapp_consents_needs_wording CHECK (status <> 'granted' OR wording IS NOT NULL),
  CONSTRAINT whatsapp_consents_names_recorder CHECK ((source IN ('whatsapp','portal','system')) = (recorded_by IS NULL)),
  CONSTRAINT whatsapp_consents_ended_by_system CHECK ((source = 'system') = (status = 'invalid')),
  -- What a customer writes never agrees to marketing, and to service only with the message to show for it.
  CONSTRAINT whatsapp_consents_chat_is_service_only CHECK (source <> 'whatsapp' OR status <> 'granted' OR (purpose = 'service' AND message_id IS NOT NULL)),
  CONSTRAINT whatsapp_consents_message_is_chat CHECK (message_id IS NULL OR source = 'whatsapp'),
  FOREIGN KEY (tenant_id,contact_id) REFERENCES whatsapp_contacts(tenant_id,id),
  FOREIGN KEY (tenant_id,customer_id) REFERENCES customers(tenant_id,id),
  FOREIGN KEY (tenant_id,recorded_by) REFERENCES users(tenant_id,id),
  FOREIGN KEY (tenant_id,message_id) REFERENCES messages(tenant_id,id));
CREATE INDEX whatsapp_consents_newest_idx ON whatsapp_consents (tenant_id, contact_id, purpose, seq DESC);

GRANT SELECT, INSERT ON whatsapp_consents TO cf_api;
SELECT apply_tenant_rls();

-- Customers may opt in and out in the portal. For that the portal reaches the contacts of its own
-- customer, which it could not see before. Messages, numbers of the company and all else stay closed.
DROP POLICY portal_customer ON whatsapp_contacts;
CREATE POLICY portal_customer ON whatsapp_contacts AS RESTRICTIVE
  USING (nullif(current_setting('app.customer_id', true), '') IS NULL
    OR customer_id = nullif(current_setting('app.customer_id', true), '')::uuid);
CREATE POLICY portal_customer ON whatsapp_consents AS RESTRICTIVE
  USING (nullif(current_setting('app.customer_id', true), '') IS NULL OR contact_id IN (SELECT w.id FROM whatsapp_contacts w));

-- Those who sent STOP before this was kept. The migration identity is subject to RLS (C-06).
DO $$
DECLARE
  tenant_ids uuid[];
  t uuid;
BEGIN
  SET LOCAL ROLE cf_provisioner;
  SELECT coalesce(array_agg(x), '{}') INTO tenant_ids FROM public.list_tenant_ids() x;
  RESET ROLE;
  FOREACH t IN ARRAY tenant_ids LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    INSERT INTO public.whatsapp_consents (tenant_id,contact_id,customer_id,phone,provider_user_id,purpose,status,source,obtained_at,note)
    SELECT w.tenant_id, w.id, w.customer_id, w.phone, w.provider_user_id, p.purpose, 'withdrawn', 'whatsapp', w.opted_out_at,
      'Carried over: they had sent STOP before consent was recorded.'
    FROM public.whatsapp_contacts w CROSS JOIN (VALUES ('service'),('marketing')) p(purpose) WHERE w.opted_out_at IS NOT NULL;
    IF EXISTS (SELECT 1 FROM public.whatsapp_contacts w WHERE w.opted_out_at IS NOT NULL
        AND (SELECT count(*) FROM public.whatsapp_consents c WHERE c.contact_id = w.id) <> 2) THEN
      RAISE EXCEPTION 'an opt-out was not carried over for tenant %', t;
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;

CREATE FUNCTION fill_whatsapp_consent() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE contact record;
BEGIN
  -- Waits for whoever is sending to this person at the moment, and makes the next one wait.
  SELECT w.customer_id, w.phone, w.provider_user_id INTO contact FROM public.whatsapp_contacts w
    WHERE w.tenant_id = NEW.tenant_id AND w.id = NEW.contact_id FOR UPDATE;
  NEW.customer_id := contact.customer_id;
  NEW.phone := contact.phone;
  NEW.provider_user_id := contact.provider_user_id;
  NEW.recorded_at := clock_timestamp();
  IF NEW.obtained_at > NEW.recorded_at + interval '5 minutes' THEN
    RAISE EXCEPTION 'consent cannot come from the future' USING ERRCODE = 'check_violation';
  END IF;
  NEW.obtained_at := least(NEW.obtained_at, NEW.recorded_at);
  IF NEW.message_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.messages m
      WHERE m.tenant_id = NEW.tenant_id AND m.id = NEW.message_id AND m.contact_id = NEW.contact_id AND m.direction = 'in') THEN
    RAISE EXCEPTION 'this message is not theirs' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'granted' AND EXISTS (SELECT 1 FROM public.whatsapp_consents c WHERE c.tenant_id = NEW.tenant_id
      AND c.contact_id = NEW.contact_id AND c.purpose = NEW.purpose AND c.status = 'withdrawn' AND c.obtained_at > NEW.obtained_at) THEN
    RAISE EXCEPTION 'they have withdrawn since' USING ERRCODE = 'CF010';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER fill BEFORE INSERT ON whatsapp_consents FOR EACH ROW EXECUTE FUNCTION fill_whatsapp_consent();
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON whatsapp_consents FOR EACH ROW EXECUTE FUNCTION reject_append_only();

-- The mark on the contact follows the history, so lists and the bot need not look it up.
CREATE FUNCTION mark_whatsapp_opt_out() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE public.whatsapp_contacts w
    SET opted_out_at = CASE NEW.status WHEN 'withdrawn' THEN greatest(w.opted_out_at, NEW.obtained_at) END
    WHERE w.tenant_id = NEW.tenant_id AND w.id = NEW.contact_id;
  RETURN NULL;
END $$;
CREATE TRIGGER mark AFTER INSERT ON whatsapp_consents FOR EACH ROW
  WHEN (NEW.purpose = 'service' AND NEW.status IN ('granted','withdrawn')) EXECUTE FUNCTION mark_whatsapp_opt_out();

CREATE FUNCTION whatsapp_consent(p_tenant uuid, p_contact uuid, p_purpose text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT c.status FROM public.whatsapp_consents c
    WHERE c.tenant_id = p_tenant AND c.contact_id = p_contact AND c.purpose = p_purpose ORDER BY c.seq DESC LIMIT 1), 'missing')
$$;

-- Whoever agreed may not be who reads the number now. A withdrawal stays what it is.
CREATE FUNCTION end_whatsapp_consent() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.whatsapp_consents (tenant_id,contact_id,purpose,status,source,obtained_at)
  SELECT NEW.tenant_id, NEW.id, p.purpose, 'invalid', 'system', now() FROM (VALUES ('service'),('marketing')) p(purpose)
  WHERE public.whatsapp_consent(NEW.tenant_id, NEW.id, p.purpose) = 'granted';
  RETURN NULL;
END $$;
CREATE TRIGGER end_consent AFTER UPDATE ON whatsapp_contacts FOR EACH ROW
  WHEN ((OLD.customer_id IS NOT NULL AND NEW.customer_id IS DISTINCT FROM OLD.customer_id)
    OR (OLD.phone IS NOT NULL AND NEW.phone IS DISTINCT FROM OLD.phone)) EXECUTE FUNCTION end_whatsapp_consent();

-- The one place where it is decided whether a message may go out. NULL means yes, otherwise why not.
CREATE FUNCTION whatsapp_refusal(p_tenant uuid, p_contact uuid, p_template uuid, p_dedupe text, p_at timestamptz) RETURNS text
LANGUAGE plpgsql STABLE AS $$
DECLARE
  contact record;
  template record;
  in_window boolean;
  state text;
BEGIN
  SELECT w.last_inbound_at, w.opted_out_at INTO contact FROM public.whatsapp_contacts w WHERE w.tenant_id = p_tenant AND w.id = p_contact;
  -- WhatsApp's customer service window: REPLY_WINDOW_HOURS in packages/validation.
  in_window := coalesce(contact.last_inbound_at + interval '24 hours' > p_at, false);
  IF contact.opted_out_at IS NOT NULL OR public.whatsapp_consent(p_tenant, p_contact, 'service') = 'withdrawn' THEN
    -- Only the one answer to their own STOP, which tells them that it worked.
    IF p_template IS NULL AND in_window AND p_dedupe = (SELECT 'bot:' || c.message_id || ':0' FROM public.whatsapp_consents c
        WHERE c.tenant_id = p_tenant AND c.contact_id = p_contact AND c.purpose = 'service' ORDER BY c.seq DESC LIMIT 1) THEN
      RETURN NULL;
    END IF;
    RETURN 'CONTACT_OPTED_OUT';
  END IF;
  IF p_template IS NULL THEN
    RETURN CASE WHEN in_window THEN NULL ELSE 'TEMPLATE_NEEDED' END;
  END IF;
  SELECT upper(m.category) IN ('UTILITY','AUTHENTICATION') AS service, m.usable INTO template
    FROM public.message_templates m WHERE m.tenant_id = p_tenant AND m.id = p_template;
  IF template.usable IS NOT TRUE THEN RETURN 'TEMPLATE_NOT_USABLE'; END IF;
  -- Marketing is never an answer to what they wrote, and an unknown category counts as marketing.
  IF template.service AND in_window THEN RETURN NULL; END IF;
  state := public.whatsapp_consent(p_tenant, p_contact, CASE WHEN template.service THEN 'service' ELSE 'marketing' END);
  RETURN CASE state WHEN 'granted' THEN NULL ELSE 'CONSENT_' || upper(state) END;
END $$;

-- Holds for everything that is ever queued or sent, whichever part of the program it comes from.
CREATE FUNCTION enforce_whatsapp_consent() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE why text;
BEGIN
  PERFORM 1 FROM public.whatsapp_contacts w WHERE w.tenant_id = NEW.tenant_id AND w.id = NEW.contact_id FOR SHARE;
  why := public.whatsapp_refusal(NEW.tenant_id, NEW.contact_id, NEW.template_id, NEW.dedupe_key, coalesce(NEW.claimed_at, now()));
  IF why IS NOT NULL THEN
    RAISE EXCEPTION 'this message may not be sent: %', why USING ERRCODE = 'CF009';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER consent_on_queue BEFORE INSERT ON messages FOR EACH ROW
  WHEN (NEW.direction = 'out') EXECUTE FUNCTION enforce_whatsapp_consent();
CREATE TRIGGER consent_on_send BEFORE UPDATE ON messages FOR EACH ROW
  WHEN (NEW.direction = 'out' AND NEW.status = 'sending' AND OLD.status IS DISTINCT FROM 'sending') EXECUTE FUNCTION enforce_whatsapp_consent();

REVOKE ALL ON FUNCTION whatsapp_consent(uuid,uuid,text), whatsapp_refusal(uuid,uuid,uuid,text,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION whatsapp_consent(uuid,uuid,text), whatsapp_refusal(uuid,uuid,uuid,text,timestamptz) TO cf_api;

-- The portal may not see the company's numbers. It learns only whether there is one, and only about
-- the company it is open for.
CREATE FUNCTION company_uses_whatsapp() RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  customer constant text := coalesce(current_setting('app.customer_id', true), '');
  answer boolean;
BEGIN
  -- The portal's boundary hides the numbers from this look too, so it is lifted for this one question.
  PERFORM set_config('app.customer_id', '', true);
  SELECT EXISTS (SELECT 1 FROM public.whatsapp_channels
    WHERE tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid AND status = 'active') INTO answer;
  PERFORM set_config('app.customer_id', customer, true);
  RETURN answer;
END $$;
REVOKE ALL ON FUNCTION company_uses_whatsapp() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION company_uses_whatsapp() TO cf_api;
GRANT CREATE ON SCHEMA public TO cf_provisioner;
ALTER FUNCTION company_uses_whatsapp() OWNER TO cf_provisioner;
REVOKE CREATE ON SCHEMA public FROM cf_provisioner;
