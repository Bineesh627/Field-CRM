-- Up Migration
-- Phase 6, architecture groups 019 (SLA policies, calendars, clocks and escalation), 011
-- (reminders) and 024 (exports). Each company sets its own times, hours and rules; nothing is
-- active until it does.
-- Rollback: not supported. Recover by restoring a backup.

CREATE TABLE sla_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  priority text NOT NULL CHECK (priority IN ('low','normal','high','urgent')),
  response_minutes int NOT NULL CHECK (response_minutes BETWEEN 1 AND 525600),
  resolution_minutes int NOT NULL CHECK (resolution_minutes BETWEEN 1 AND 525600),
  business_hours_only boolean NOT NULL DEFAULT true,
  active boolean NOT NULL DEFAULT true,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  CHECK (resolution_minutes >= response_minutes));
CREATE UNIQUE INDEX one_active_policy_per_priority ON sla_policies (tenant_id, priority) WHERE active;

-- Working hours by day of the week (0 is Sunday), in the company's time zone.
CREATE TABLE business_hours (
  tenant_id uuid NOT NULL REFERENCES tenants,
  weekday int NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  opens_minute int NOT NULL CHECK (opens_minute BETWEEN 0 AND 1439),
  closes_minute int NOT NULL CHECK (closes_minute BETWEEN 1 AND 1440),
  PRIMARY KEY (tenant_id,weekday),
  CHECK (closes_minute > opens_minute));

CREATE TABLE holidays (
  tenant_id uuid NOT NULL REFERENCES tenants,
  day date NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  PRIMARY KEY (tenant_id,day));

CREATE TABLE sla_escalation_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  sla_policy_id uuid NOT NULL,
  target text NOT NULL CHECK (target IN ('response','resolution')),
  threshold_percent int NOT NULL CHECK (threshold_percent BETWEEN 1 AND 100),
  notify_role role_key,
  notify_user_id uuid,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  CHECK (num_nonnulls(notify_role, notify_user_id) = 1),
  CHECK (notify_role IS NULL OR notify_role <> 'customer'),
  FOREIGN KEY (tenant_id,sla_policy_id) REFERENCES sla_policies(tenant_id,id),
  FOREIGN KEY (tenant_id,notify_user_id) REFERENCES users(tenant_id,id));

-- The clock of one job. The snapshot holds the targets and the calendar it started with, so a
-- later change of policy does not rewrite what was promised.
CREATE TABLE job_sla_instances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  job_id uuid NOT NULL,
  sla_policy_id uuid NOT NULL,
  snapshot jsonb NOT NULL,
  started_at timestamptz NOT NULL,
  response_due_at timestamptz NOT NULL,
  resolution_due_at timestamptz NOT NULL,
  first_response_at timestamptz,
  resolved_at timestamptz,
  response_breached_at timestamptz,
  resolution_breached_at timestamptz,
  paused_at timestamptz,
  paused_minutes int NOT NULL DEFAULT 0 CHECK (paused_minutes >= 0),  -- counted like the targets
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','paused','met','breached','cancelled')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,job_id),
  CHECK ((status = 'paused') = (paused_at IS NOT NULL)),
  CHECK ((status IN ('met','breached')) = (resolved_at IS NOT NULL)),
  FOREIGN KEY (tenant_id,job_id) REFERENCES jobs(tenant_id,id),
  FOREIGN KEY (tenant_id,sla_policy_id) REFERENCES sla_policies(tenant_id,id));
CREATE INDEX job_sla_running_idx ON job_sla_instances (tenant_id, resolution_due_at) WHERE status = 'active';

-- Each rule speaks up once for each job.
CREATE TABLE sla_escalations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  sla_instance_id uuid NOT NULL,
  job_id uuid NOT NULL,
  rule_id uuid NOT NULL,
  target text NOT NULL,
  threshold_percent int NOT NULL,
  escalated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,sla_instance_id,rule_id),
  FOREIGN KEY (tenant_id,sla_instance_id) REFERENCES job_sla_instances(tenant_id,id),
  FOREIGN KEY (tenant_id,job_id) REFERENCES jobs(tenant_id,id),
  FOREIGN KEY (tenant_id,rule_id) REFERENCES sla_escalation_rules(tenant_id,id));
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON sla_escalations
  FOR EACH ROW EXECUTE FUNCTION reject_append_only();

-- When customers are reminded: days after the due date, or before it when negative. A company
-- without a row sends none by itself.
CREATE TABLE payment_reminder_rules (
  tenant_id uuid NOT NULL REFERENCES tenants,
  offset_days int NOT NULL CHECK (offset_days BETWEEN -60 AND 365),
  PRIMARY KEY (tenant_id,offset_days));

CREATE TABLE invoice_reminders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  invoice_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  offset_days int,   -- NULL when a person asked for it
  sent_to text NOT NULL,
  requested_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  CHECK ((offset_days IS NULL) = (requested_by IS NOT NULL)),
  FOREIGN KEY (tenant_id,customer_id,invoice_id) REFERENCES invoices(tenant_id,customer_id,id),
  FOREIGN KEY (tenant_id,requested_by) REFERENCES users(tenant_id,id));
CREATE UNIQUE INDEX one_reminder_per_rule ON invoice_reminders (tenant_id, invoice_id, offset_days)
  WHERE offset_days IS NOT NULL;
CREATE INDEX invoice_reminders_invoice_idx ON invoice_reminders (tenant_id, invoice_id, created_at DESC);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON invoice_reminders
  FOR EACH ROW EXECUTE FUNCTION reject_append_only();

CREATE TABLE export_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  kind text NOT NULL CHECK (kind ~ '^[a-z_]{1,40}$'),
  from_day date NOT NULL,
  to_day date NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','completed','failed','expired')),
  row_count int,
  content text,  -- cleared after a week
  requested_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  UNIQUE (tenant_id,id),
  CHECK (to_day >= from_day),
  CHECK ((status = 'completed') = (content IS NOT NULL)),
  FOREIGN KEY (tenant_id,requested_by) REFERENCES users(tenant_id,id));
CREATE INDEX export_jobs_list_idx ON export_jobs (tenant_id, created_at DESC);

CREATE TRIGGER set_updated_at BEFORE UPDATE ON sla_policies FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER version BEFORE UPDATE ON sla_policies FOR EACH ROW EXECUTE FUNCTION bump_version();
CREATE TRIGGER set_updated_at BEFORE UPDATE ON job_sla_instances FOR EACH ROW EXECUTE FUNCTION set_updated_at();

GRANT SELECT, INSERT, UPDATE ON sla_policies, sla_escalation_rules, job_sla_instances, export_jobs TO cf_api;
GRANT SELECT, INSERT, DELETE ON business_hours, holidays, payment_reminder_rules TO cf_api;
GRANT SELECT, INSERT ON sla_escalations, invoice_reminders TO cf_api;

SELECT apply_tenant_rls();

-- Clocks, reminders sent and exports are the company's own affair, never the portal's.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['job_sla_instances','sla_escalations','invoice_reminders','export_jobs'] LOOP
    EXECUTE format($p$CREATE POLICY portal_customer ON %I AS RESTRICTIVE
      USING (nullif(current_setting('app.customer_id', true), '') IS NULL)$p$, t);
  END LOOP;
END $$;

INSERT INTO role_permissions (role, permission, scope) VALUES
  ('tenant_admin','sla.manage','all'),
  ('tenant_admin','sla.view','all'),
  ('supervisor','sla.view','all'),
  ('dispatcher','sla.view','all');
