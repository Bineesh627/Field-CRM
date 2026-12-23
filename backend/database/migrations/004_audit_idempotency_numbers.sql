-- Up Migration
-- Architecture group 004 with the section 2.10, 3.1 and 3.2 amendments, plus the outbox (ADR-015).
-- Rollback: not supported. Recover by restoring a backup.

CREATE TABLE audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants,
  at timestamptz NOT NULL DEFAULT now(),
  user_id uuid,
  customer_id uuid,  -- its foreign key arrives with the customers table (C-02)
  actor_type text NOT NULL DEFAULT 'user' CHECK (actor_type IN ('user','customer','system')),
  action text NOT NULL,
  entity text NOT NULL,
  entity_id uuid,
  changes jsonb,
  request_id text,
  source text,
  ip_address inet,
  user_agent text,
  CONSTRAINT audit_actor_consistency_check CHECK (
    (actor_type = 'user' AND user_id IS NOT NULL AND customer_id IS NULL)
    OR (actor_type = 'customer' AND customer_id IS NOT NULL AND user_id IS NULL)
    OR (actor_type = 'system' AND user_id IS NULL AND customer_id IS NULL)),
  FOREIGN KEY (tenant_id,user_id) REFERENCES users(tenant_id,id));
CREATE INDEX audit_log_tenant_idx ON audit_log (tenant_id, id DESC);

CREATE FUNCTION reject_audit_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only' USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER audit_no_update_delete BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION reject_audit_change();
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION reject_audit_change();

CREATE TABLE idempotency_keys (
  tenant_id uuid NOT NULL REFERENCES tenants,
  principal_id uuid NOT NULL,
  principal_type text NOT NULL DEFAULT 'staff'
    CHECK (principal_type IN ('staff','customer','system','integration')),
  key uuid NOT NULL,
  request_hash text NOT NULL,
  response_status int,
  response_body jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,principal_id,key));
CREATE INDEX idempotency_keys_created_idx ON idempotency_keys (tenant_id, created_at);

CREATE TABLE number_sequences (
  tenant_id uuid NOT NULL REFERENCES tenants,
  kind text NOT NULL CHECK (kind ~ '^[a-z_]{1,40}$'),
  last bigint NOT NULL DEFAULT 0 CHECK (last >= 0),
  PRIMARY KEY (tenant_id,kind));

CREATE TABLE outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  topic text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}',  -- IDs only, never secrets
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  UNIQUE (tenant_id,id));
CREATE INDEX outbox_unpublished_idx ON outbox (tenant_id, created_at) WHERE published_at IS NULL;

GRANT SELECT, INSERT ON audit_log TO cf_api;
GRANT SELECT, INSERT, UPDATE, DELETE ON idempotency_keys, outbox TO cf_api;
GRANT SELECT, INSERT, UPDATE ON number_sequences TO cf_api;

SELECT apply_tenant_rls();
