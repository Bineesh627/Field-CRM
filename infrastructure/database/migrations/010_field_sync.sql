-- Up Migration
-- Architecture group 018 (section 4): device registry and offline support for the field app.
-- Also readings, customer surveys, the scope a customer signed (ADR-024) and the queue for
-- work that cannot be applied automatically (ADR-023).
-- Decided 2026-12-22 (PO-06, PO-17, PO-27): see docs/PROGRESS.md.
-- Rollback: not supported. Recover by restoring a backup.

CREATE TABLE user_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  user_id uuid NOT NULL,
  device_key_hash text NOT NULL,
  device_label text CHECK (length(device_label) <= 100),
  platform text CHECK (length(platform) <= 40),
  registered_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid,
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,device_key_hash),
  CHECK (revoked_by IS NULL OR revoked_at IS NOT NULL),
  FOREIGN KEY (tenant_id,user_id) REFERENCES users(tenant_id,id),
  FOREIGN KEY (tenant_id,revoked_by) REFERENCES users(tenant_id,id));
CREATE INDEX user_devices_user_active_idx ON user_devices (tenant_id, user_id)
  WHERE revoked_at IS NULL;

-- The link that lets revoking a device end its sessions (G-03).
ALTER TABLE sessions ADD COLUMN device_id uuid;
ALTER TABLE sessions ADD CONSTRAINT sessions_device_fk
  FOREIGN KEY (tenant_id,device_id) REFERENCES user_devices(tenant_id,id);
CREATE INDEX sessions_device_idx ON sessions (tenant_id, device_id) WHERE device_id IS NOT NULL;
ALTER TABLE sessions DROP CONSTRAINT sessions_revoked_reason_check;
ALTER TABLE sessions ADD CONSTRAINT sessions_revoked_reason_check CHECK (revoked_reason IN
  ('rotated','logout','reuse','deactivated','password_reset','device_revoked'));

-- What the customer was shown when signing: scope, equipment and approved extra work.
ALTER TABLE attachments
  ADD COLUMN signed_scope jsonb CHECK (jsonb_typeof(signed_scope) = 'object'),
  ADD COLUMN signer_name text CHECK (length(signer_name) <= 200);

-- Measurements only add up; a correction is a new reading.
CREATE TABLE job_readings (
  id uuid NOT NULL,  -- generated on the device
  tenant_id uuid NOT NULL REFERENCES tenants,
  job_id uuid NOT NULL,
  asset_id uuid,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  value numeric(16,4) NOT NULL,
  unit text CHECK (length(unit) <= 20),
  recorded_by uuid NOT NULL,
  captured_at timestamptz NOT NULL,            -- by the device's clock
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,id),
  FOREIGN KEY (tenant_id,job_id) REFERENCES jobs(tenant_id,id),
  FOREIGN KEY (tenant_id,asset_id) REFERENCES assets(tenant_id,id),
  FOREIGN KEY (tenant_id,recorded_by) REFERENCES users(tenant_id,id));
CREATE INDEX job_readings_job_idx ON job_readings (tenant_id, job_id, captured_at);
CREATE INDEX job_readings_asset_idx ON job_readings (tenant_id, asset_id, captured_at)
  WHERE asset_id IS NOT NULL;

CREATE TABLE job_surveys (
  tenant_id uuid NOT NULL REFERENCES tenants,
  job_id uuid NOT NULL,
  rating int NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment text CHECK (length(comment) <= 2000),
  recorded_by uuid NOT NULL,
  captured_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,job_id),  -- one answer per job
  FOREIGN KEY (tenant_id,job_id) REFERENCES jobs(tenant_id,id),
  FOREIGN KEY (tenant_id,recorded_by) REFERENCES users(tenant_id,id));

CREATE TABLE sync_reviews (
  id uuid NOT NULL,  -- generated on the device
  tenant_id uuid NOT NULL REFERENCES tenants,
  job_id uuid NOT NULL,
  submitted_by uuid NOT NULL,
  device_id uuid,
  reason text NOT NULL CHECK (reason IN
    ('job_cancelled','job_finished','job_reassigned','signature_outdated','worker_request')),
  operations jsonb NOT NULL CHECK (jsonb_typeof(operations) = 'array'),  -- exactly as captured
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','accepted','rejected')),
  resolved_by uuid,
  resolved_at timestamptz,
  resolution_note text,
  outcome jsonb,  -- what happened to each operation
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,id),
  CHECK ((status = 'open') = (resolved_at IS NULL)),
  CHECK (status <> 'rejected' OR nullif(btrim(resolution_note), '') IS NOT NULL),
  FOREIGN KEY (tenant_id,job_id) REFERENCES jobs(tenant_id,id),
  FOREIGN KEY (tenant_id,submitted_by) REFERENCES users(tenant_id,id),
  FOREIGN KEY (tenant_id,device_id) REFERENCES user_devices(tenant_id,id),
  FOREIGN KEY (tenant_id,resolved_by) REFERENCES users(tenant_id,id));
CREATE INDEX sync_reviews_open_idx ON sync_reviews (tenant_id, created_at) WHERE status = 'open';
CREATE INDEX sync_reviews_job_idx ON sync_reviews (tenant_id, job_id);

-- Held files stay apart from the job's own until somebody accepts them.
CREATE TABLE sync_review_files (
  id uuid NOT NULL,  -- the attachment ID the device chose
  tenant_id uuid NOT NULL REFERENCES tenants,
  review_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('before','after','form','signature')),
  field_key text,
  mime_type text NOT NULL
    CHECK (mime_type IN ('image/jpeg','image/png','image/webp','application/pdf')),
  size_bytes int NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  storage_key text NOT NULL,
  signed_job_version int,
  signed_scope jsonb,
  signer_name text,
  captured_at timestamptz NOT NULL,
  stored_at timestamptz,
  PRIMARY KEY (tenant_id,id),
  CHECK (kind <> 'signature' OR signed_job_version IS NOT NULL),
  FOREIGN KEY (tenant_id,review_id) REFERENCES sync_reviews(tenant_id,id));
CREATE INDEX sync_review_files_review_idx ON sync_review_files (tenant_id, review_id);

CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON job_readings
  FOR EACH ROW EXECUTE FUNCTION reject_append_only();
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON job_surveys
  FOR EACH ROW EXECUTE FUNCTION reject_append_only();
CREATE TRIGGER set_updated_at BEFORE UPDATE ON sync_reviews
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER version BEFORE UPDATE ON sync_reviews
  FOR EACH ROW EXECUTE FUNCTION bump_version();

GRANT SELECT, INSERT, UPDATE ON user_devices, sync_reviews, sync_review_files TO cf_api;
GRANT SELECT, INSERT ON job_readings, job_surveys TO cf_api;

SELECT apply_tenant_rls();

-- docs/RBAC_MATRIX.md section 3, approved 2026-12-22.
INSERT INTO role_permissions (role, permission, scope) VALUES
  ('tenant_admin','sync.review','all'),
  ('supervisor','sync.review','all');
