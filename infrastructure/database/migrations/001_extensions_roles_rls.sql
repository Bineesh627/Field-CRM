-- Up Migration
-- Architecture group 001: extensions, role_key, group roles, RLS helper.
-- Rollback: not supported. Recover by restoring a backup.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE EXTENSION IF NOT EXISTS citext;

CREATE TYPE role_key AS ENUM ('tenant_admin','supervisor','dispatcher','sales_support',
  'field_worker','surveyor','accounts','storekeeper','customer');

-- Roles are cluster-wide, so creation must tolerate another database having done it.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['cf_api','cf_ai','cf_provisioner','cf_worker'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      BEGIN
        EXECUTE format('CREATE ROLE %I NOLOGIN NOBYPASSRLS', r);
      EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
      END;
    END IF;
  END LOOP;
  -- The worker is the API role plus tenant enumeration (ADR-014).
  IF NOT EXISTS (
    SELECT 1 FROM pg_auth_members m
    JOIN pg_roles g ON g.oid = m.roleid JOIN pg_roles u ON u.oid = m.member
    WHERE g.rolname = 'cf_api' AND u.rolname = 'cf_worker'
  ) THEN
    GRANT cf_api TO cf_worker;
  END IF;
END $$;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO cf_api, cf_ai, cf_provisioner;
-- Functions created from here on are not executable unless granted.
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

CREATE FUNCTION set_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

-- Additive (ADR-018): only touches tables that still lack RLS or the policy.
CREATE FUNCTION apply_tenant_rls() RETURNS void LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $f$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.oid, c.relname, c.relrowsecurity, c.relforcerowsecurity
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
    WHERE n.nspname = 'public' AND c.relkind IN ('r','p')
  LOOP
    IF NOT r.relrowsecurity THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', r.relname);
    END IF;
    IF NOT r.relforcerowsecurity THEN
      EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', r.relname);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = r.oid AND polname = 'tenant_isolation') THEN
      EXECUTE format($p$CREATE POLICY tenant_isolation ON public.%I
        USING (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid)
        WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid)$p$, r.relname);
    END IF;
  END LOOP;
END $f$;
REVOKE ALL ON FUNCTION apply_tenant_rls() FROM PUBLIC;
