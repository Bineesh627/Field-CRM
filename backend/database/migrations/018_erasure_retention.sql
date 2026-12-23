-- Up Migration
-- Requirement 2 for accepting Phase 7: erasing a customer, and how long texts are kept. Decisions D4 to
-- D7 of the product owner, 2026-12-23. Not part of the architecture's groups. What goes, what stays and
-- why: docs/PHASE7_COMPLETION_PLAN.md, step 3.
--
-- Rows are kept, so the books still add up. Only personal text goes. This claims no compliance with any
-- country's law on privacy or on keeping records.
-- Rollback: not supported. Recover by restoring a backup.

------------------------------------------------------------------------------------------------
-- The role that may blank texts. Nobody can sign in as it, and it runs only inside the two functions
-- at the end of this file. It holds UPDATE on the text columns listed below and on nothing else, so
-- no mistake in those functions can change an amount, a number, a date or a state of the books.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cf_eraser') THEN
    BEGIN
      CREATE ROLE cf_eraser NOLOGIN NOBYPASSRLS;
    EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
    END;
  END IF;
END $$;
GRANT cf_eraser TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
GRANT USAGE ON SCHEMA public TO cf_eraser;

------------------------------------------------------------------------------------------------
-- Settings and records

ALTER TABLE tenants
  ADD COLUMN message_retention_months int NOT NULL DEFAULT 12,
  -- How long the law wants invoices kept whole (D5). Unknown until the product owner names the years, so
  -- it is empty, nothing is removed, and no login of the program may fill it in.
  ADD COLUMN invoice_buyer_years int,
  ADD CONSTRAINT tenants_message_retention CHECK (message_retention_months BETWEEN 1 AND 60),
  ADD CONSTRAINT tenants_invoice_buyer_period CHECK (invoice_buyer_years BETWEEN 1 AND 100);
GRANT UPDATE (message_retention_months) ON tenants TO cf_api;

ALTER TABLE customers ADD COLUMN erased_at timestamptz;
ALTER TABLE ai_suggestions ADD COLUMN texts_removed_at timestamptz;

-- While a customer is on hold nothing of theirs is erased, whatever its age.
CREATE TABLE customer_holds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  customer_id uuid NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  placed_by uuid NOT NULL,
  placed_at timestamptz NOT NULL DEFAULT now(),
  lifted_by uuid,
  lifted_at timestamptz,
  UNIQUE (tenant_id,id),
  CONSTRAINT customer_holds_lifted_by_somebody CHECK ((lifted_at IS NULL) = (lifted_by IS NULL)),
  FOREIGN KEY (tenant_id,customer_id) REFERENCES customers(tenant_id,id),
  FOREIGN KEY (tenant_id,placed_by) REFERENCES users(tenant_id,id),
  FOREIGN KEY (tenant_id,lifted_by) REFERENCES users(tenant_id,id));
CREATE UNIQUE INDEX one_hold_per_customer ON customer_holds (tenant_id, customer_id) WHERE lifted_at IS NULL;

CREATE TABLE erasure_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  customer_id uuid NOT NULL,
  -- 'erasing' means that the texts are gone and files are still being removed from storage.
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','cancelled','refused','erasing','completed')),
  requested_by uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  erase_after timestamptz NOT NULL,  -- set by the trigger below
  refusal text CHECK (refusal IN ('open_work','on_hold')),
  closed_by uuid,
  closed_at timestamptz,
  erased_at timestamptz,
  completed_at timestamptz,
  UNIQUE (tenant_id,id),
  CONSTRAINT erasure_requests_refused_for_a_reason CHECK ((status = 'refused') = (refusal IS NOT NULL)),
  CONSTRAINT erasure_requests_closed_unerased CHECK ((status IN ('cancelled','refused')) = (closed_at IS NOT NULL)),
  CONSTRAINT erasure_requests_cancelled_by_somebody CHECK (status <> 'cancelled' OR closed_by IS NOT NULL),
  CONSTRAINT erasure_requests_erased CHECK ((status IN ('erasing','completed')) = (erased_at IS NOT NULL)),
  CONSTRAINT erasure_requests_completed CHECK ((status = 'completed') = (completed_at IS NOT NULL)),
  FOREIGN KEY (tenant_id,customer_id) REFERENCES customers(tenant_id,id),
  FOREIGN KEY (tenant_id,requested_by) REFERENCES users(tenant_id,id),
  FOREIGN KEY (tenant_id,closed_by) REFERENCES users(tenant_id,id));
CREATE UNIQUE INDEX one_erasure_per_customer ON erasure_requests (tenant_id, customer_id)
  WHERE status IN ('waiting','erasing','completed');
CREATE INDEX erasure_requests_recent_idx ON erasure_requests (tenant_id, requested_at DESC, id);

-- Files that still have to go. The keys are made of IDs.
CREATE TABLE erasure_files (
  tenant_id uuid NOT NULL REFERENCES tenants,
  request_id uuid NOT NULL,
  storage_key text NOT NULL,
  deleted_at timestamptz,
  PRIMARY KEY (tenant_id,request_id,storage_key),
  FOREIGN KEY (tenant_id,request_id) REFERENCES erasure_requests(tenant_id,id));

GRANT SELECT, INSERT ON customer_holds, erasure_requests TO cf_api;
GRANT UPDATE (lifted_by, lifted_at) ON customer_holds TO cf_api;
GRANT UPDATE (status, refusal, closed_by, closed_at, completed_at) ON erasure_requests TO cf_api;
GRANT SELECT ON erasure_files TO cf_api;
GRANT UPDATE (deleted_at) ON erasure_files TO cf_api;

SELECT apply_tenant_rls();
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['customer_holds','erasure_requests','erasure_files'] LOOP
    EXECUTE format($p$CREATE POLICY portal_customer ON %I AS RESTRICTIVE
      USING (nullif(current_setting('app.customer_id', true), '') IS NULL)$p$, t);
  END LOOP;
END $$;

INSERT INTO role_permissions (role, permission, scope) VALUES ('tenant_admin','customer.erase','all');

-- What has to be finished first (D7). Work from a phone or used parts that still wait for a decision
-- keep a job open, and an invoice is settled only when nobody owes anybody anything.
CREATE FUNCTION customer_open_work(p_tenant uuid, p_customer uuid, OUT open_jobs int, OUT unsettled_invoices int)
LANGUAGE sql STABLE AS $$
  SELECT
    (SELECT count(*)::int FROM public.jobs j
      JOIN public.workflow_statuses s ON s.tenant_id = j.tenant_id AND s.id = j.status_id
      WHERE j.tenant_id = p_tenant AND j.customer_id = p_customer AND (s.category NOT IN ('done','cancelled')
        OR EXISTS (SELECT 1 FROM public.sync_reviews r WHERE r.tenant_id = j.tenant_id AND r.job_id = j.id AND r.status = 'open')
        OR EXISTS (SELECT 1 FROM public.stock_use_holds h WHERE h.tenant_id = j.tenant_id AND h.job_id = j.id AND h.status = 'held'))),
    (SELECT count(*)::int FROM public.invoices i
      JOIN public.invoice_settlement s ON s.tenant_id = i.tenant_id AND s.invoice_id = i.id
      WHERE i.tenant_id = p_tenant AND i.customer_id = p_customer
        AND (i.document_status = 'draft' OR (i.document_status = 'issued' AND s.balance <> 0)))
$$;
REVOKE ALL ON FUNCTION customer_open_work(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION customer_open_work(uuid,uuid) TO cf_api, cf_eraser;

-- The waiting time and the order of the steps hold whatever a service does.
CREATE FUNCTION protect_erasure_request() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  work record;
  steps constant text[] := ARRAY['status','refusal','closed_by','closed_at','erased_at','completed_at'];
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.status := 'waiting';
    NEW.requested_at := now();
    NEW.erase_after := now() + interval '7 days';  -- ERASURE_WAIT_DAYS in packages/validation
    IF (SELECT c.erased_at FROM public.customers c WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.customer_id FOR NO KEY UPDATE) IS NOT NULL THEN
      RAISE EXCEPTION 'this customer has been erased' USING ERRCODE = 'CF011';
    END IF;
    IF EXISTS (SELECT 1 FROM public.customer_holds h WHERE h.tenant_id = NEW.tenant_id AND h.customer_id = NEW.customer_id AND h.lifted_at IS NULL) THEN
      RAISE EXCEPTION 'this customer is on hold' USING ERRCODE = 'CF013';
    END IF;
    SELECT * INTO work FROM public.customer_open_work(NEW.tenant_id, NEW.customer_id);
    IF work.open_jobs + work.unsettled_invoices > 0 THEN
      RAISE EXCEPTION 'this customer has open work' USING ERRCODE = 'CF012';
    END IF;
    RETURN NEW;
  END IF;
  IF to_jsonb(NEW) - steps IS DISTINCT FROM to_jsonb(OLD) - steps
     OR NOT ((OLD.status = 'waiting' AND NEW.status IN ('cancelled','refused'))
       OR (OLD.status = 'waiting' AND NEW.status = 'erasing' AND current_user = 'cf_eraser')
       OR (OLD.status = 'erasing' AND NEW.status = 'completed' AND NEW.erased_at = OLD.erased_at
         AND NOT EXISTS (SELECT 1 FROM public.erasure_files f WHERE f.tenant_id = OLD.tenant_id AND f.request_id = OLD.id AND f.deleted_at IS NULL))) THEN
    RAISE EXCEPTION 'an erasure cannot take this step' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER protect BEFORE INSERT OR UPDATE ON erasure_requests FOR EACH ROW EXECUTE FUNCTION protect_erasure_request();
CREATE TRIGGER lifted_is_final BEFORE UPDATE ON customer_holds FOR EACH ROW
  WHEN (OLD.lifted_at IS NOT NULL AND current_user <> 'cf_eraser') EXECUTE FUNCTION reject_append_only();

------------------------------------------------------------------------------------------------
-- An erased customer stays erased: nothing new is written about them, whichever part of the program
-- it comes from. A phone that was offline is refused as well.

CREATE FUNCTION protect_erased_customer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.erased_at IS NOT NULL THEN
    RAISE EXCEPTION 'this customer has been erased' USING ERRCODE = 'CF011';
  END IF;
  IF NEW.erased_at IS NOT NULL THEN
    RAISE EXCEPTION 'only an erasure can mark a customer as erased' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER erased_is_final BEFORE INSERT OR UPDATE ON customers FOR EACH ROW
  WHEN (current_user <> 'cf_eraser') EXECUTE FUNCTION protect_erased_customer();

CREATE FUNCTION refuse_erased_customer() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  written constant jsonb := to_jsonb(NEW);
  customer uuid := (written->>'customer_id')::uuid;
  gone timestamptz;
BEGIN
  IF customer IS NULL AND written ? 'job_id' THEN
    SELECT j.customer_id INTO customer FROM public.jobs j WHERE j.tenant_id = NEW.tenant_id AND j.id = (written->>'job_id')::uuid;
  END IF;
  IF customer IS NULL THEN RETURN NEW; END IF;
  -- Waits for an erasure that is under way, and then sees what it did.
  SELECT c.erased_at INTO gone FROM public.customers c WHERE c.tenant_id = NEW.tenant_id AND c.id = customer FOR KEY SHARE;
  IF gone IS NOT NULL THEN
    RAISE EXCEPTION 'this customer has been erased' USING ERRCODE = 'CF011';
  END IF;
  RETURN NEW;
END $$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['customer_contacts','customer_locations','assets','leads','jobs','job_form_responses','attachments',
      'extra_work','job_readings','job_surveys','job_feedback','sync_reviews','service_tickets','portal_links','contracts','quotations',
      'whatsapp_contacts','customer_holds'] LOOP
    EXECUTE format('CREATE TRIGGER erased_customer BEFORE INSERT OR UPDATE ON %I FOR EACH ROW
      WHEN (current_user <> ''cf_eraser'') EXECUTE FUNCTION refuse_erased_customer()', t);
  END LOOP;
  -- What is on the books can still be corrected, with a credit note for example. It gets no new invoice.
  FOREACH t IN ARRAY ARRAY['invoices','messages'] LOOP
    EXECUTE format('CREATE TRIGGER erased_customer BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION refuse_erased_customer()', t);
  END LOOP;
END $$;

------------------------------------------------------------------------------------------------
-- Several tables refuse every change. They go on doing so for everybody but this one role, and what it
-- may change is in the list of columns further down. Deleting stays impossible for it as well.

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('audit_log','audit_no_update_delete','UPDATE OR DELETE','reject_audit_change'),
    ('lead_activities','append_only','UPDATE OR DELETE','reject_append_only'),
    ('job_events','append_only','UPDATE OR DELETE','reject_append_only'),
    ('job_readings','append_only','UPDATE OR DELETE','reject_append_only'),
    ('job_surveys','append_only','UPDATE OR DELETE','reject_append_only'),
    ('job_feedback','append_only','UPDATE OR DELETE','reject_append_only'),
    ('stock_movements','append_only','UPDATE OR DELETE','reject_append_only'),
    ('payments','append_only','UPDATE OR DELETE','reject_append_only'),
    ('payment_events','append_only','UPDATE OR DELETE','reject_append_only'),
    ('refunds','append_only','UPDATE OR DELETE','reject_append_only'),
    ('credit_notes','append_only','UPDATE OR DELETE','reject_append_only'),
    ('invoice_reminders','append_only','UPDATE OR DELETE','reject_append_only'),
    ('whatsapp_consents','append_only','UPDATE OR DELETE','reject_append_only'),
    ('leads','converted_is_final','UPDATE','reject_converted_lead_change'),
    ('quotation_revisions','protect','UPDATE','protect_quotation_revision'),
    ('quotation_lines','protect','INSERT OR UPDATE OR DELETE','protect_quotation_line'),
    ('invoices','protect','INSERT OR UPDATE','protect_invoice'),
    ('invoice_lines','protect','INSERT OR UPDATE OR DELETE','protect_invoice_line'),
    ('messages','protect','UPDATE','protect_message'),
    ('ai_suggestions','protect','INSERT OR UPDATE','protect_ai_suggestion')
  ) x(tab, trg, events, fn) LOOP
    EXECUTE format('DROP TRIGGER %I ON %I', r.trg, r.tab);
    EXECUTE format('CREATE TRIGGER %I BEFORE %s ON %I FOR EACH ROW WHEN (current_user <> ''cf_eraser'') EXECUTE FUNCTION %I()',
      r.trg, r.events, r.tab, r.fn);
  END LOOP;
END $$;

GRANT SELECT ON tenants, customers, customer_contacts, customer_locations, customer_holds, assets, leads, lead_activities, jobs, workflow_statuses,
  job_events, job_form_responses, attachments, extra_work, job_readings, job_surveys, job_feedback, sync_reviews, sync_review_files,
  service_tickets, portal_links, portal_sessions, contracts, quotations, quotation_revisions, quotation_lines, invoices, invoice_lines, invoice_settlement,
  payments, payment_events, refunds, credit_notes, invoice_reminders, stock_movements, stock_use_holds, whatsapp_contacts, whatsapp_consents,
  messages, webhook_events, bot_sessions, ai_runs, ai_suggestions, export_jobs, idempotency_keys, audit_log, erasure_requests, erasure_files
  TO cf_eraser;

-- The whole list of what it may change. packages/database checks it against the database (checks.ts).
GRANT UPDATE (name, phone, email, address, lat, lng, notes, archived_at, erased_at) ON customers TO cf_eraser;
GRANT UPDATE (name, title, phone, email) ON customer_contacts TO cf_eraser;
GRANT UPDATE (label, address, lat, lng) ON customer_locations TO cf_eraser;
GRANT UPDATE (reason) ON customer_holds TO cf_eraser;
GRANT UPDATE (code, name, attributes) ON assets TO cf_eraser;
GRANT UPDATE (name, phone, email, service, notes, source, conversion_source, lost_reason, status, next_follow_up_at) ON leads TO cf_eraser;
GRANT UPDATE (details) ON lead_activities TO cf_eraser;
GRANT UPDATE (description, exception_reason, cancellation_reason) ON jobs TO cf_eraser;
GRANT UPDATE (data) ON job_events TO cf_eraser;
GRANT UPDATE (answers) ON job_form_responses TO cf_eraser;
GRANT UPDATE (signer_name, signed_scope, superseded_at) ON attachments TO cf_eraser;
GRANT UPDATE (description, decision_note, status, decided_at) ON extra_work TO cf_eraser;
GRANT UPDATE (name, unit) ON job_readings TO cf_eraser;
GRANT UPDATE (comment) ON job_surveys, job_feedback TO cf_eraser;
GRANT UPDATE (operations, resolution_note, outcome) ON sync_reviews TO cf_eraser;
GRANT UPDATE (signer_name, signed_scope) ON sync_review_files TO cf_eraser;
GRANT UPDATE (subject, description, resolution_summary, status, closed_at) ON service_tickets TO cf_eraser;
GRANT UPDATE (name, notes, cancellation_reason) ON contracts TO cf_eraser;
GRANT UPDATE (notes, decision_note) ON quotation_revisions TO cf_eraser;
GRANT UPDATE (description) ON quotation_lines, invoice_lines TO cf_eraser;
GRANT UPDATE (notes, void_reason, snapshot) ON invoices TO cf_eraser;
GRANT UPDATE (payment_reference) ON payments TO cf_eraser;
GRANT UPDATE (detail) ON payment_events TO cf_eraser;
GRANT UPDATE (reference, reason) ON refunds TO cf_eraser;
GRANT UPDATE (reason) ON credit_notes TO cf_eraser;
GRANT UPDATE (sent_to) ON invoice_reminders TO cf_eraser;
GRANT UPDATE (note) ON stock_movements, stock_use_holds TO cf_eraser;
GRANT UPDATE (phone, provider_user_id, profile_name, needs_person_at) ON whatsapp_contacts TO cf_eraser;
GRANT UPDATE (phone, provider_user_id, wording, note) ON whatsapp_consents TO cf_eraser;
GRANT UPDATE (body, parameters, provider_id, error, error_code, status, next_attempt_at, failed_at) ON messages TO cf_eraser;
GRANT UPDATE (instructions) ON ai_runs TO cf_eraser;
GRANT UPDATE (payload, source_refs, review_note, result, status, texts_removed_at) ON ai_suggestions TO cf_eraser;
GRANT UPDATE (status, content) ON export_jobs TO cf_eraser;
GRANT UPDATE (response_body) ON idempotency_keys TO cf_eraser;
GRANT UPDATE (changes, ip_address, user_agent) ON audit_log TO cf_eraser;
GRANT UPDATE (status, erased_at) ON erasure_requests TO cf_eraser;
GRANT DELETE ON portal_links, portal_sessions, bot_sessions, webhook_events TO cf_eraser;
-- The consent of a number that is taken away ends by itself (migration 017).
GRANT INSERT ON whatsapp_consents, erasure_files TO cf_eraser;
GRANT EXECUTE ON FUNCTION normalize_phone(text), whatsapp_consent(uuid,uuid,text) TO cf_eraser;

------------------------------------------------------------------------------------------------
-- The two functions

-- Every text in a record of events goes unless its name says that it is an ID, a time, an amount or a
-- state. A text that somebody adds later under a new name therefore goes as well.
CREATE FUNCTION without_texts(p_value jsonb, p_key text DEFAULT '') RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE kept constant text[] := ARRAY['id','on','at','from','to','key','keys','kind','type','entity','target','status','state','decision','method',
  'purpose','currency','category','exception','language','priority','direction','fields','number','revision','version','total','subtotal','tax',
  'rounding','amount','qty','quantity','rating','model','day','invoiceNumber','delivery'];
BEGIN
  CASE jsonb_typeof(p_value)
    WHEN 'object' THEN
      RETURN (SELECT coalesce(jsonb_object_agg(e.key, public.without_texts(e.value, e.key)), '{}') FROM jsonb_each(p_value) e);
    WHEN 'array' THEN
      RETURN (SELECT coalesce(jsonb_agg(public.without_texts(a.value, p_key) ORDER BY a.n), '[]')
        FROM jsonb_array_elements(p_value) WITH ORDINALITY a(value, n));
    WHEN 'string' THEN
      RETURN CASE WHEN p_key = ANY (kept) OR p_key ~ '(Id|Ids|At|On)$' THEN p_value ELSE to_jsonb('—'::text) END;
    ELSE RETURN p_value;
  END CASE;
END $$;

CREATE FUNCTION ids_in(p_value jsonb) RETURNS uuid[] LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY(SELECT m[1]::uuid FROM regexp_matches(p_value::text,
    '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})', 'g') m)
$$;

/*
 * Carries out one request, once its time has come. All of it or nothing. It answers with what it did:
 * 'erased'; 'open_work' or 'on_hold' if it must not; 'not_due', 'busy' or 'nothing' if there is nothing
 * to do now. Issued invoices and credit notes stay as the customer received them, with the buyer, the
 * texts of the lines, the notes and the reason for the credit, until the period of D5 has passed.
 */
CREATE FUNCTION erase_customer(p_request uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  t constant uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
  gone constant text := '—';
  request record;
  work record;
  c uuid;
  phones text[];
  emails text[];
  jobs_ uuid[];
  leads_ uuid[];
  invoices_ uuid[];
  quotes uuid[];
  reviews uuid[];
  people uuid[];  -- WhatsApp conversations
  said uuid[];    -- messages
  everything uuid[];
BEGIN
  SELECT * INTO request FROM public.erasure_requests WHERE tenant_id = t AND id = p_request FOR UPDATE;
  IF NOT FOUND OR request.status <> 'waiting' THEN RETURN 'nothing'; END IF;
  IF request.erase_after > now() THEN RETURN 'not_due'; END IF;
  c := request.customer_id;
  -- Nothing can be added for this customer until this is done.
  PERFORM 1 FROM public.customers WHERE tenant_id = t AND id = c FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.customer_holds WHERE tenant_id = t AND customer_id = c AND lifted_at IS NULL) THEN RETURN 'on_hold'; END IF;
  SELECT * INTO work FROM public.customer_open_work(t, c);
  IF work.open_jobs + work.unsettled_invoices > 0 THEN RETURN 'open_work'; END IF;

  -- Who they are, in every form in which it is stored.
  SELECT array_agg(DISTINCT x.phone) FILTER (WHERE x.phone <> ''), array_agg(DISTINCT lower(x.email)) FILTER (WHERE x.email <> '') INTO phones, emails FROM (
    SELECT phone_normalized AS phone, email::text AS email FROM public.customers WHERE tenant_id = t AND id = c
    UNION ALL SELECT phone_normalized, email::text FROM public.customer_contacts WHERE tenant_id = t AND customer_id = c
    UNION ALL SELECT phone, NULL FROM public.whatsapp_contacts WHERE tenant_id = t AND customer_id = c) x;
  jobs_ := ARRAY(SELECT id FROM public.jobs WHERE tenant_id = t AND customer_id = c);
  invoices_ := ARRAY(SELECT id FROM public.invoices WHERE tenant_id = t AND customer_id = c);
  quotes := ARRAY(SELECT id FROM public.quotations WHERE tenant_id = t AND customer_id = c);
  reviews := ARRAY(SELECT id FROM public.sync_reviews WHERE tenant_id = t AND job_id = ANY (jobs_));
  -- An enquiry with the same phone or email is the same person, unless it became another customer.
  leads_ := ARRAY(SELECT id FROM public.leads WHERE tenant_id = t AND (customer_id = c
    OR (customer_id IS NULL AND (phone_normalized = ANY (phones) OR lower(email::text) = ANY (emails)))));
  people := ARRAY(SELECT id FROM public.whatsapp_contacts WHERE tenant_id = t AND (customer_id = c OR (customer_id IS NULL AND phone = ANY (phones))));
  -- A number that has changed hands: what was said before stays with the customer who said it.
  said := ARRAY(SELECT id FROM public.messages WHERE tenant_id = t AND (customer_id = c OR (customer_id IS NULL AND contact_id = ANY (people))));
  -- One is on its way to Meta at this moment, and its answer still has to be written down.
  IF EXISTS (SELECT 1 FROM public.messages WHERE tenant_id = t AND id = ANY (said) AND status = 'sending') THEN RETURN 'busy'; END IF;
  -- One of these is written at this moment: waits for it, so that its file goes with the others below.
  PERFORM 1 FROM public.export_jobs WHERE tenant_id = t AND status = 'queued' FOR UPDATE;

  everything := ARRAY[c] || jobs_ || leads_ || invoices_ || quotes || reviews || people || said
    || ARRAY(SELECT id FROM public.customer_contacts WHERE tenant_id = t AND customer_id = c)
    || ARRAY(SELECT id FROM public.customer_locations WHERE tenant_id = t AND customer_id = c)
    || ARRAY(SELECT id FROM public.customer_holds WHERE tenant_id = t AND customer_id = c)
    || ARRAY(SELECT id FROM public.assets WHERE tenant_id = t AND customer_id = c)
    || ARRAY(SELECT id FROM public.contracts WHERE tenant_id = t AND customer_id = c)
    || ARRAY(SELECT id FROM public.service_tickets WHERE tenant_id = t AND customer_id = c)
    || ARRAY(SELECT id FROM public.portal_links WHERE tenant_id = t AND customer_id = c)
    || ARRAY(SELECT id FROM public.extra_work WHERE tenant_id = t AND job_id = ANY (jobs_))
    || ARRAY(SELECT id FROM public.attachments WHERE tenant_id = t AND job_id = ANY (jobs_))
    || ARRAY(SELECT id FROM public.stock_movements WHERE tenant_id = t AND job_id = ANY (jobs_))
    || ARRAY(SELECT id FROM public.stock_use_holds WHERE tenant_id = t AND job_id = ANY (jobs_))
    || ARRAY(SELECT id FROM public.payments WHERE tenant_id = t AND invoice_id = ANY (invoices_))
    || ARRAY(SELECT id FROM public.refunds WHERE tenant_id = t AND invoice_id = ANY (invoices_))
    || ARRAY(SELECT id FROM public.credit_notes WHERE tenant_id = t AND invoice_id = ANY (invoices_));
  everything := everything || ARRAY(SELECT id FROM public.ai_suggestions WHERE tenant_id = t AND target_id = ANY (everything));
  -- The model has their details before it, and its answer would bring them back.
  IF EXISTS (SELECT 1 FROM public.ai_runs WHERE tenant_id = t AND status = 'queued' AND target_id = ANY (everything)) THEN RETURN 'busy'; END IF;

  -- The files first, while the rows still say where they are.
  INSERT INTO public.erasure_files (tenant_id, request_id, storage_key)
    SELECT t, p_request, storage_key FROM public.attachments WHERE tenant_id = t AND job_id = ANY (jobs_)
    UNION SELECT t, p_request, storage_key FROM public.sync_review_files WHERE tenant_id = t AND review_id = ANY (reviews);

  -- The customer
  UPDATE public.customers SET name = gone, phone = NULL, email = NULL, address = NULL, lat = NULL, lng = NULL, notes = NULL,
    archived_at = coalesce(archived_at, now()), erased_at = now() WHERE tenant_id = t AND id = c;
  UPDATE public.customer_contacts SET name = gone, title = NULL, phone = NULL, email = NULL WHERE tenant_id = t AND customer_id = c;
  UPDATE public.customer_locations SET label = gone, address = gone, lat = NULL, lng = NULL WHERE tenant_id = t AND customer_id = c;
  UPDATE public.customer_holds SET reason = gone WHERE tenant_id = t AND customer_id = c;
  UPDATE public.assets SET code = 'erased:' || id, name = gone, attributes = '{}' WHERE tenant_id = t AND customer_id = c;
  UPDATE public.leads SET name = gone, phone = NULL, email = NULL, service = NULL, notes = NULL, source = NULL, conversion_source = NULL,
    next_follow_up_at = NULL, status = CASE status WHEN 'converted' THEN status ELSE 'lost' END,
    lost_reason = CASE status WHEN 'converted' THEN NULL ELSE gone END WHERE tenant_id = t AND id = ANY (leads_);
  UPDATE public.lead_activities SET details = public.without_texts(details) WHERE tenant_id = t AND lead_id = ANY (leads_);

  -- The work
  UPDATE public.jobs SET description = NULL, exception_reason = CASE WHEN exception IS NOT NULL THEN gone END,
    cancellation_reason = CASE WHEN cancelled_at IS NOT NULL THEN gone END WHERE tenant_id = t AND customer_id = c;
  UPDATE public.job_events SET data = public.without_texts(data) WHERE tenant_id = t AND job_id = ANY (jobs_);
  UPDATE public.job_form_responses SET answers = '{}' WHERE tenant_id = t AND job_id = ANY (jobs_);
  UPDATE public.attachments SET signer_name = NULL, signed_scope = NULL,
    superseded_at = CASE upload_state WHEN 'pending' THEN coalesce(superseded_at, now()) ELSE superseded_at END WHERE tenant_id = t AND job_id = ANY (jobs_);
  UPDATE public.extra_work SET description = gone, decision_note = NULL, status = CASE status WHEN 'pending' THEN 'rejected' ELSE status END,
    decided_at = coalesce(decided_at, now()) WHERE tenant_id = t AND job_id = ANY (jobs_);
  UPDATE public.job_readings SET name = gone, unit = NULL WHERE tenant_id = t AND job_id = ANY (jobs_);
  UPDATE public.job_surveys SET comment = NULL WHERE tenant_id = t AND job_id = ANY (jobs_);
  UPDATE public.job_feedback SET comment = NULL WHERE tenant_id = t AND job_id = ANY (jobs_);
  UPDATE public.sync_reviews SET operations = '[]', outcome = NULL, resolution_note = CASE WHEN resolution_note IS NOT NULL THEN gone END
    WHERE tenant_id = t AND id = ANY (reviews);
  UPDATE public.sync_review_files SET signer_name = NULL, signed_scope = NULL WHERE tenant_id = t AND review_id = ANY (reviews);
  UPDATE public.service_tickets SET subject = gone, description = gone, resolution_summary = NULL, status = 'closed', closed_at = coalesce(closed_at, now())
    WHERE tenant_id = t AND customer_id = c;
  UPDATE public.stock_movements SET note = NULL WHERE tenant_id = t AND job_id = ANY (jobs_);
  UPDATE public.stock_use_holds SET note = NULL WHERE tenant_id = t AND job_id = ANY (jobs_);

  -- The commercial papers. What was issued stays as it was issued.
  UPDATE public.contracts SET name = gone, notes = NULL, cancellation_reason = CASE WHEN cancelled_at IS NOT NULL THEN gone END
    WHERE tenant_id = t AND customer_id = c;
  UPDATE public.quotation_revisions SET notes = NULL, decision_note = NULL WHERE tenant_id = t AND quotation_id = ANY (quotes);
  UPDATE public.quotation_lines SET description = gone WHERE tenant_id = t AND quotation_id = ANY (quotes);
  UPDATE public.invoices SET notes = CASE document_status WHEN 'discarded' THEN NULL ELSE notes END,
    void_reason = CASE WHEN voided_at IS NOT NULL THEN gone END WHERE tenant_id = t AND customer_id = c;
  UPDATE public.invoice_lines l SET description = gone FROM public.invoices i
    WHERE i.tenant_id = t AND i.customer_id = c AND i.document_status = 'discarded' AND l.tenant_id = i.tenant_id AND l.invoice_id = i.id;
  UPDATE public.payments SET payment_reference = NULL WHERE tenant_id = t AND invoice_id = ANY (invoices_);
  UPDATE public.payment_events SET detail = NULL WHERE tenant_id = t AND invoice_id = ANY (invoices_);
  UPDATE public.refunds SET reference = NULL, reason = gone WHERE tenant_id = t AND invoice_id = ANY (invoices_);
  UPDATE public.invoice_reminders SET sent_to = gone WHERE tenant_id = t AND invoice_id = ANY (invoices_);

  -- WhatsApp. Meta's message IDs contain the phone number, so they go as well.
  DELETE FROM public.webhook_events w WHERE w.tenant_id = t AND (
    ltrim(w.payload->>'phone', '+') = ANY (phones)
    OR w.payload->>'ours' IN (SELECT unnest(said)::text)
    OR w.payload->>'id' IN (SELECT m.provider_id FROM public.messages m WHERE m.tenant_id = t AND m.id = ANY (said))
    OR w.payload->>'userId' IN (SELECT p.provider_user_id FROM public.whatsapp_contacts p WHERE p.tenant_id = t AND p.id = ANY (people)));
  DELETE FROM public.bot_sessions WHERE tenant_id = t AND contact_id = ANY (people);
  UPDATE public.whatsapp_contacts SET phone = NULL, provider_user_id = 'erased:' || id, profile_name = NULL, needs_person_at = NULL
    WHERE tenant_id = t AND id = ANY (people);
  UPDATE public.whatsapp_consents SET phone = NULL, provider_user_id = 'erased:' || contact_id, note = NULL,
    wording = CASE WHEN wording IS NOT NULL THEN gone END
    WHERE tenant_id = t AND (customer_id = c OR (customer_id IS NULL AND contact_id = ANY (people)));
  UPDATE public.messages SET body = NULL, parameters = '[]', provider_id = 'erased:' || id, error = NULL,
    error_code = CASE status WHEN 'queued' THEN 'CUSTOMER_ERASED' ELSE error_code END,
    failed_at = CASE status WHEN 'queued' THEN now() ELSE failed_at END, next_attempt_at = NULL,
    status = CASE status WHEN 'queued' THEN 'failed' ELSE status END WHERE tenant_id = t AND id = ANY (said);

  -- The portal, and what was kept about all of this elsewhere
  DELETE FROM public.portal_sessions WHERE tenant_id = t AND customer_id = c;
  DELETE FROM public.portal_links WHERE tenant_id = t AND customer_id = c;
  UPDATE public.ai_runs SET instructions = NULL WHERE tenant_id = t AND target_id = ANY (everything);
  UPDATE public.ai_suggestions SET payload = public.without_texts(payload), source_refs = public.without_texts(source_refs), review_note = NULL,
    result = public.without_texts(result), status = CASE status WHEN 'proposed' THEN 'stale' ELSE status END, texts_removed_at = coalesce(texts_removed_at, now())
    WHERE tenant_id = t AND target_id = ANY (everything);
  -- Files with lists of customers can be asked for again.
  UPDATE public.export_jobs SET status = 'expired', content = NULL WHERE tenant_id = t AND status = 'completed';
  UPDATE public.idempotency_keys SET response_body = '{}'
    WHERE tenant_id = t AND response_body IS NOT NULL AND (principal_id = c OR public.ids_in(response_body) && everything);
  UPDATE public.audit_log SET changes = public.without_texts(changes),
    ip_address = CASE WHEN customer_id = c THEN NULL ELSE ip_address END, user_agent = CASE WHEN customer_id = c THEN NULL ELSE user_agent END
    WHERE tenant_id = t AND (customer_id = c OR entity_id = ANY (everything) OR public.ids_in(changes) && everything);

  UPDATE public.erasure_requests SET status = 'erasing', erased_at = now() WHERE tenant_id = t AND id = p_request;
  RETURN 'erased';
END $$;

/*
 * Removes what has reached the age that this company has set: texts of messages and of AI requests (D6).
 * And, once the product owner has set the years, the rest of the invoices of erased customers (D5).
 * Customers on hold are left alone. A second run finds nothing to do.
 */
CREATE FUNCTION expire_texts(OUT message_texts int, OUT ai_requests int, OUT invoice_buyers int)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  t constant uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
  gone constant text := '—';
  settings record;
  held uuid[];
  oldest timestamptz;
  papers uuid[];
  n int;
BEGIN
  SELECT message_retention_months AS months, invoice_buyer_years AS years INTO settings FROM public.tenants WHERE id = t;
  held := ARRAY(SELECT customer_id FROM public.customer_holds WHERE tenant_id = t AND lifted_at IS NULL);
  oldest := now() - make_interval(months => settings.months);

  UPDATE public.messages m SET body = NULL, parameters = '[]', error = NULL
    WHERE m.tenant_id = t AND m.at < oldest AND (m.body IS NOT NULL OR m.parameters <> '[]' OR m.error IS NOT NULL)
      AND (m.status IS NULL OR m.status NOT IN ('queued','sending'))
      AND (m.customer_id IS NULL OR m.customer_id <> ALL (held))
      AND NOT EXISTS (SELECT 1 FROM public.whatsapp_contacts w WHERE w.tenant_id = t AND w.id = m.contact_id AND w.customer_id = ANY (held));
  GET DIAGNOSTICS message_texts = ROW_COUNT;
  -- Events that were never handled hold the same texts.
  DELETE FROM public.webhook_events e WHERE e.tenant_id = t AND e.received_at < oldest
    AND NOT EXISTS (SELECT 1 FROM public.whatsapp_contacts w WHERE w.tenant_id = t AND w.customer_id = ANY (held)
      AND (w.phone = ltrim(e.payload->>'phone', '+') OR w.provider_user_id = e.payload->>'userId'));

  UPDATE public.ai_runs r SET instructions = NULL WHERE r.tenant_id = t AND r.created_at < oldest AND r.instructions IS NOT NULL AND r.status <> 'queued'
    AND NOT (r.target_id = ANY (held)
      OR EXISTS (SELECT 1 FROM public.jobs j WHERE j.tenant_id = t AND j.id = r.target_id AND j.customer_id = ANY (held))
      OR EXISTS (SELECT 1 FROM public.leads l WHERE l.tenant_id = t AND l.id = r.target_id AND l.customer_id = ANY (held)));
  GET DIAGNOSTICS n = ROW_COUNT;
  UPDATE public.ai_suggestions s SET payload = public.without_texts(s.payload), source_refs = public.without_texts(s.source_refs), review_note = NULL,
      result = public.without_texts(s.result), status = CASE s.status WHEN 'proposed' THEN 'expired' ELSE s.status END, texts_removed_at = now()
    WHERE s.tenant_id = t AND s.created_at < oldest AND s.texts_removed_at IS NULL AND s.expires_at < now()
      AND NOT (s.target_id = ANY (held)
        OR EXISTS (SELECT 1 FROM public.jobs j WHERE j.tenant_id = t AND j.id = s.target_id AND j.customer_id = ANY (held))
        OR EXISTS (SELECT 1 FROM public.leads l WHERE l.tenant_id = t AND l.id = s.target_id AND l.customer_id = ANY (held)));
  GET DIAGNOSTICS ai_requests = ROW_COUNT;
  ai_requests := ai_requests + n;

  invoice_buyers := 0;
  IF settings.years IS NOT NULL THEN
    papers := ARRAY(SELECT i.id FROM public.invoices i JOIN public.customers k ON k.tenant_id = i.tenant_id AND k.id = i.customer_id
      WHERE i.tenant_id = t AND k.erased_at IS NOT NULL AND i.issued_at < now() - make_interval(years => settings.years)
        AND i.snapshot->'buyer' IS DISTINCT FROM public.without_texts(i.snapshot->'buyer'));
    UPDATE public.invoices SET notes = NULL, snapshot = jsonb_set(snapshot, '{buyer}', public.without_texts(snapshot->'buyer'))
      WHERE tenant_id = t AND id = ANY (papers);
    UPDATE public.invoice_lines SET description = gone WHERE tenant_id = t AND invoice_id = ANY (papers);
    UPDATE public.credit_notes SET reason = gone WHERE tenant_id = t AND invoice_id = ANY (papers);
    invoice_buyers := cardinality(papers);
  END IF;
END $$;
CREATE INDEX messages_with_text_idx ON messages (tenant_id, at) WHERE body IS NOT NULL;
CREATE INDEX ai_suggestions_with_text_idx ON ai_suggestions (tenant_id, created_at) WHERE texts_removed_at IS NULL;

REVOKE ALL ON FUNCTION without_texts(jsonb,text), ids_in(jsonb), erase_customer(uuid), expire_texts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION without_texts(jsonb,text), ids_in(jsonb) TO cf_eraser;
-- Only the worker, and not the part of the program that answers requests from outside.
GRANT EXECUTE ON FUNCTION erase_customer(uuid), expire_texts() TO cf_worker;
GRANT CREATE ON SCHEMA public TO cf_eraser;
ALTER FUNCTION erase_customer(uuid) OWNER TO cf_eraser;
ALTER FUNCTION expire_texts() OWNER TO cf_eraser;
REVOKE CREATE ON SCHEMA public FROM cf_eraser;
