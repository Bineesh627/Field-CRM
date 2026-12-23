-- Up Migration
-- Phase 6, architecture group 010 (contracts, quotations, inventory, invoices, payments) with the
-- amendments of groups 021 (invoice lines, payment controls, credit notes, refunds) and 022
-- (stock reservations). 010 and 011 were already used by the field app and the portal, so it is 012.
-- The invoices and payments tables exist since 011. The API could not write them, so they hold no
-- rows and their shape can still change here; the new checks fail loudly if that is not so.
-- Rollback: not supported. Recover by restoring a backup.

-- A rate may be made of parts that are shown and reported one by one. The parts add up to the
-- rate. Which rates a company needs is the company's own entry; none are supplied here (PO-01).
CREATE TABLE tax_rate_components (
  tenant_id uuid NOT NULL REFERENCES tenants,
  tax_rate_id uuid NOT NULL,
  position int NOT NULL CHECK (position BETWEEN 1 AND 6),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  rate_percent numeric(7,4) NOT NULL CHECK (rate_percent >= 0),
  PRIMARY KEY (tenant_id,tax_rate_id,position),
  UNIQUE (tenant_id,tax_rate_id,name),
  FOREIGN KEY (tenant_id,tax_rate_id) REFERENCES tax_rates(tenant_id,id));

------------------------------------------------------------------------------------------------
-- Inventory
------------------------------------------------------------------------------------------------
CREATE TABLE items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  sku text NOT NULL CHECK (length(btrim(sku)) BETWEEN 1 AND 60),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  unit text NOT NULL DEFAULT 'pcs' CHECK (length(btrim(unit)) BETWEEN 1 AND 20),
  min_qty numeric(12,3) NOT NULL DEFAULT 0 CHECK (min_qty >= 0),
  sale_price numeric(14,3) CHECK (sale_price >= 0),  -- a suggestion for quotes and invoices
  tax_rate_id uuid,
  archived_at timestamptz,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  FOREIGN KEY (tenant_id,tax_rate_id) REFERENCES tax_rates(tenant_id,id));
CREATE UNIQUE INDEX items_sku_uq ON items (tenant_id, lower(sku));

CREATE TABLE stock_locations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  kind text NOT NULL CHECK (kind IN ('head_office','van')),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  user_id uuid,  -- whose van it is
  archived_at timestamptz,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  CHECK (kind = 'van' OR user_id IS NULL),
  FOREIGN KEY (tenant_id,user_id) REFERENCES users(tenant_id,id));
CREATE UNIQUE INDEX stock_locations_name_uq ON stock_locations (tenant_id, lower(name));
CREATE UNIQUE INDEX one_van_per_person ON stock_locations (tenant_id, user_id)
  WHERE user_id IS NOT NULL AND archived_at IS NULL;

-- One row per item and place: the lock every stock change takes, and the running totals. Only the
-- triggers below write it. The movements stay the authority; reports compare the two.
CREATE TABLE stock_balances (
  tenant_id uuid NOT NULL REFERENCES tenants,
  item_id uuid NOT NULL,
  location_id uuid NOT NULL,
  on_hand numeric(14,3) NOT NULL DEFAULT 0,
  reserved numeric(14,3) NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,item_id,location_id),
  CONSTRAINT stock_never_negative CHECK (on_hand >= 0 AND reserved >= 0 AND reserved <= on_hand),
  FOREIGN KEY (tenant_id,item_id) REFERENCES items(tenant_id,id),
  FOREIGN KEY (tenant_id,location_id) REFERENCES stock_locations(tenant_id,id));

CREATE TABLE purchase_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  number bigint NOT NULL,
  supplier text NOT NULL CHECK (length(btrim(supplier)) BETWEEN 1 AND 200),
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  status text NOT NULL DEFAULT 'ordered' CHECK (status IN ('ordered','partial','received','cancelled')),
  expected_on date,
  notes text CHECK (length(notes) <= 2000),
  created_by uuid NOT NULL,
  cancelled_at timestamptz,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,number),
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)),
  FOREIGN KEY (tenant_id,created_by) REFERENCES users(tenant_id,id));

CREATE TABLE purchase_order_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  purchase_order_id uuid NOT NULL,
  line_number int NOT NULL CHECK (line_number > 0),
  item_id uuid NOT NULL,
  qty numeric(12,3) NOT NULL CHECK (qty > 0),
  unit_cost numeric(14,3) NOT NULL CHECK (unit_cost >= 0),
  received_qty numeric(12,3) NOT NULL DEFAULT 0,
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,purchase_order_id,line_number),
  UNIQUE (tenant_id,purchase_order_id,id,item_id),
  CONSTRAINT never_receive_more_than_ordered CHECK (received_qty BETWEEN 0 AND qty),
  FOREIGN KEY (tenant_id,purchase_order_id) REFERENCES purchase_orders(tenant_id,id),
  FOREIGN KEY (tenant_id,item_id) REFERENCES items(tenant_id,id));

CREATE TABLE goods_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  number bigint NOT NULL,
  purchase_order_id uuid NOT NULL,
  location_id uuid NOT NULL,
  supplier_reference text CHECK (length(supplier_reference) <= 200),
  received_by uuid NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,number),
  UNIQUE (tenant_id,purchase_order_id,id),
  FOREIGN KEY (tenant_id,purchase_order_id) REFERENCES purchase_orders(tenant_id,id),
  FOREIGN KEY (tenant_id,location_id) REFERENCES stock_locations(tenant_id,id),
  FOREIGN KEY (tenant_id,received_by) REFERENCES users(tenant_id,id));

CREATE TABLE goods_receipt_lines (
  tenant_id uuid NOT NULL REFERENCES tenants,
  goods_receipt_id uuid NOT NULL,
  purchase_order_id uuid NOT NULL,
  purchase_order_line_id uuid NOT NULL,
  item_id uuid NOT NULL,
  qty numeric(12,3) NOT NULL CHECK (qty > 0),
  PRIMARY KEY (tenant_id,goods_receipt_id,purchase_order_line_id),
  -- The receipt, the line and the item all belong to the same order.
  FOREIGN KEY (tenant_id,purchase_order_id,goods_receipt_id)
    REFERENCES goods_receipts(tenant_id,purchase_order_id,id),
  FOREIGN KEY (tenant_id,purchase_order_id,purchase_order_line_id,item_id)
    REFERENCES purchase_order_lines(tenant_id,purchase_order_id,id,item_id));

CREATE TABLE stock_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  item_id uuid NOT NULL,
  stock_location_id uuid NOT NULL,
  job_id uuid NOT NULL,
  qty numeric(12,3) NOT NULL CHECK (qty > 0),
  status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved','released','consumed','expired')),
  expires_at timestamptz,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  FOREIGN KEY (tenant_id,item_id) REFERENCES items(tenant_id,id),
  FOREIGN KEY (tenant_id,stock_location_id) REFERENCES stock_locations(tenant_id,id),
  FOREIGN KEY (tenant_id,job_id) REFERENCES jobs(tenant_id,id),
  FOREIGN KEY (tenant_id,created_by) REFERENCES users(tenant_id,id));
CREATE INDEX stock_reservations_active_idx ON stock_reservations (tenant_id, item_id, stock_location_id)
  WHERE status = 'reserved';
CREATE INDEX stock_reservations_job_idx ON stock_reservations (tenant_id, job_id);

-- The ledger. Never changed, only added to; a mistake is corrected by an adjustment.
CREATE TABLE stock_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  item_id uuid NOT NULL,
  from_location uuid,
  to_location uuid,
  qty numeric(12,3) NOT NULL CHECK (qty > 0),
  reason text NOT NULL,
  note text CHECK (length(btrim(note)) BETWEEN 1 AND 500),
  goods_receipt_id uuid,
  job_id uuid,
  actor_id uuid NOT NULL,
  at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  -- Each reason has one shape (section 2.8), so a direction is never guessed.
  CONSTRAINT stock_movement_shape_check CHECK (CASE reason
    WHEN 'grn' THEN from_location IS NULL AND to_location IS NOT NULL AND goods_receipt_id IS NOT NULL AND job_id IS NULL
    WHEN 'issue' THEN from_location IS NOT NULL AND to_location IS NOT NULL AND goods_receipt_id IS NULL AND job_id IS NULL
    WHEN 'return' THEN from_location IS NOT NULL AND to_location IS NOT NULL AND goods_receipt_id IS NULL AND job_id IS NULL
    WHEN 'use' THEN from_location IS NOT NULL AND to_location IS NULL AND goods_receipt_id IS NULL AND job_id IS NOT NULL
    WHEN 'adjust' THEN num_nonnulls(from_location, to_location) = 1 AND goods_receipt_id IS NULL AND job_id IS NULL AND note IS NOT NULL
    ELSE false END),
  CHECK (from_location IS DISTINCT FROM to_location),
  FOREIGN KEY (tenant_id,item_id) REFERENCES items(tenant_id,id),
  FOREIGN KEY (tenant_id,from_location) REFERENCES stock_locations(tenant_id,id),
  FOREIGN KEY (tenant_id,to_location) REFERENCES stock_locations(tenant_id,id),
  FOREIGN KEY (tenant_id,goods_receipt_id) REFERENCES goods_receipts(tenant_id,id),
  FOREIGN KEY (tenant_id,job_id) REFERENCES jobs(tenant_id,id),
  FOREIGN KEY (tenant_id,actor_id) REFERENCES users(tenant_id,id));
CREATE INDEX stock_movements_item_idx ON stock_movements (tenant_id, item_id, at DESC);
CREATE INDEX stock_movements_job_idx ON stock_movements (tenant_id, job_id) WHERE job_id IS NOT NULL;
CREATE INDEX stock_movements_at_idx ON stock_movements (tenant_id, at DESC, id);

-- Parts a worker used without a connection, when the stock record says they were not there. The
-- use is kept for the storekeeper to settle instead of being lost (section 2.8).
CREATE TABLE stock_use_holds (
  id uuid PRIMARY KEY,  -- made by the device, so a retry names the same use
  tenant_id uuid NOT NULL REFERENCES tenants,
  item_id uuid NOT NULL,
  location_id uuid NOT NULL,
  job_id uuid NOT NULL,
  qty numeric(12,3) NOT NULL CHECK (qty > 0),
  used_by uuid NOT NULL,
  used_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'held' CHECK (status IN ('held','accepted','rejected')),
  movement_id uuid,
  decided_by uuid,
  decided_at timestamptz,
  note text CHECK (length(note) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  CHECK ((status = 'accepted') = (movement_id IS NOT NULL)),
  CHECK ((status = 'held') = (decided_by IS NULL) AND (decided_by IS NULL) = (decided_at IS NULL)),
  FOREIGN KEY (tenant_id,item_id) REFERENCES items(tenant_id,id),
  FOREIGN KEY (tenant_id,location_id) REFERENCES stock_locations(tenant_id,id),
  FOREIGN KEY (tenant_id,job_id) REFERENCES jobs(tenant_id,id),
  FOREIGN KEY (tenant_id,movement_id) REFERENCES stock_movements(tenant_id,id),
  FOREIGN KEY (tenant_id,used_by) REFERENCES users(tenant_id,id),
  FOREIGN KEY (tenant_id,decided_by) REFERENCES users(tenant_id,id));
CREATE INDEX stock_use_holds_open_idx ON stock_use_holds (tenant_id, created_at) WHERE status = 'held';

-- Changes one balance under its row lock. Two requests for the same stock queue here, and the
-- second one sees what the first left. CF001 becomes the answer INSUFFICIENT_STOCK.
CREATE FUNCTION change_stock_balance(p_tenant uuid, p_item uuid, p_location uuid,
  p_on_hand numeric, p_reserved numeric) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  INSERT INTO public.stock_balances (tenant_id,item_id,location_id)
    VALUES (p_tenant,p_item,p_location) ON CONFLICT DO NOTHING;
  UPDATE public.stock_balances
    SET on_hand = on_hand + p_on_hand, reserved = reserved + p_reserved, updated_at = now()
    WHERE tenant_id = p_tenant AND item_id = p_item AND location_id = p_location;
EXCEPTION WHEN check_violation THEN
  RAISE EXCEPTION 'not enough stock' USING ERRCODE = 'CF001';
END $$;
REVOKE ALL ON FUNCTION change_stock_balance(uuid,uuid,uuid,numeric,numeric) FROM PUBLIC;

CREATE FUNCTION apply_stock_movement() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  -- A transfer touches two balances. A fixed order keeps opposite transfers from deadlocking.
  IF NEW.from_location IS NOT NULL AND (NEW.to_location IS NULL OR NEW.from_location < NEW.to_location) THEN
    PERFORM public.change_stock_balance(NEW.tenant_id, NEW.item_id, NEW.from_location, -NEW.qty, 0);
  END IF;
  IF NEW.to_location IS NOT NULL THEN
    PERFORM public.change_stock_balance(NEW.tenant_id, NEW.item_id, NEW.to_location, NEW.qty, 0);
  END IF;
  IF NEW.from_location IS NOT NULL AND NEW.to_location IS NOT NULL AND NEW.from_location > NEW.to_location THEN
    PERFORM public.change_stock_balance(NEW.tenant_id, NEW.item_id, NEW.from_location, -NEW.qty, 0);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER apply_balance AFTER INSERT ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION apply_stock_movement();
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION reject_append_only();

CREATE FUNCTION apply_stock_reservation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE delta numeric;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.tenant_id,NEW.item_id,NEW.stock_location_id,NEW.job_id)
       IS DISTINCT FROM (OLD.tenant_id,OLD.item_id,OLD.stock_location_id,OLD.job_id)
       OR (OLD.status <> 'reserved' AND (NEW.status,NEW.qty) IS DISTINCT FROM (OLD.status,OLD.qty)) THEN
      RAISE EXCEPTION 'a reservation keeps what it was made for' USING ERRCODE = 'insufficient_privilege';
    END IF;
    delta := CASE WHEN NEW.status = 'reserved' THEN NEW.qty ELSE 0 END
           - CASE WHEN OLD.status = 'reserved' THEN OLD.qty ELSE 0 END;
  ELSE
    delta := CASE WHEN NEW.status = 'reserved' THEN NEW.qty ELSE 0 END;
  END IF;
  IF delta <> 0 THEN
    PERFORM public.change_stock_balance(NEW.tenant_id, NEW.item_id, NEW.stock_location_id, 0, delta);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER apply_balance AFTER INSERT OR UPDATE ON stock_reservations
  FOR EACH ROW EXECUTE FUNCTION apply_stock_reservation();
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON goods_receipts
  FOR EACH ROW EXECUTE FUNCTION reject_append_only();
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON goods_receipt_lines
  FOR EACH ROW EXECUTE FUNCTION reject_append_only();

------------------------------------------------------------------------------------------------
-- Contracts
------------------------------------------------------------------------------------------------
CREATE TABLE contracts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  number bigint NOT NULL,
  customer_id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  job_type_id uuid,  -- what a visit under it usually is
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  visits_total int NOT NULL CHECK (visits_total > 0),
  visits_used int NOT NULL DEFAULT 0,
  next_visit_on date,
  visit_interval_days int CHECK (visit_interval_days BETWEEN 1 AND 3660),
  price numeric(14,3) CHECK (price >= 0),
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  notes text CHECK (length(notes) <= 4000),
  renews_contract_id uuid,
  cancelled_at timestamptz,
  cancellation_reason text,
  created_by uuid NOT NULL,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,number),
  UNIQUE (tenant_id,customer_id,id),
  CHECK (ends_on >= starts_on),
  CONSTRAINT contract_visits_check CHECK (visits_used BETWEEN 0 AND visits_total),
  CHECK ((cancelled_at IS NULL) = (cancellation_reason IS NULL)),
  FOREIGN KEY (tenant_id,customer_id) REFERENCES customers(tenant_id,id),
  FOREIGN KEY (tenant_id,job_type_id) REFERENCES job_types(tenant_id,id),
  FOREIGN KEY (tenant_id,customer_id,renews_contract_id) REFERENCES contracts(tenant_id,customer_id,id),
  FOREIGN KEY (tenant_id,created_by) REFERENCES users(tenant_id,id));
CREATE INDEX contracts_customer_idx ON contracts (tenant_id, customer_id);
CREATE INDEX contracts_due_idx ON contracts (tenant_id, next_visit_on) WHERE cancelled_at IS NULL;
CREATE UNIQUE INDEX contract_renewed_once ON contracts (tenant_id, renews_contract_id)
  WHERE renews_contract_id IS NOT NULL AND cancelled_at IS NULL;

CREATE TABLE contract_assets (
  tenant_id uuid NOT NULL REFERENCES tenants,
  contract_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  asset_id uuid NOT NULL,
  PRIMARY KEY (tenant_id,contract_id,asset_id),
  FOREIGN KEY (tenant_id,customer_id,contract_id) REFERENCES contracts(tenant_id,customer_id,id),
  FOREIGN KEY (tenant_id,customer_id,asset_id) REFERENCES assets(tenant_id,customer_id,id));

ALTER TABLE jobs ADD CONSTRAINT jobs_customer_contract_fk
  FOREIGN KEY (tenant_id,customer_id,contract_id) REFERENCES contracts(tenant_id,customer_id,id);
CREATE INDEX jobs_contract_idx ON jobs (tenant_id, contract_id) WHERE contract_id IS NOT NULL;

-- Which job used which visit (G-10). One at most per job, so no retry can use two. Reopening the
-- job gives the visit back and keeps the entry.
CREATE TABLE contract_visits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  contract_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  job_id uuid NOT NULL,
  visit_on date NOT NULL,
  consumed_at timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz,
  UNIQUE (tenant_id,id),
  FOREIGN KEY (tenant_id,customer_id,contract_id) REFERENCES contracts(tenant_id,customer_id,id),
  FOREIGN KEY (tenant_id,customer_id,job_id) REFERENCES jobs(tenant_id,customer_id,id));
CREATE UNIQUE INDEX one_visit_per_job ON contract_visits (tenant_id, job_id) WHERE released_at IS NULL;
CREATE INDEX contract_visits_contract_idx ON contract_visits (tenant_id, contract_id);

------------------------------------------------------------------------------------------------
-- Quotations
------------------------------------------------------------------------------------------------
CREATE TABLE quotations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  number bigint NOT NULL,
  customer_id uuid NOT NULL,
  job_id uuid,
  current_revision int NOT NULL DEFAULT 1 CHECK (current_revision > 0),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','approved','rejected')),
  created_by uuid NOT NULL,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,number),
  UNIQUE (tenant_id,customer_id,id),
  FOREIGN KEY (tenant_id,customer_id) REFERENCES customers(tenant_id,id),
  FOREIGN KEY (tenant_id,customer_id,job_id) REFERENCES jobs(tenant_id,customer_id,id),
  FOREIGN KEY (tenant_id,created_by) REFERENCES users(tenant_id,id));
CREATE INDEX quotations_customer_idx ON quotations (tenant_id, customer_id, created_at DESC);
CREATE INDEX quotations_list_idx ON quotations (tenant_id, status, created_at DESC);

CREATE TABLE quotation_revisions (
  tenant_id uuid NOT NULL REFERENCES tenants,
  quotation_id uuid NOT NULL,
  revision int NOT NULL CHECK (revision > 0),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','approved','rejected','superseded')),
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  price_includes_tax boolean NOT NULL,
  subtotal numeric(14,3) NOT NULL DEFAULT 0,
  tax numeric(14,3) NOT NULL DEFAULT 0,
  rounding_adjustment numeric(14,3) NOT NULL DEFAULT 0,
  total numeric(14,3) NOT NULL DEFAULT 0,
  valid_until date,
  notes text CHECK (length(notes) <= 4000),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  decided_at timestamptz,
  decided_by uuid,
  decided_by_customer uuid,
  decision_note text CHECK (length(decision_note) <= 1000),
  PRIMARY KEY (tenant_id,quotation_id,revision),
  CHECK (total = subtotal + tax + rounding_adjustment),
  CHECK (status = 'draft' OR (sent_at IS NOT NULL AND valid_until IS NOT NULL)),
  CHECK ((status IN ('approved','rejected')) = (decided_at IS NOT NULL)),
  CHECK (num_nonnulls(decided_by, decided_by_customer) = CASE WHEN decided_at IS NULL THEN 0 ELSE 1 END),
  FOREIGN KEY (tenant_id,quotation_id) REFERENCES quotations(tenant_id,id),
  FOREIGN KEY (tenant_id,created_by) REFERENCES users(tenant_id,id),
  FOREIGN KEY (tenant_id,decided_by) REFERENCES users(tenant_id,id),
  FOREIGN KEY (tenant_id,decided_by_customer) REFERENCES customers(tenant_id,id));

CREATE TABLE quotation_lines (
  tenant_id uuid NOT NULL REFERENCES tenants,
  quotation_id uuid NOT NULL,
  revision int NOT NULL,
  line_number int NOT NULL CHECK (line_number > 0),
  description text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 1000),
  item_id uuid,
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),
  unit_price numeric(14,3) NOT NULL CHECK (unit_price >= 0),
  discount_amount numeric(14,3) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  tax_rate_id uuid,
  tax_name text,
  tax_rate_percent numeric(7,4) NOT NULL DEFAULT 0 CHECK (tax_rate_percent >= 0),
  taxes jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(taxes) = 'array'),  -- the parts of the rate
  net_amount numeric(14,3) NOT NULL,
  tax_amount numeric(14,3) NOT NULL,
  gross_amount numeric(14,3) NOT NULL,
  PRIMARY KEY (tenant_id,quotation_id,revision,line_number),
  CHECK (discount_amount <= quantity * unit_price),
  CHECK (gross_amount = net_amount + tax_amount),
  FOREIGN KEY (tenant_id,quotation_id,revision) REFERENCES quotation_revisions(tenant_id,quotation_id,revision),
  FOREIGN KEY (tenant_id,item_id) REFERENCES items(tenant_id,id),
  FOREIGN KEY (tenant_id,tax_rate_id) REFERENCES tax_rates(tenant_id,id));

-- What was sent stays as it was sent: only the decision can still change.
CREATE FUNCTION protect_quotation_revision() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s record;
BEGIN
  IF OLD.status = 'draft' THEN
    IF NEW.status NOT IN ('draft','sent') THEN
      RAISE EXCEPTION 'a draft has to be sent first' USING ERRCODE = 'CF003';
    END IF;
    IF NEW.status = 'sent' THEN
      SELECT count(*) AS n, coalesce(sum(net_amount),0) AS net, coalesce(sum(tax_amount),0) AS tax INTO s
        FROM public.quotation_lines
        WHERE tenant_id = NEW.tenant_id AND quotation_id = NEW.quotation_id AND revision = NEW.revision;
      IF s.n = 0 OR s.net <> NEW.subtotal OR s.tax <> NEW.tax THEN
        RAISE EXCEPTION 'the quotation does not add up' USING ERRCODE = 'CF004';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'sent' AND NOT (OLD.status = 'rejected' AND NEW.status = 'rejected')
     OR to_jsonb(NEW) - ARRAY['status','decided_at','decided_by','decided_by_customer','decision_note']
        <> to_jsonb(OLD) - ARRAY['status','decided_at','decided_by','decided_by_customer','decision_note'] THEN
    RAISE EXCEPTION 'a sent quotation cannot be changed' USING ERRCODE = 'CF003';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER protect BEFORE UPDATE ON quotation_revisions
  FOR EACH ROW EXECUTE FUNCTION protect_quotation_revision();

CREATE FUNCTION protect_quotation_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE l record;
BEGIN
  IF TG_OP = 'DELETE' THEN l := OLD; ELSE l := NEW; END IF;
  IF EXISTS (SELECT 1 FROM public.quotation_revisions r WHERE r.tenant_id = l.tenant_id
             AND r.quotation_id = l.quotation_id AND r.revision = l.revision AND r.status <> 'draft') THEN
    RAISE EXCEPTION 'a sent quotation cannot be changed' USING ERRCODE = 'CF003';
  END IF;
  RETURN l;
END $$;
CREATE TRIGGER protect BEFORE INSERT OR UPDATE OR DELETE ON quotation_lines
  FOR EACH ROW EXECUTE FUNCTION protect_quotation_line();

------------------------------------------------------------------------------------------------
-- Invoices: the document (draft, issued, void) is separate from its settlement (ADR-020), which
-- is always worked out from the payments, refunds and credit notes.
------------------------------------------------------------------------------------------------
-- What the company prints about itself on quotations and invoices: address, registration numbers.
-- Free text, because which details the law asks for is not decided here (PO-01).
ALTER TABLE tenants ADD COLUMN document_details text CHECK (length(document_details) <= 2000);
GRANT UPDATE (document_details) ON tenants TO cf_api;

ALTER TABLE invoices
  DROP COLUMN lines,
  DROP COLUMN status,
  ALTER COLUMN number DROP NOT NULL,  -- given when the invoice is issued
  ADD COLUMN document_status text NOT NULL DEFAULT 'draft'
    CHECK (document_status IN ('draft','issued','void','discarded')),
  ADD COLUMN quotation_id uuid,
  ADD COLUMN notes text CHECK (length(notes) <= 4000),
  ADD COLUMN snapshot jsonb,  -- the two parties as they were when it was issued
  ADD COLUMN created_by uuid,
  ADD COLUMN issued_by uuid,
  ADD COLUMN voided_at timestamptz,
  ADD COLUMN voided_by uuid,
  ADD COLUMN void_reason text CHECK (length(btrim(void_reason)) BETWEEN 1 AND 1000),
  ADD COLUMN version int NOT NULL DEFAULT 1,
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT invoices_customer_uq UNIQUE (tenant_id,customer_id,id),
  ADD CONSTRAINT invoices_number_check CHECK ((number IS NULL) = (document_status IN ('draft','discarded'))),
  ADD CONSTRAINT invoices_issued_check CHECK (
    (document_status IN ('issued','void')) = (issued_at IS NOT NULL)
    AND (issued_at IS NULL OR (due_on IS NOT NULL AND snapshot IS NOT NULL AND issued_by IS NOT NULL))),
  ADD CONSTRAINT invoices_void_check CHECK (
    (document_status = 'void') = (voided_at IS NOT NULL)
    AND num_nonnulls(voided_at, voided_by, void_reason) IN (0,3)),
  ADD CONSTRAINT invoices_quotation_fk FOREIGN KEY (tenant_id,customer_id,quotation_id)
    REFERENCES quotations(tenant_id,customer_id,id),
  ADD CONSTRAINT invoices_created_by_fk FOREIGN KEY (tenant_id,created_by) REFERENCES users(tenant_id,id),
  ADD CONSTRAINT invoices_issued_by_fk FOREIGN KEY (tenant_id,issued_by) REFERENCES users(tenant_id,id),
  ADD CONSTRAINT invoices_voided_by_fk FOREIGN KEY (tenant_id,voided_by) REFERENCES users(tenant_id,id);
CREATE UNIQUE INDEX one_invoice_per_quotation ON invoices (tenant_id, quotation_id)
  WHERE quotation_id IS NOT NULL AND document_status IN ('draft','issued');
CREATE INDEX invoices_list_idx ON invoices (tenant_id, created_at DESC, id);
CREATE INDEX invoices_due_idx ON invoices (tenant_id, due_on) WHERE document_status = 'issued';

CREATE TABLE invoice_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  invoice_id uuid NOT NULL,
  line_number int NOT NULL CHECK (line_number > 0),
  description text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 1000),
  item_id uuid,
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),
  unit_price numeric(14,3) NOT NULL CHECK (unit_price >= 0),
  discount_amount numeric(14,3) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  tax_rate_id uuid,
  tax_name text,
  tax_rate_percent numeric(7,4) NOT NULL DEFAULT 0 CHECK (tax_rate_percent >= 0),
  net_amount numeric(14,3) NOT NULL,
  tax_amount numeric(14,3) NOT NULL,
  gross_amount numeric(14,3) NOT NULL,
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,invoice_id,line_number),
  UNIQUE (tenant_id,invoice_id,id),
  CHECK (discount_amount <= quantity * unit_price),
  CHECK (gross_amount = net_amount + tax_amount),
  FOREIGN KEY (tenant_id,invoice_id) REFERENCES invoices(tenant_id,id),
  FOREIGN KEY (tenant_id,item_id) REFERENCES items(tenant_id,id),
  FOREIGN KEY (tenant_id,tax_rate_id) REFERENCES tax_rates(tenant_id,id));

-- One row for each part of a line's rate, for tax totals by name and rate.
CREATE TABLE invoice_line_taxes (
  tenant_id uuid NOT NULL REFERENCES tenants,
  invoice_id uuid NOT NULL,
  line_id uuid NOT NULL,
  position int NOT NULL CHECK (position > 0),
  name text NOT NULL,
  rate_percent numeric(7,4) NOT NULL CHECK (rate_percent >= 0),
  amount numeric(14,3) NOT NULL,
  PRIMARY KEY (tenant_id,line_id,position),
  FOREIGN KEY (tenant_id,invoice_id,line_id) REFERENCES invoice_lines(tenant_id,invoice_id,id));

ALTER TABLE payments
  ADD COLUMN number bigint,
  ADD COLUMN payment_reference text CHECK (length(payment_reference) <= 200),
  ADD COLUMN provider text CHECK (provider ~ '^[a-z0-9_-]{1,40}$'),
  ADD COLUMN provider_payment_id text CHECK (length(provider_payment_id) BETWEEN 1 AND 200),
  ADD COLUMN received_by uuid,  -- NULL when a provider reported it
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT payments_method_check
    CHECK (method IN ('cash','bank_transfer','card','cheque','online','other')),
  -- Without a provider the unique key below would let the same reference in twice (G-26).
  ADD CONSTRAINT payments_provider_pair_check CHECK ((provider IS NULL) = (provider_payment_id IS NULL)),
  ADD CONSTRAINT payments_invoice_uq UNIQUE (tenant_id,invoice_id,id),
  ADD CONSTRAINT payments_received_by_fk FOREIGN KEY (tenant_id,received_by) REFERENCES users(tenant_id,id);
CREATE UNIQUE INDEX payments_provider_payment_uq ON payments (tenant_id, provider, provider_payment_id)
  WHERE provider_payment_id IS NOT NULL;
CREATE UNIQUE INDEX payments_number_uq ON payments (tenant_id, number);
CREATE INDEX payments_paid_at_idx ON payments (tenant_id, paid_at);

CREATE TABLE credit_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  number bigint NOT NULL,
  invoice_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  currency char(3) NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
  subtotal numeric(14,3) NOT NULL CHECK (subtotal >= 0),
  tax numeric(14,3) NOT NULL CHECK (tax >= 0),
  rounding_adjustment numeric(14,3) NOT NULL DEFAULT 0,
  total numeric(14,3) NOT NULL CHECK (total > 0),
  issued_by uuid NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,number),
  UNIQUE (tenant_id,invoice_id,id),
  CHECK (total = subtotal + tax + rounding_adjustment),
  FOREIGN KEY (tenant_id,customer_id,invoice_id) REFERENCES invoices(tenant_id,customer_id,id),
  FOREIGN KEY (tenant_id,issued_by) REFERENCES users(tenant_id,id));
CREATE INDEX credit_notes_issued_idx ON credit_notes (tenant_id, issued_at);

CREATE TABLE credit_note_lines (
  tenant_id uuid NOT NULL REFERENCES tenants,
  credit_note_id uuid NOT NULL,
  invoice_id uuid NOT NULL,
  invoice_line_id uuid NOT NULL,
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),
  net_amount numeric(14,3) NOT NULL CHECK (net_amount >= 0),
  tax_amount numeric(14,3) NOT NULL CHECK (tax_amount >= 0),
  gross_amount numeric(14,3) NOT NULL,
  taxes jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(taxes) = 'array'),
  PRIMARY KEY (tenant_id,credit_note_id,invoice_line_id),
  CHECK (gross_amount = net_amount + tax_amount),
  FOREIGN KEY (tenant_id,invoice_id,credit_note_id) REFERENCES credit_notes(tenant_id,invoice_id,id),
  FOREIGN KEY (tenant_id,invoice_id,invoice_line_id) REFERENCES invoice_lines(tenant_id,invoice_id,id));
CREATE INDEX credit_note_lines_line_idx ON credit_note_lines (tenant_id, invoice_line_id);

CREATE TABLE refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  number bigint NOT NULL,
  invoice_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  amount numeric(14,3) NOT NULL CHECK (amount > 0),
  method text NOT NULL CHECK (method IN ('cash','bank_transfer','card','cheque','online','other')),
  reference text CHECK (length(reference) <= 200),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
  refunded_by uuid NOT NULL,
  refunded_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,number),
  FOREIGN KEY (tenant_id,invoice_id,payment_id) REFERENCES payments(tenant_id,invoice_id,id),
  FOREIGN KEY (tenant_id,refunded_by) REFERENCES users(tenant_id,id));
CREATE INDEX refunds_payment_idx ON refunds (tenant_id, payment_id);
CREATE INDEX refunds_invoice_idx ON refunds (tenant_id, invoice_id);

-- What a payment provider reported, once per event, whatever came of it. No provider is chosen
-- yet and no route writes here (PO-09).
CREATE TABLE payment_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  provider text NOT NULL CHECK (provider ~ '^[a-z0-9_-]{1,40}$'),
  event_key text NOT NULL CHECK (length(event_key) BETWEEN 1 AND 200),
  provider_payment_id text NOT NULL,
  invoice_id uuid,
  amount numeric(14,3) NOT NULL,
  currency char(3) NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('recorded','duplicate','needs_review')),
  detail text,
  payment_id uuid,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,provider,event_key),
  FOREIGN KEY (tenant_id,invoice_id) REFERENCES invoices(tenant_id,id),
  FOREIGN KEY (tenant_id,payment_id) REFERENCES payments(tenant_id,id));

CREATE FUNCTION protect_invoice() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s record;
  part_tax numeric;
  void_columns constant text[] := ARRAY['document_status','voided_at','voided_by','void_reason','version','updated_at'];
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Issuing is always a step of its own, so the sums are always checked.
    IF NEW.document_status <> 'draft' THEN
      RAISE EXCEPTION 'an invoice starts as a draft' USING ERRCODE = 'CF003';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.document_status = 'draft' THEN
    IF NEW.document_status = 'void' THEN
      RAISE EXCEPTION 'a draft is discarded, not voided' USING ERRCODE = 'CF003';
    END IF;
    IF NEW.document_status = 'issued' THEN
      SELECT count(*) AS n, coalesce(sum(net_amount),0) AS net, coalesce(sum(tax_amount),0) AS tax INTO s
        FROM public.invoice_lines WHERE tenant_id = NEW.tenant_id AND invoice_id = NEW.id;
      SELECT coalesce(sum(amount),0) INTO part_tax
        FROM public.invoice_line_taxes WHERE tenant_id = NEW.tenant_id AND invoice_id = NEW.id;
      IF s.n = 0 OR s.net <> NEW.subtotal OR s.tax <> NEW.tax OR part_tax <> NEW.tax THEN
        RAISE EXCEPTION 'the invoice does not add up' USING ERRCODE = 'CF004';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.document_status = 'issued' AND NEW.document_status = 'void'
     AND to_jsonb(NEW) - void_columns = to_jsonb(OLD) - void_columns
     AND NOT EXISTS (SELECT 1 FROM public.payments p WHERE p.tenant_id = OLD.tenant_id AND p.invoice_id = OLD.id)
     AND NOT EXISTS (SELECT 1 FROM public.credit_notes c WHERE c.tenant_id = OLD.tenant_id AND c.invoice_id = OLD.id) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'an issued invoice cannot be changed' USING ERRCODE = 'CF003';
END $$;
CREATE TRIGGER protect BEFORE INSERT OR UPDATE ON invoices
  FOR EACH ROW EXECUTE FUNCTION protect_invoice();

CREATE FUNCTION protect_invoice_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE l record;
BEGIN
  IF TG_OP = 'DELETE' THEN l := OLD; ELSE l := NEW; END IF;
  IF EXISTS (SELECT 1 FROM public.invoices i WHERE i.tenant_id = l.tenant_id AND i.id = l.invoice_id
             AND i.document_status <> 'draft') THEN
    RAISE EXCEPTION 'an issued invoice cannot be changed' USING ERRCODE = 'CF003';
  END IF;
  RETURN l;
END $$;
CREATE TRIGGER protect BEFORE INSERT OR UPDATE OR DELETE ON invoice_lines
  FOR EACH ROW EXECUTE FUNCTION protect_invoice_line();
CREATE TRIGGER protect BEFORE INSERT OR UPDATE OR DELETE ON invoice_line_taxes
  FOR EACH ROW EXECUTE FUNCTION protect_invoice_line();

-- The last word on money: whatever a service got wrong, an invoice is never paid, credited or
-- refunded beyond what it allows. The invoice's row lock puts parallel requests in line.
CREATE FUNCTION check_invoice_settlement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE inv record; paid numeric; refunded numeric; credited numeric;
BEGIN
  SELECT i.total, i.document_status INTO inv FROM public.invoices i
    WHERE i.tenant_id = NEW.tenant_id AND i.id = NEW.invoice_id FOR UPDATE;
  IF inv.document_status IS DISTINCT FROM 'issued' THEN
    RAISE EXCEPTION 'only an issued invoice can be settled' USING ERRCODE = 'CF003';
  END IF;
  SELECT coalesce(sum(p.amount),0) INTO paid FROM public.payments p
    WHERE p.tenant_id = NEW.tenant_id AND p.invoice_id = NEW.invoice_id;
  SELECT coalesce(sum(r.amount),0) INTO refunded FROM public.refunds r
    WHERE r.tenant_id = NEW.tenant_id AND r.invoice_id = NEW.invoice_id;
  SELECT coalesce(sum(c.total),0) INTO credited FROM public.credit_notes c
    WHERE c.tenant_id = NEW.tenant_id AND c.invoice_id = NEW.invoice_id;
  IF credited > inv.total THEN
    RAISE EXCEPTION 'more than was invoiced' USING ERRCODE = 'CF005';
  END IF;
  IF TG_TABLE_NAME = 'payments' AND paid - refunded + credited > inv.total THEN
    RAISE EXCEPTION 'more than is owed' USING ERRCODE = 'CF002';
  END IF;
  IF TG_TABLE_NAME = 'refunds' THEN
    IF (SELECT sum(r.amount) FROM public.refunds r
          WHERE r.tenant_id = NEW.tenant_id AND r.payment_id = NEW.payment_id)
       > (SELECT p.amount FROM public.payments p
          WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.payment_id) THEN
      RAISE EXCEPTION 'more than was paid' USING ERRCODE = 'CF006';
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER settlement AFTER INSERT ON payments
  FOR EACH ROW EXECUTE FUNCTION check_invoice_settlement();
CREATE TRIGGER settlement AFTER INSERT ON refunds
  FOR EACH ROW EXECUTE FUNCTION check_invoice_settlement();
CREATE TRIGGER settlement AFTER INSERT ON credit_notes
  FOR EACH ROW EXECUTE FUNCTION check_invoice_settlement();

-- Checked at commit, once the lines are in: they add up to the note, and no line of the invoice
-- is credited for more than it was.
CREATE FUNCTION check_credit_note() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s record;
BEGIN
  SELECT count(*) AS n, coalesce(sum(net_amount),0) AS net, coalesce(sum(tax_amount),0) AS tax INTO s
    FROM public.credit_note_lines WHERE tenant_id = NEW.tenant_id AND credit_note_id = NEW.id;
  IF s.n = 0 OR s.net <> NEW.subtotal OR s.tax <> NEW.tax THEN
    RAISE EXCEPTION 'the credit note does not add up' USING ERRCODE = 'CF004';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.invoice_lines l
    JOIN public.credit_note_lines c ON c.tenant_id = l.tenant_id AND c.invoice_line_id = l.id
    WHERE l.tenant_id = NEW.tenant_id AND l.invoice_id = NEW.invoice_id
    GROUP BY l.id, l.quantity, l.net_amount, l.tax_amount
    HAVING sum(c.quantity) > l.quantity OR sum(c.net_amount) > l.net_amount OR sum(c.tax_amount) > l.tax_amount) THEN
    RAISE EXCEPTION 'more than was invoiced' USING ERRCODE = 'CF005';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER adds_up AFTER INSERT ON credit_notes
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_credit_note();

CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON payments
  FOR EACH ROW EXECUTE FUNCTION reject_append_only();
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON refunds
  FOR EACH ROW EXECUTE FUNCTION reject_append_only();
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON credit_notes
  FOR EACH ROW EXECUTE FUNCTION reject_append_only();
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON credit_note_lines
  FOR EACH ROW EXECUTE FUNCTION reject_append_only();
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON payment_events
  FOR EACH ROW EXECUTE FUNCTION reject_append_only();

-- The one place where paid, balance and state are defined. Screens, the portal, reminders and
-- reports all read it. It runs with the caller's rights, so row-level security applies.
CREATE VIEW invoice_settlement WITH (security_invoker=true) AS
SELECT x.*,
  CASE WHEN x.document_status IN ('draft','discarded','void') THEN x.document_status
       WHEN x.credited >= x.total AND x.credited > 0 THEN 'credited'
       WHEN x.balance <= 0 THEN 'paid'
       WHEN x.due_on < x.today THEN 'overdue'
       WHEN x.paid - x.refunded + x.credited > 0 THEN 'part_paid'
       ELSE 'unpaid' END AS state
FROM (
  SELECT i.tenant_id, i.id AS invoice_id, i.customer_id, i.document_status, i.due_on, i.total,
    p.amount AS paid, r.amount AS refunded, c.amount AS credited,
    (CASE WHEN i.document_status = 'issued' THEN i.total - c.amount - p.amount + r.amount ELSE 0 END)::numeric(14,3) AS balance,
    (now() AT TIME ZONE t.timezone)::date AS today
  FROM invoices i
  JOIN tenants t ON t.id = i.tenant_id
  CROSS JOIN LATERAL (SELECT coalesce(sum(amount),0)::numeric(14,3) AS amount FROM payments
    WHERE tenant_id = i.tenant_id AND invoice_id = i.id) p
  CROSS JOIN LATERAL (SELECT coalesce(sum(amount),0)::numeric(14,3) AS amount FROM refunds
    WHERE tenant_id = i.tenant_id AND invoice_id = i.id) r
  CROSS JOIN LATERAL (SELECT coalesce(sum(total),0)::numeric(14,3) AS amount FROM credit_notes
    WHERE tenant_id = i.tenant_id AND invoice_id = i.id) c
) x;

------------------------------------------------------------------------------------------------
-- Shared triggers, grants and policies
------------------------------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['items','stock_locations','purchase_orders','contracts','quotations','invoices'] LOOP
    EXECUTE format('CREATE TRIGGER set_updated_at BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t);
    EXECUTE format('CREATE TRIGGER version BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION bump_version()', t);
  END LOOP;
END $$;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON stock_reservations
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

GRANT SELECT, INSERT, UPDATE ON items, stock_locations, purchase_orders, purchase_order_lines,
  stock_reservations, stock_use_holds, contracts, contract_visits, quotations, quotation_revisions, invoices TO cf_api;
GRANT SELECT, INSERT, DELETE ON contract_assets, quotation_lines, invoice_lines, invoice_line_taxes TO cf_api;
GRANT SELECT, INSERT ON tax_rate_components, stock_movements, goods_receipts, goods_receipt_lines,
  payments, credit_notes, credit_note_lines, refunds, payment_events TO cf_api;
GRANT SELECT ON stock_balances, invoice_settlement TO cf_api;

SELECT apply_tenant_rls();

-- The second layer between the customers of one company (see 011).
DO $$
DECLARE
  unset constant text := $u$nullif(current_setting('app.customer_id', true), '') IS NULL$u$;
  me constant text := $m$nullif(current_setting('app.customer_id', true), '')::uuid$m$;
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['contracts','contract_assets','contract_visits','quotations','credit_notes'] LOOP
    EXECUTE format('CREATE POLICY portal_customer ON %I AS RESTRICTIVE USING (%s OR customer_id = %s)', t, unset, me);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['quotation_revisions','quotation_lines'] LOOP
    EXECUTE format('CREATE POLICY portal_customer ON %I AS RESTRICTIVE
      USING (%s OR quotation_id IN (SELECT q.id FROM quotations q))', t, unset);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['invoice_lines','invoice_line_taxes','credit_note_lines','refunds'] LOOP
    EXECUTE format('CREATE POLICY portal_customer ON %I AS RESTRICTIVE
      USING (%s OR invoice_id IN (SELECT i.id FROM invoices i))', t, unset);
  END LOOP;
  -- Stock, purchasing and provider events are never the customer's business.
  FOREACH t IN ARRAY ARRAY['items','stock_locations','stock_balances','stock_movements','stock_reservations','stock_use_holds',
    'purchase_orders','purchase_order_lines','goods_receipts','goods_receipt_lines','payment_events'] LOOP
    EXECUTE format('CREATE POLICY portal_customer ON %I AS RESTRICTIVE USING (%s)', t, unset);
  END LOOP;
END $$;

-- docs/RBAC_MATRIX.md: decided by the product owner on 2026-12-22 (PO-17). Voiding, crediting and
-- refunding stay with administrators.
INSERT INTO role_permissions (role, permission, scope) VALUES ('accounts','invoice.issue','all');
