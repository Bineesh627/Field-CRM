-- Up Migration
-- Architecture group 002: tenants (currency and tax settings) and tax rates.
-- Rollback: not supported. Recover by restoring a backup.

CREATE TABLE tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug citext NOT NULL UNIQUE CHECK (slug::text ~ '^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$'),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  currency_decimals smallint NOT NULL DEFAULT 2 CHECK (currency_decimals BETWEEN 0 AND 3),
  price_includes_tax boolean NOT NULL DEFAULT false,
  rounding_mode text NOT NULL DEFAULT 'half_up' CHECK (rounding_mode IN ('half_up','half_even')),
  rounding_level text NOT NULL DEFAULT 'line' CHECK (rounding_level IN ('line','document')),
  cash_increment numeric(14,3) NOT NULL DEFAULT 0 CHECK (cash_increment >= 0),
  currency_display text NOT NULL DEFAULT 'code' CHECK (currency_display IN ('code','symbol')),
  timezone text NOT NULL,
  locale text NOT NULL DEFAULT 'en',
  branding jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE tax_rates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  rate_percent numeric(7,4) NOT NULL CHECK (rate_percent >= 0),
  is_default boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id));
CREATE UNIQUE INDEX one_default_tax ON tax_rates (tenant_id) WHERE is_default AND active;

CREATE TRIGGER set_updated_at BEFORE UPDATE ON tenants
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER set_updated_at BEFORE UPDATE ON tax_rates
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY own_tenant ON tenants
  USING (id = nullif(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (id = nullif(current_setting('app.tenant_id',true),'')::uuid);

-- No insert or delete (signup only), and the slug cannot be changed.
GRANT SELECT ON tenants TO cf_api;
GRANT UPDATE (name, currency, currency_decimals, price_includes_tax, rounding_mode,
  rounding_level, cash_increment, currency_display, timezone, locale, branding, updated_at)
  ON tenants TO cf_api;
GRANT SELECT, INSERT, UPDATE ON tax_rates TO cf_api;

SELECT apply_tenant_rls();
