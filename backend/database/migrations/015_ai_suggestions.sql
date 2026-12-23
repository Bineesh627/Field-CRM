-- Up Migration
-- Phase 7, architecture group 013 (ai_suggestions and the cf_ai grants). The request calls it 013;
-- that number was already used, so it is 015 (section 9.1).
-- Decided 2026-12-22 (PO-30): Claude plus fixed rules, off until a company's administrator turns it
-- on, with names and contact details left out.
-- Rollback: not supported. Recover by restoring a backup.

-- Set only by accepting a suggestion.
ALTER TABLE leads
  ADD COLUMN score smallint CHECK (score BETWEEN 0 AND 100),
  ADD COLUMN scored_at timestamptz,
  ADD CONSTRAINT leads_scored_at_check CHECK ((score IS NULL) = (scored_at IS NULL));

-- A company without a row has not agreed to send anything to a model.
CREATE TABLE ai_settings (
  tenant_id uuid PRIMARY KEY REFERENCES tenants,
  enabled boolean NOT NULL DEFAULT false,
  daily_limit int NOT NULL DEFAULT 100 CHECK (daily_limit BETWEEN 1 AND 5000),
  changed_by uuid NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id,changed_by) REFERENCES users(tenant_id,id));

-- Each time somebody asked the model for something, whatever came of it.
CREATE TABLE ai_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  kind text NOT NULL CHECK (kind IN ('lead_score','lead_summary','message_draft','job_summary',
    'service_recommendation','follow_up','operational_insight')),
  target_entity text NOT NULL CHECK (target_entity IN ('lead','job','customer','tenant')),
  target_id uuid NOT NULL,
  instructions text CHECK (length(instructions) <= 500),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','completed','failed')),
  error_code text,
  model text,
  input_tokens int,
  output_tokens int,
  requested_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  UNIQUE (tenant_id,id),
  CHECK ((status = 'queued') = (finished_at IS NULL)),
  CHECK ((status = 'failed') = (error_code IS NOT NULL)),
  FOREIGN KEY (tenant_id,requested_by) REFERENCES users(tenant_id,id));
CREATE INDEX ai_runs_recent_idx ON ai_runs (tenant_id, created_at DESC);
CREATE UNIQUE INDEX one_waiting_run ON ai_runs (tenant_id, kind, target_id) WHERE status = 'queued';

-- A proposal and what became of it. It changes nothing by itself.
CREATE TABLE ai_suggestions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  run_id uuid,
  kind text NOT NULL CHECK (kind IN ('lead_score','lead_summary','message_draft','job_summary',
    'service_recommendation','follow_up','operational_insight','sla_risk')),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  confidence numeric(4,3) NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  source_type text NOT NULL CHECK (source_type IN ('model','rules')),
  model text,
  prompt_version text NOT NULL,  -- of the prompt, or of the rule
  source_refs jsonb NOT NULL CHECK (jsonb_typeof(source_refs) = 'array' AND jsonb_array_length(source_refs) > 0),
  target_entity text NOT NULL CHECK (target_entity IN ('lead','job','customer','tenant')),
  target_id uuid NOT NULL,
  target_version int,
  status text NOT NULL DEFAULT 'proposed'
    CHECK (status IN ('proposed','accepted','rejected','expired','stale')),
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_note text CHECK (length(review_note) <= 1000),
  applied_at timestamptz,
  result jsonb,  -- what accepting it did
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,run_id),
  CHECK ((source_type = 'model') = (model IS NOT NULL AND run_id IS NOT NULL)),
  CHECK (status NOT IN ('accepted','rejected') OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)),
  CHECK ((status = 'accepted') = (applied_at IS NOT NULL)),
  FOREIGN KEY (tenant_id,run_id) REFERENCES ai_runs(tenant_id,id),
  FOREIGN KEY (tenant_id,reviewed_by) REFERENCES users(tenant_id,id));
CREATE INDEX ai_suggestions_open_idx ON ai_suggestions (tenant_id, confidence DESC, id) WHERE status = 'proposed';
CREATE INDEX ai_suggestions_target_idx ON ai_suggestions (tenant_id, target_entity, target_id, created_at DESC);
-- A rule does not repeat itself while its last word is still waiting.
CREATE UNIQUE INDEX one_open_rule ON ai_suggestions (tenant_id, kind, target_id)
  WHERE status = 'proposed' AND source_type = 'rules';

-- Whoever writes it, a suggestion starts as a proposal, is never reworded, is decided once and
-- cannot be accepted after its time.
CREATE FUNCTION protect_ai_suggestion() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE decision constant text[] := ARRAY['status','reviewed_by','reviewed_at','review_note','applied_at','result'];
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'proposed' OR num_nonnulls(NEW.reviewed_by, NEW.reviewed_at, NEW.review_note, NEW.applied_at, NEW.result) > 0
       OR NEW.expires_at <= now() OR NEW.expires_at > now() + interval '31 days' THEN
      RAISE EXCEPTION 'a suggestion starts as a proposal with an end' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'proposed' OR NEW.status = 'proposed'
     OR to_jsonb(NEW) - decision IS DISTINCT FROM to_jsonb(OLD) - decision
     OR (NEW.status = 'accepted' AND OLD.expires_at <= now()) THEN
    RAISE EXCEPTION 'a suggestion is decided once and never reworded' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER protect BEFORE INSERT OR UPDATE ON ai_suggestions FOR EACH ROW EXECUTE FUNCTION protect_ai_suggestion();
CREATE TRIGGER no_delete BEFORE DELETE ON ai_suggestions FOR EACH ROW EXECUTE FUNCTION reject_append_only();

-- The AI login cannot write the audit log, and must not be able to propose without a trace.
CREATE FUNCTION audit_ai_suggestion() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  INSERT INTO public.audit_log (tenant_id,actor_type,action,entity,entity_id,changes,source)
    VALUES (NEW.tenant_id,'system','ai_suggestion.created','ai_suggestion',NEW.id,
      jsonb_build_object('kind',NEW.kind,'source',NEW.source_type,'model',NEW.model,'version',NEW.prompt_version,
        'confidence',NEW.confidence,'target',NEW.target_entity,'targetId',NEW.target_id,'expiresAt',NEW.expires_at), 'ai');
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION audit_ai_suggestion() FROM PUBLIC;
CREATE TRIGGER audited AFTER INSERT ON ai_suggestions FOR EACH ROW EXECUTE FUNCTION audit_ai_suggestion();

-- The message a person sent by accepting a draft.
ALTER TABLE messages ADD COLUMN suggestion_id uuid,
  ADD CONSTRAINT messages_suggestion_fk FOREIGN KEY (tenant_id,suggestion_id) REFERENCES ai_suggestions(tenant_id,id),
  ADD CONSTRAINT messages_ai_check CHECK ((origin = 'ai') = (suggestion_id IS NOT NULL)),
  ADD CONSTRAINT messages_suggestion_uq UNIQUE (tenant_id,suggestion_id);

GRANT SELECT, INSERT, UPDATE ON ai_settings, ai_runs, ai_suggestions TO cf_api;

-- What the AI login may read, column by column. Names, phone numbers, emails, addresses and
-- internal customer notes are not on the list, so no mistake in the code can send them.
GRANT SELECT (id, timezone, locale) ON tenants TO cf_ai;
GRANT SELECT (tenant_id, enabled) ON ai_settings TO cf_ai;
GRANT SELECT (tenant_id, id, service, notes, source, status, next_follow_up_at, version, created_at) ON leads TO cf_ai;
GRANT SELECT (tenant_id, id, lead_id, activity_type, details, occurred_at) ON lead_activities TO cf_ai;
GRANT SELECT (tenant_id, id, version, created_at, archived_at) ON customers TO cf_ai;
GRANT SELECT (tenant_id, id, number, customer_id, asset_id, job_type_id, status_id, description, priority, starts_at, ends_at,
  exception, exception_reason, actual_started_at, actual_completed_at, cancelled_at, version, created_at) ON jobs TO cf_ai;
GRANT SELECT (tenant_id, id, job_id, kind, data, occurred_at) ON job_events TO cf_ai;
GRANT SELECT (tenant_id, id, name) ON job_types TO cf_ai;
GRANT SELECT (tenant_id, id, label, category) ON workflow_statuses TO cf_ai;
GRANT SELECT (tenant_id, id, customer_id, name, installed_on, archived_at) ON assets TO cf_ai;
GRANT SELECT (tenant_id, id, customer_id, starts_on, ends_on, visits_total) ON contracts TO cf_ai;
GRANT SELECT (tenant_id, id, customer_id, direction, kind, body, throttled, at) ON messages TO cf_ai;
GRANT SELECT (tenant_id, job_id, status, response_breached_at, resolution_breached_at) ON job_sla_instances TO cf_ai;
GRANT SELECT, INSERT ON ai_suggestions TO cf_ai;

SELECT apply_tenant_rls();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ai_settings','ai_runs','ai_suggestions'] LOOP
    EXECUTE format($p$CREATE POLICY portal_customer ON %I AS RESTRICTIVE
      USING (nullif(current_setting('app.customer_id', true), '') IS NULL)$p$, t);
  END LOOP;
END $$;
