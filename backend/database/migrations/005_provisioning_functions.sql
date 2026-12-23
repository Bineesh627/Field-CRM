-- Up Migration
-- Architecture group 005: the only ways to act before a tenant context exists,
-- plus the worker-only tenant enumeration (ADR-014).
-- Rollback: not supported. Recover by restoring a backup.

GRANT SELECT (id, slug) ON tenants TO cf_provisioner;
GRANT INSERT ON tenants, users, user_roles, audit_log TO cf_provisioner;

CREATE POLICY prov_read ON tenants FOR SELECT TO cf_provisioner USING (true);
CREATE POLICY prov_add ON tenants FOR INSERT TO cf_provisioner WITH CHECK (true);
CREATE POLICY prov_add ON users FOR INSERT TO cf_provisioner WITH CHECK (true);
CREATE POLICY prov_add ON user_roles FOR INSERT TO cf_provisioner WITH CHECK (true);
CREATE POLICY prov_add ON audit_log FOR INSERT TO cf_provisioner WITH CHECK (true);

CREATE FUNCTION lookup_tenant(p_slug text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS
$$ SELECT id FROM public.tenants WHERE slug = p_slug::public.citext $$;

CREATE FUNCTION list_tenant_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS
$$ SELECT id FROM public.tenants ORDER BY id $$;

CREATE FUNCTION signup_tenant(p_slug text, p_company text, p_currency text,
  p_timezone text, p_admin text, p_email text, p_password_hash text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE t uuid := gen_random_uuid(); u uuid := gen_random_uuid();
BEGIN
  IF p_password_hash IS NULL OR p_password_hash NOT LIKE '$argon2id$%' THEN
    RAISE EXCEPTION 'password hash must be Argon2id' USING ERRCODE = 'check_violation';
  END IF;
  IF p_email IS NULL OR btrim(p_email) = '' THEN
    RAISE EXCEPTION 'email is required' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO public.tenants (id,slug,name,currency,timezone)
    VALUES (t,p_slug,p_company,p_currency,p_timezone);
  INSERT INTO public.users (id,tenant_id,name,email,password_hash,email_verified_at)
    VALUES (u,t,p_admin,p_email,p_password_hash,now());
  INSERT INTO public.user_roles (tenant_id,user_id,role) VALUES (t,u,'tenant_admin');
  -- Audited as system with no user_id; the new admin goes in changes (ADR-017).
  INSERT INTO public.audit_log (tenant_id,actor_type,action,entity,entity_id,changes,source)
    VALUES (t,'system','tenant.signup','tenant',t,jsonb_build_object('admin_user_id',u),'signup');
  RETURN t;
END $$;

-- Privileges are set while this role still owns the functions.
REVOKE ALL ON FUNCTION lookup_tenant(text), list_tenant_ids(),
  signup_tenant(text,text,text,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lookup_tenant(text),
  signup_tenant(text,text,text,text,text,text,text) TO cf_api;
GRANT EXECUTE ON FUNCTION list_tenant_ids() TO cf_worker;

GRANT cf_provisioner TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
GRANT CREATE ON SCHEMA public TO cf_provisioner;
ALTER FUNCTION lookup_tenant(text) OWNER TO cf_provisioner;
ALTER FUNCTION list_tenant_ids() OWNER TO cf_provisioner;
ALTER FUNCTION signup_tenant(text,text,text,text,text,text,text) OWNER TO cf_provisioner;
REVOKE CREATE ON SCHEMA public FROM cf_provisioner;
