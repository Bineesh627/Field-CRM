import type { ColumnType, Generated } from 'kysely';

type Timestamp = ColumnType<Date, Date | string, Date | string>;
type CreatedAt = ColumnType<Date, Date | string | undefined, Date | string>;
/** numeric and bigint arrive as strings so no precision is lost. */
type Decimal = ColumnType<string, string | number, string | number>;
type Json = ColumnType<unknown, string, string>;

export interface Schema {
  tenants: {
    id: Generated<string>;
    slug: string;
    name: string;
    currency: string;
    currency_decimals: Generated<number>;
    price_includes_tax: Generated<boolean>;
    rounding_mode: Generated<'half_up' | 'half_even'>;
    rounding_level: Generated<'line' | 'document'>;
    cash_increment: Generated<string>;
    currency_display: Generated<'code' | 'symbol'>;
    timezone: string;
    locale: Generated<string>;
    created_at: CreatedAt;
    updated_at: CreatedAt;
  };
  tax_rates: {
    id: Generated<string>;
    tenant_id: string;
    name: string;
    rate_percent: Decimal;
    is_default: Generated<boolean>;
    active: Generated<boolean>;
    created_at: CreatedAt;
  };
  users: {
    id: Generated<string>;
    tenant_id: string;
    name: string;
    email: string | null;
    phone: string | null;
    password_hash: string | null;
    email_verified_at: Timestamp | null;
    active: Generated<boolean>;
    created_at: CreatedAt;
  };
  user_roles: { tenant_id: string; user_id: string; role: string };
  tenant_role_labels: {
    tenant_id: string;
    role: string;
    locale: Generated<string>;
    label: string;
  };
  role_permissions: { role: string; permission: string; scope: 'all' | 'assigned' | 'own' };
  sessions: {
    id: Generated<string>;
    tenant_id: string;
    user_id: string;
    family_id: string;
    refresh_hash: string;
    expires_at: Timestamp;
    family_expires_at: Timestamp;
    replaced_by: string | null;
    revoked_at: Timestamp | null;
    revoked_reason: 'rotated' | 'logout' | 'reuse' | 'deactivated' | 'password_reset' | null;
    user_agent: string | null;
    ip_address: string | null;
    created_at: CreatedAt;
  };
  auth_tokens: {
    id: Generated<string>;
    tenant_id: string;
    user_id: string;
    kind: 'password_reset' | 'invitation';
    token_hash: string;
    expires_at: Timestamp;
    used_at: Timestamp | null;
    created_at: CreatedAt;
  };
  audit_log: {
    id: Generated<string>;
    tenant_id: string;
    at: CreatedAt;
    user_id: string | null;
    actor_type: 'user' | 'customer' | 'system';
    action: string;
    entity: string;
    entity_id: string | null;
    changes: Json | null;
    request_id: string | null;
    source: string | null;
    ip_address: string | null;
    user_agent: string | null;
  };
  idempotency_keys: {
    tenant_id: string;
    principal_id: string;
    principal_type: Generated<'staff' | 'customer' | 'system' | 'integration'>;
    key: string;
    request_hash: string;
    response_status: number | null;
    response_body: Json | null;
    created_at: CreatedAt;
  };
  number_sequences: { tenant_id: string; kind: string; last: Decimal };
  outbox: {
    id: Generated<string>;
    tenant_id: string;
    topic: string;
    payload: Json;
    created_at: CreatedAt;
    published_at: Timestamp | null;
  };
  workflows: { id: Generated<string>; tenant_id: string; name: string };
  workflow_statuses: {
    id: Generated<string>;
    tenant_id: string;
    workflow_id: string;
    label: string;
    position: number;
    category: string;
  };
  form_templates: {
    id: Generated<string>;
    tenant_id: string;
    name: string;
    version: Generated<number>;
    fields: Json;
  };
  job_types: {
    id: Generated<string>;
    tenant_id: string;
    name: string;
    workflow_id: string;
    form_template_id: string | null;
  };
}
