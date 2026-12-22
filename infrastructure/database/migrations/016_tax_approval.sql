-- Up Migration
-- The second condition of the conditional acceptance of Phase 6 (2026-12-23): no invoice with tax is
-- issued before an accountant has approved the company's tax configuration. Not part of the
-- architecture's groups. See docs/PHASE7_COMPLETION_PLAN.md, step 1.
--
-- This records an approval and what it was given for. It does not check the approval, the accountant or
-- the rates, and claims no compliance with any country's rules (PO-01).
--
-- Every company starts locked, also those that exist already. Invoices that are issued stay as they are.
-- Rollback: not supported. Recover by restoring a backup.

-- What an accountant approves: everything that decides how much tax an invoice shows and what it
-- is called. A rate without parts counts as its own single part, as it does when it is worked out.
CREATE FUNCTION tax_configuration(p_tenant uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'currency', t.currency, 'currencyDecimals', t.currency_decimals, 'priceIncludesTax', t.price_includes_tax,
    'roundingMode', t.rounding_mode, 'roundingLevel', t.rounding_level, 'cashIncrement', t.cash_increment,
    'rates', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name, 'percent', r.rate_percent, 'parts',
        coalesce((SELECT jsonb_agg(jsonb_build_object('name', c.name, 'percent', c.rate_percent) ORDER BY c.position)
          FROM public.tax_rate_components c WHERE c.tenant_id = r.tenant_id AND c.tax_rate_id = r.id),
          jsonb_build_array(jsonb_build_object('name', r.name, 'percent', r.rate_percent)))) ORDER BY r.id), '[]')
      FROM public.tax_rates r WHERE r.tenant_id = t.id AND r.active))
  FROM public.tenants t WHERE t.id = p_tenant
$$;

-- Approvals and withdrawals, never changed. The newest one counts.
CREATE TABLE tax_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  tenant_id uuid NOT NULL REFERENCES tenants,
  decision text NOT NULL CHECK (decision IN ('approved','withdrawn')),
  accountant_name text CHECK (length(btrim(accountant_name)) BETWEEN 1 AND 200),
  country char(2) CHECK (country ~ '^[A-Z]{2}$'),
  approved_on date,
  note text CHECK (length(note) <= 1000),
  configuration jsonb NOT NULL,  -- filled in by the trigger below
  recorded_by uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  CHECK (num_nonnulls(accountant_name, country, approved_on) = CASE decision WHEN 'approved' THEN 3 ELSE 0 END),
  FOREIGN KEY (tenant_id,recorded_by) REFERENCES users(tenant_id,id));
CREATE INDEX tax_approvals_newest_idx ON tax_approvals (tenant_id, seq DESC);

-- The database writes down what is approved, so a record cannot claim something else.
CREATE FUNCTION fill_tax_approval() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.configuration := coalesce(public.tax_configuration(NEW.tenant_id), '{}');
  NEW.recorded_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER fill BEFORE INSERT ON tax_approvals FOR EACH ROW EXECUTE FUNCTION fill_tax_approval();
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON tax_approvals FOR EACH ROW EXECUTE FUNCTION reject_append_only();

-- The one place where it is decided. The approval ends by itself with any change to what it was given
-- for, whichever screen, import or statement made it.
CREATE FUNCTION tax_invoicing_state(p_tenant uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce((
    SELECT CASE WHEN a.decision = 'withdrawn' THEN 'withdrawn'
                WHEN a.configuration IS DISTINCT FROM public.tax_configuration(p_tenant) THEN 'changed' ELSE 'open' END
    FROM public.tax_approvals a WHERE a.tenant_id = p_tenant ORDER BY a.seq DESC LIMIT 1), 'never_approved')
$$;

CREATE FUNCTION enforce_tax_lock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- A rate of zero is a statement about tax too, so the rate counts and not only the amount.
  IF NEW.tax = 0 AND NOT EXISTS (
    SELECT 1 FROM public.invoice_lines l WHERE l.tenant_id = NEW.tenant_id AND l.invoice_id = NEW.id
      AND (l.tax_rate_id IS NOT NULL OR l.tax_rate_percent <> 0 OR l.tax_amount <> 0)) THEN
    RETURN NEW;
  END IF;
  IF public.tax_invoicing_state(NEW.tenant_id) <> 'open' THEN
    RAISE EXCEPTION 'the tax configuration is not approved' USING ERRCODE = 'CF007';
  END IF;
  -- A draft keeps the rates it was written with. They have to be the approved ones.
  IF EXISTS (
    SELECT 1 FROM public.invoice_lines l
    LEFT JOIN LATERAL (
      SELECT r FROM jsonb_array_elements(public.tax_configuration(NEW.tenant_id) -> 'rates') r WHERE r ->> 'id' = l.tax_rate_id::text) approved ON true
    WHERE l.tenant_id = NEW.tenant_id AND l.invoice_id = NEW.id
      AND (l.tax_rate_id IS NOT NULL OR l.tax_rate_percent <> 0 OR l.tax_amount <> 0)
      AND (approved.r IS NULL OR approved.r ->> 'name' IS DISTINCT FROM l.tax_name OR (approved.r ->> 'percent')::numeric <> l.tax_rate_percent
        OR approved.r -> 'parts' IS DISTINCT FROM (
          SELECT jsonb_agg(jsonb_build_object('name', x.name, 'percent', x.rate_percent) ORDER BY x.position)
          FROM public.invoice_line_taxes x WHERE x.tenant_id = l.tenant_id AND x.line_id = l.id))) THEN
    RAISE EXCEPTION 'the draft was written with other tax rates' USING ERRCODE = 'CF008';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tax_lock BEFORE UPDATE ON invoices FOR EACH ROW
  WHEN (OLD.document_status = 'draft' AND NEW.document_status = 'issued') EXECUTE FUNCTION enforce_tax_lock();

GRANT SELECT, INSERT ON tax_approvals TO cf_api;
REVOKE ALL ON FUNCTION tax_configuration(uuid), tax_invoicing_state(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tax_configuration(uuid), tax_invoicing_state(uuid) TO cf_api;

SELECT apply_tenant_rls();
-- Who a company's accountant is does not concern its customers.
CREATE POLICY portal_customer ON tax_approvals AS RESTRICTIVE
  USING (nullif(current_setting('app.customer_id', true), '') IS NULL);
