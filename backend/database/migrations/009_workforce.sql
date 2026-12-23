-- Up Migration
-- Architecture group 017 (section 2.6): shifts, leave and attendance.
-- Decided 2026-12-22 (PO-32, PO-07): see docs/PROGRESS.md.
-- Rollback: not supported. Recover by restoring a backup.

CREATE TABLE staff_shifts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  user_id uuid NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  shift_type text NOT NULL DEFAULT 'working'
    CHECK (shift_type IN ('working','break','on_call')),
  status text NOT NULL DEFAULT 'planned'
    CHECK (status IN ('planned','confirmed','cancelled')),
  created_by uuid,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  CHECK (ends_at > starts_at),
  CHECK (ends_at - starts_at <= interval '24 hours'),
  FOREIGN KEY (tenant_id,user_id) REFERENCES users(tenant_id,id),
  FOREIGN KEY (tenant_id,created_by) REFERENCES users(tenant_id,id));
CREATE INDEX staff_shifts_user_time_idx ON staff_shifts (tenant_id, user_id, starts_at, ends_at);
CREATE INDEX staff_shifts_time_idx ON staff_shifts (tenant_id, starts_at);

CREATE TABLE staff_leave (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  user_id uuid NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  leave_type text NOT NULL CHECK (leave_type IN ('annual','sick','unpaid','other')),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected','cancelled')),
  note text,
  approved_by uuid,
  decided_at timestamptz,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  CHECK (ends_at > starts_at),
  CHECK (status <> 'approved' OR (approved_by IS NOT NULL AND decided_at IS NOT NULL)),
  FOREIGN KEY (tenant_id,user_id) REFERENCES users(tenant_id,id),
  FOREIGN KEY (tenant_id,approved_by) REFERENCES users(tenant_id,id));
CREATE INDEX staff_leave_user_time_idx ON staff_leave (tenant_id, user_id, starts_at, ends_at);
CREATE INDEX staff_leave_time_idx ON staff_leave (tenant_id, starts_at);

-- The coordinate columns stay empty: location collection is off (PO-07).
CREATE TABLE staff_attendance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  user_id uuid NOT NULL,
  check_in_at timestamptz NOT NULL,
  check_out_at timestamptz,
  check_in_lat numeric(9,6),
  check_in_lng numeric(9,6),
  check_out_lat numeric(9,6),
  check_out_lng numeric(9,6),
  source text NOT NULL CHECK (source IN ('mobile','web','admin')),
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  CHECK (check_out_at IS NULL OR check_out_at >= check_in_at),
  FOREIGN KEY (tenant_id,user_id) REFERENCES users(tenant_id,id));
CREATE INDEX staff_attendance_user_time_idx ON staff_attendance (tenant_id, user_id, check_in_at DESC);
CREATE UNIQUE INDEX one_open_attendance ON staff_attendance (tenant_id, user_id)
  WHERE check_out_at IS NULL;

CREATE TRIGGER set_updated_at BEFORE UPDATE ON staff_shifts
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER set_updated_at BEFORE UPDATE ON staff_leave
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER set_updated_at BEFORE UPDATE ON staff_attendance
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER version BEFORE UPDATE ON staff_shifts
  FOR EACH ROW EXECUTE FUNCTION bump_version();
CREATE TRIGGER version BEFORE UPDATE ON staff_leave
  FOR EACH ROW EXECUTE FUNCTION bump_version();
CREATE TRIGGER version BEFORE UPDATE ON staff_attendance
  FOR EACH ROW EXECUTE FUNCTION bump_version();

GRANT SELECT, INSERT, UPDATE ON staff_shifts, staff_leave, staff_attendance TO cf_api;

SELECT apply_tenant_rls();

-- docs/RBAC_MATRIX.md section 3, approved 2026-12-22.
INSERT INTO role_permissions (role, permission, scope) VALUES
  ('tenant_admin','schedule.manage','all'),
  ('supervisor','schedule.manage','all'),
  ('dispatcher','schedule.manage','all'),
  ('tenant_admin','schedule.view','all'),
  ('supervisor','schedule.view','all'),
  ('dispatcher','schedule.view','all'),
  ('field_worker','schedule.view','own'),
  ('surveyor','schedule.view','own'),
  ('tenant_admin','staff.leave.request','all'),
  ('supervisor','staff.leave.request','own'),
  ('dispatcher','staff.leave.request','own'),
  ('sales_support','staff.leave.request','own'),
  ('field_worker','staff.leave.request','own'),
  ('surveyor','staff.leave.request','own'),
  ('accounts','staff.leave.request','own'),
  ('storekeeper','staff.leave.request','own'),
  ('tenant_admin','staff.leave.approve','all'),
  ('supervisor','staff.leave.approve','all'),
  ('tenant_admin','staff.attendance.record','all'),
  ('supervisor','staff.attendance.record','own'),
  ('dispatcher','staff.attendance.record','own'),
  ('sales_support','staff.attendance.record','own'),
  ('field_worker','staff.attendance.record','own'),
  ('surveyor','staff.attendance.record','own'),
  ('accounts','staff.attendance.record','own'),
  ('storekeeper','staff.attendance.record','own'),
  ('tenant_admin','staff.attendance.manage','all'),
  ('supervisor','staff.attendance.manage','all');
