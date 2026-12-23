-- Up Migration
-- Architecture groups 008, 015 and 016: transition policy, jobs, assignments, events, form
-- responses, attachments, extra work and version triggers, with the section 2.1, 2.2 and 2.4
-- constraints in the CREATE statements.
-- jobs.contract_id stays a plain column until the contracts migration.
-- Rollback: not supported. Recover by restoring a backup.

ALTER TABLE workflows ADD COLUMN version int NOT NULL DEFAULT 1;
ALTER TABLE job_types
  ADD COLUMN version int NOT NULL DEFAULT 1,
  ADD COLUMN active boolean NOT NULL DEFAULT true;
ALTER TABLE workflow_statuses ADD COLUMN active boolean NOT NULL DEFAULT true;

-- Deferred so statuses can be reordered within one transaction.
ALTER TABLE workflow_statuses
  DROP CONSTRAINT workflow_statuses_tenant_id_workflow_id_position_key;
ALTER TABLE workflow_statuses
  ADD CONSTRAINT workflow_statuses_tenant_id_workflow_id_position_key
  UNIQUE (tenant_id,workflow_id,position) DEFERRABLE INITIALLY DEFERRED;

CREATE TRIGGER version BEFORE UPDATE ON workflows
  FOR EACH ROW EXECUTE FUNCTION bump_version();
CREATE TRIGGER version BEFORE UPDATE ON job_types
  FOR EACH ROW EXECUTE FUNCTION bump_version();

-- Reports and billing read the category, so history must not be re-labelled underneath them.
CREATE FUNCTION reject_category_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.category <> OLD.category THEN
    RAISE EXCEPTION 'a status category cannot change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER category_is_fixed BEFORE UPDATE ON workflow_statuses
  FOR EACH ROW EXECUTE FUNCTION reject_category_change();

CREATE TABLE workflow_transitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  workflow_id uuid NOT NULL,
  from_status_id uuid NOT NULL,
  to_status_id uuid NOT NULL,
  permission text NOT NULL CHECK (permission IN ('job.transition','job.edit','job.assign','job.reopen')),
  requires_reason boolean NOT NULL DEFAULT false,
  required_fields text[] NOT NULL DEFAULT '{}'
    CHECK (required_fields <@ ARRAY['form_complete','assignment','schedule','signature','description']),
  active boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,workflow_id,from_status_id,to_status_id),
  FOREIGN KEY (tenant_id,workflow_id) REFERENCES workflows(tenant_id,id),
  FOREIGN KEY (tenant_id,workflow_id,from_status_id)
    REFERENCES workflow_statuses(tenant_id,workflow_id,id),
  FOREIGN KEY (tenant_id,workflow_id,to_status_id)
    REFERENCES workflow_statuses(tenant_id,workflow_id,id),
  CHECK (from_status_id <> to_status_id));

CREATE TABLE jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  number bigint NOT NULL,
  customer_id uuid NOT NULL,
  location_id uuid,
  asset_id uuid,
  contract_id uuid,
  job_type_id uuid NOT NULL,
  workflow_id uuid NOT NULL,
  status_id uuid NOT NULL,
  form_template_id uuid,
  description text,
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  starts_at timestamptz,
  ends_at timestamptz,
  exception text CHECK (exception IN ('no_show','on_hold','revisit')),
  exception_reason text,
  parent_job_id uuid,
  actual_started_at timestamptz,
  actual_completed_at timestamptz,
  cancelled_at timestamptz,
  cancellation_reason text,
  created_by uuid,
  updated_by uuid,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,number),
  UNIQUE (tenant_id,customer_id,id),
  CHECK ((starts_at IS NULL AND ends_at IS NULL) OR
         (starts_at IS NOT NULL AND ends_at IS NOT NULL AND ends_at > starts_at)),
  CHECK ((exception IS NULL) = (exception_reason IS NULL)),
  CONSTRAINT jobs_actual_time_order_check CHECK (
    actual_started_at IS NULL OR actual_completed_at IS NULL
    OR actual_completed_at >= actual_started_at),
  CONSTRAINT jobs_cancel_reason_check CHECK (
    (cancelled_at IS NULL AND cancellation_reason IS NULL)
    OR (cancelled_at IS NOT NULL AND nullif(btrim(cancellation_reason), '') IS NOT NULL)),
  FOREIGN KEY (tenant_id,customer_id) REFERENCES customers(tenant_id,id),
  FOREIGN KEY (tenant_id,customer_id,location_id)
    REFERENCES customer_locations(tenant_id,customer_id,id),
  CONSTRAINT jobs_customer_asset_fk FOREIGN KEY (tenant_id,customer_id,asset_id)
    REFERENCES assets(tenant_id,customer_id,id),
  CONSTRAINT jobs_type_workflow_fk FOREIGN KEY (tenant_id,job_type_id,workflow_id)
    REFERENCES job_types(tenant_id,id,workflow_id),
  CONSTRAINT jobs_status_workflow_fk FOREIGN KEY (tenant_id,workflow_id,status_id)
    REFERENCES workflow_statuses(tenant_id,workflow_id,id),
  FOREIGN KEY (tenant_id,form_template_id) REFERENCES form_templates(tenant_id,id),
  FOREIGN KEY (tenant_id,customer_id,parent_job_id) REFERENCES jobs(tenant_id,customer_id,id),
  FOREIGN KEY (tenant_id,created_by) REFERENCES users(tenant_id,id),
  FOREIGN KEY (tenant_id,updated_by) REFERENCES users(tenant_id,id));
CREATE INDEX jobs_dispatch_schedule_idx ON jobs (tenant_id, starts_at, status_id);
CREATE INDEX jobs_customer_history_idx ON jobs (tenant_id, customer_id, created_at DESC);
CREATE INDEX jobs_list_idx ON jobs (tenant_id, created_at DESC, id);

-- The timestamps must agree with the status category, and a finished job keeps its form.
CREATE FUNCTION check_job_consistency() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE new_category text; old_category text;
BEGIN
  SELECT category INTO new_category FROM public.workflow_statuses
    WHERE tenant_id = NEW.tenant_id AND id = NEW.status_id;
  -- Invisible or missing: row-level security and the foreign keys refuse the row.
  IF new_category IS NULL THEN RETURN NEW; END IF;
  IF (new_category = 'cancelled') <> (NEW.cancelled_at IS NOT NULL) THEN
    RAISE EXCEPTION 'cancelled_at must match the status category' USING ERRCODE = 'check_violation';
  END IF;
  IF (new_category = 'done') <> (NEW.actual_completed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'actual_completed_at must match the status category'
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.form_template_id IS DISTINCT FROM OLD.form_template_id THEN
    SELECT category INTO old_category FROM public.workflow_statuses
      WHERE tenant_id = OLD.tenant_id AND id = OLD.status_id;
    IF old_category IN ('done','cancelled') THEN
      RAISE EXCEPTION 'a finished job keeps its form version' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER consistency BEFORE INSERT OR UPDATE ON jobs
  FOR EACH ROW EXECUTE FUNCTION check_job_consistency();

CREATE TABLE job_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  job_id uuid NOT NULL,
  user_id uuid NOT NULL,
  during tstzrange NOT NULL,
  active boolean NOT NULL DEFAULT true,
  assigned_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  CHECK (NOT isempty(during) AND NOT lower_inf(during) AND NOT upper_inf(during)),
  FOREIGN KEY (tenant_id,job_id) REFERENCES jobs(tenant_id,id),
  FOREIGN KEY (tenant_id,user_id) REFERENCES users(tenant_id,id),
  FOREIGN KEY (tenant_id,assigned_by) REFERENCES users(tenant_id,id),
  CONSTRAINT job_assignments_no_overlap
    EXCLUDE USING gist (tenant_id WITH =, user_id WITH =, during WITH &&) WHERE (active));
CREATE UNIQUE INDEX one_active_assignment ON job_assignments (tenant_id, job_id, user_id)
  WHERE active;
CREATE INDEX job_assignments_user_idx ON job_assignments (tenant_id, user_id) WHERE active;

CREATE TABLE job_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  job_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind ~ '^[a-z_]{1,40}$'),
  data jsonb NOT NULL DEFAULT '{}',
  actor_id uuid,
  occurred_at timestamptz NOT NULL DEFAULT now(),  -- when it happened, by the device's clock
  at timestamptz NOT NULL DEFAULT now(),           -- when the server accepted it
  UNIQUE (tenant_id,id),
  FOREIGN KEY (tenant_id,job_id) REFERENCES jobs(tenant_id,id),
  FOREIGN KEY (tenant_id,actor_id) REFERENCES users(tenant_id,id));
CREATE INDEX job_events_job_timeline_idx ON job_events (tenant_id, job_id, at DESC);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON job_events
  FOR EACH ROW EXECUTE FUNCTION reject_append_only();

CREATE TABLE job_form_responses (
  tenant_id uuid NOT NULL REFERENCES tenants,
  job_id uuid NOT NULL,
  answers jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(answers) = 'object'),
  version int NOT NULL DEFAULT 1,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,job_id),
  FOREIGN KEY (tenant_id,job_id) REFERENCES jobs(tenant_id,id),
  FOREIGN KEY (tenant_id,updated_by) REFERENCES users(tenant_id,id));

CREATE TABLE attachments (
  id uuid NOT NULL,  -- generated on the device
  tenant_id uuid NOT NULL REFERENCES tenants,
  job_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('before','after','form','signature')),
  field_key text,
  mime_type text NOT NULL
    CHECK (mime_type IN ('image/jpeg','image/png','image/webp','application/pdf')),
  size_bytes int NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
  storage_key text NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  upload_state text NOT NULL DEFAULT 'pending' CHECK (upload_state IN ('pending','stored')),
  signed_job_version int,
  superseded_at timestamptz,
  uploaded_by uuid,
  captured_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  stored_at timestamptz,
  -- Per tenant, so one tenant cannot learn another's IDs from a collision.
  PRIMARY KEY (tenant_id,id),
  CHECK (kind <> 'signature' OR signed_job_version IS NOT NULL),
  FOREIGN KEY (tenant_id,job_id) REFERENCES jobs(tenant_id,id),
  FOREIGN KEY (tenant_id,uploaded_by) REFERENCES users(tenant_id,id));
CREATE UNIQUE INDEX one_signature ON attachments (tenant_id, job_id)
  WHERE kind = 'signature' AND superseded_at IS NULL;
CREATE INDEX attachments_job_idx ON attachments (tenant_id, job_id);

CREATE TABLE extra_work (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  job_id uuid NOT NULL,
  description text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 2000),
  amount numeric(14,3) NOT NULL CHECK (amount >= 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  requested_by uuid NOT NULL,
  decided_by uuid,
  decided_at timestamptz,
  decided_via text,
  decision_note text,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  CHECK ((status = 'pending') = (decided_at IS NULL)),
  FOREIGN KEY (tenant_id,job_id) REFERENCES jobs(tenant_id,id),
  FOREIGN KEY (tenant_id,requested_by) REFERENCES users(tenant_id,id),
  FOREIGN KEY (tenant_id,decided_by) REFERENCES users(tenant_id,id));
CREATE INDEX extra_work_job_idx ON extra_work (tenant_id, job_id);

-- The job created while converting a lead must belong to the converted customer.
ALTER TABLE leads ADD COLUMN converted_job_id uuid;
ALTER TABLE leads ADD CONSTRAINT leads_converted_job_fk
  FOREIGN KEY (tenant_id,customer_id,converted_job_id) REFERENCES jobs(tenant_id,customer_id,id);

CREATE TRIGGER set_updated_at BEFORE UPDATE ON jobs
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER set_updated_at BEFORE UPDATE ON job_assignments
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER set_updated_at BEFORE UPDATE ON job_form_responses
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER set_updated_at BEFORE UPDATE ON extra_work
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER version BEFORE UPDATE ON jobs
  FOR EACH ROW EXECUTE FUNCTION bump_version();
CREATE TRIGGER version BEFORE UPDATE ON job_form_responses
  FOR EACH ROW EXECUTE FUNCTION bump_version();
CREATE TRIGGER version BEFORE UPDATE ON extra_work
  FOR EACH ROW EXECUTE FUNCTION bump_version();

GRANT SELECT, INSERT, UPDATE ON workflow_transitions, jobs, job_assignments, job_form_responses,
  attachments, extra_work TO cf_api;
GRANT SELECT, INSERT ON job_events TO cf_api;

SELECT apply_tenant_rls();

-- A forward path through the statuses in order, plus cancelling from any unfinished status.
CREATE FUNCTION seed_default_transitions(p_workflow uuid) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE t uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
BEGIN
  IF t IS NULL THEN
    RAISE EXCEPTION 'tenant context is required';
  END IF;

  INSERT INTO public.workflow_transitions
    (tenant_id, workflow_id, from_status_id, to_status_id, permission, required_fields)
  SELECT t, p_workflow, s.id, s.next_id, 'job.transition',
         CASE WHEN n.category = 'done' THEN ARRAY['form_complete'] ELSE '{}'::text[] END
  FROM (SELECT id, category, lead(id) OVER (ORDER BY position) AS next_id
        FROM public.workflow_statuses
        WHERE tenant_id = t AND workflow_id = p_workflow AND category <> 'cancelled') s
  JOIN public.workflow_statuses n ON n.tenant_id = t AND n.id = s.next_id
  WHERE s.category <> 'done'
  ON CONFLICT DO NOTHING;

  INSERT INTO public.workflow_transitions
    (tenant_id, workflow_id, from_status_id, to_status_id, permission, requires_reason)
  SELECT t, p_workflow, f.id, c.id, 'job.edit', true
  FROM public.workflow_statuses f
  CROSS JOIN (SELECT id FROM public.workflow_statuses
              WHERE tenant_id = t AND workflow_id = p_workflow AND category = 'cancelled'
              ORDER BY position LIMIT 1) c
  WHERE f.tenant_id = t AND f.workflow_id = p_workflow
    AND f.category NOT IN ('done','cancelled')
  ON CONFLICT DO NOTHING;
END $$;
REVOKE ALL ON FUNCTION seed_default_transitions(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION seed_default_transitions(uuid) TO cf_api;

CREATE OR REPLACE FUNCTION seed_industry_template(p_template text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  t uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
  wf uuid;
  ft uuid;
BEGIN
  IF t IS NULL THEN
    RAISE EXCEPTION 'tenant context is required';
  END IF;
  IF p_template <> 'ac_hvac' THEN
    RAISE EXCEPTION 'unknown industry template %', p_template;
  END IF;

  INSERT INTO public.workflows (tenant_id, name) VALUES (t, 'AC/HVAC service') RETURNING id INTO wf;

  INSERT INTO public.workflow_statuses (tenant_id, workflow_id, position, label, category)
  VALUES (t, wf, 1, 'Scheduled', 'pending'),
         (t, wf, 2, 'Accepted', 'accepted'),
         (t, wf, 3, 'On the Way', 'en_route'),
         (t, wf, 4, 'On Site', 'on_site'),
         (t, wf, 5, 'Working', 'in_progress'),
         (t, wf, 6, 'Completed', 'done'),
         (t, wf, 7, 'Cancelled', 'cancelled');
  PERFORM public.seed_default_transitions(wf);

  INSERT INTO public.form_templates (tenant_id, name, fields)
  VALUES (t, 'AC service checklist', '[
    {"key":"before_photo","type":"photo","label":"Before photo","required":true},
    {"key":"filter_cleaned","type":"checkbox","label":"Filter cleaned","required":false},
    {"key":"gas_pressure_psi","type":"number","label":"Gas pressure (PSI)","required":false},
    {"key":"supply_air_temp_c","type":"number","label":"Supply air temperature (C)","required":false},
    {"key":"work_done","type":"text","label":"Work done","required":true},
    {"key":"after_photo","type":"photo","label":"After photo","required":true},
    {"key":"customer_signature","type":"signature","label":"Customer signature","required":true}
  ]'::jsonb) RETURNING id INTO ft;

  INSERT INTO public.job_types (tenant_id, name, workflow_id, form_template_id, default_minutes)
  VALUES (t, 'AC service', wf, ft, 60),
         (t, 'AC repair', wf, ft, 90),
         (t, 'AC installation', wf, ft, 240);

  INSERT INTO public.tenant_role_labels (tenant_id, role, label)
  VALUES (t, 'field_worker', 'Technician')
  ON CONFLICT DO NOTHING;
END $$;

-- Tenants that signed up before this migration get the default policy. The migration identity
-- is subject to RLS, so each tenant is visited with its context set (C-06).
DO $$
DECLARE
  tenant_ids uuid[];
  t uuid;
  w uuid;
BEGIN
  SET LOCAL ROLE cf_provisioner;
  SELECT coalesce(array_agg(x), '{}') INTO tenant_ids FROM public.list_tenant_ids() x;
  RESET ROLE;

  FOREACH t IN ARRAY tenant_ids LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    FOR w IN SELECT id FROM public.workflows LOOP
      IF NOT EXISTS (SELECT 1 FROM public.workflow_transitions WHERE workflow_id = w) THEN
        PERFORM public.seed_default_transitions(w);
      END IF;
    END LOOP;
    IF EXISTS (
      SELECT 1 FROM public.workflows x
      WHERE (SELECT count(*) FROM public.workflow_statuses s WHERE s.workflow_id = x.id) > 1
        AND NOT EXISTS (SELECT 1 FROM public.workflow_transitions r WHERE r.workflow_id = x.id)
    ) THEN
      RAISE EXCEPTION 'transition backfill missed a workflow of tenant %', t;
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
