-- Up Migration
-- Architecture group 006: workflows, forms, job types and the AC/HVAC starter template.
-- Includes the section 2.1 unique keys that later job constraints reference.
-- Rollback: not supported. Recover by restoring a backup.

CREATE TABLE workflows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,name));

CREATE TABLE workflow_statuses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  workflow_id uuid NOT NULL,
  label text NOT NULL,
  position int NOT NULL,
  category text NOT NULL CHECK (category IN
    ('pending','accepted','en_route','on_site','in_progress','done','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,workflow_id,position),
  UNIQUE (tenant_id,workflow_id,id),
  FOREIGN KEY (tenant_id,workflow_id) REFERENCES workflows(tenant_id,id));

CREATE TABLE form_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  name text NOT NULL,
  version int NOT NULL DEFAULT 1,
  fields jsonb NOT NULL CHECK (jsonb_typeof(fields) = 'array'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,name,version));

CREATE TABLE job_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  name text NOT NULL,
  workflow_id uuid NOT NULL,
  form_template_id uuid,
  default_minutes int NOT NULL DEFAULT 60 CHECK (default_minutes > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,name),
  UNIQUE (tenant_id,id,workflow_id),
  FOREIGN KEY (tenant_id,workflow_id) REFERENCES workflows(tenant_id,id),
  FOREIGN KEY (tenant_id,form_template_id) REFERENCES form_templates(tenant_id,id));

CREATE TRIGGER set_updated_at BEFORE UPDATE ON workflows
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER set_updated_at BEFORE UPDATE ON workflow_statuses
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER set_updated_at BEFORE UPDATE ON job_types
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

GRANT SELECT, INSERT, UPDATE ON workflows, workflow_statuses, job_types TO cf_api;
GRANT SELECT, INSERT ON form_templates TO cf_api;  -- an edit is a new version

SELECT apply_tenant_rls();

-- Copies the template into the current tenant. Runs with the caller's rights, under RLS.
CREATE FUNCTION seed_industry_template(p_template text) RETURNS void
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
REVOKE ALL ON FUNCTION seed_industry_template(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION seed_industry_template(text) TO cf_api;
