import type { ClientBase } from 'pg';

/** The only tables allowed to have no tenant_id. */
export const GLOBAL_TABLES = new Set(['tenants', 'role_permissions', 'pgmigrations']);

export const RUNTIME_ROLES = [
  'cf_api',
  'cf_ai',
  'cf_worker',
  'cf_provisioner',
  'cf_eraser',
  'cf_api_login',
  'cf_worker_login',
  'cf_ai_login',
];

const PRIVILEGES = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'] as const;

/** Exact table privileges of cf_api. S=select I=insert U=update D=delete. */
export const EXPECTED_API_GRANTS: Record<string, string> = {
  tenants: 'S', // UPDATE is granted per column
  tax_rates: 'SIU',
  users: 'SIU',
  user_roles: 'SID',
  tenant_role_labels: 'SIUD',
  role_permissions: 'S',
  sessions: 'SIUD',
  auth_tokens: 'SIUD',
  audit_log: 'SI',
  idempotency_keys: 'SIUD',
  number_sequences: 'SIU',
  outbox: 'SIUD',
  workflows: 'SIU',
  workflow_statuses: 'SIU',
  form_templates: 'SI',
  job_types: 'SIU',
  customers: 'SIU',
  customer_contacts: 'SIU',
  customer_locations: 'SIU',
  assets: 'SIU',
  leads: 'SIU',
  lead_activities: 'SI',
  import_jobs: 'SIU',
  import_row_results: 'SI',
  workflow_transitions: 'SIU',
  jobs: 'SIU',
  job_assignments: 'SIU',
  job_events: 'SI',
  job_form_responses: 'SIU',
  attachments: 'SIU',
  extra_work: 'SIU',
  staff_shifts: 'SIU',
  staff_leave: 'SIU',
  staff_attendance: 'SIU',
  user_devices: 'SIU',
  job_readings: 'SI',
  job_surveys: 'SI',
  sync_reviews: 'SIU',
  sync_review_files: 'SIU',
  portal_links: 'SIU',
  portal_sessions: 'SIUD',
  invoices: 'SIU',
  payments: 'SI',
  service_tickets: 'SIU',
  job_feedback: 'SI',
  tax_rate_components: 'SI',
  items: 'SIU',
  stock_locations: 'SIU',
  stock_balances: 'S', // written only by the triggers on movements and reservations
  stock_movements: 'SI',
  stock_reservations: 'SIU',
  stock_use_holds: 'SIU',
  purchase_orders: 'SIU',
  purchase_order_lines: 'SIU',
  goods_receipts: 'SI',
  goods_receipt_lines: 'SI',
  contracts: 'SIU',
  contract_assets: 'SID',
  contract_visits: 'SIU',
  quotations: 'SIU',
  quotation_revisions: 'SIU',
  quotation_lines: 'SID',
  invoice_lines: 'SID',
  invoice_line_taxes: 'SID',
  credit_notes: 'SI',
  credit_note_lines: 'SI',
  refunds: 'SI',
  payment_events: 'SI',
  sla_policies: 'SIU',
  business_hours: 'SID',
  holidays: 'SID',
  sla_escalation_rules: 'SIU',
  job_sla_instances: 'SIU',
  sla_escalations: 'SI',
  payment_reminder_rules: 'SID',
  invoice_reminders: 'SI',
  export_jobs: 'SIU',
  tax_approvals: 'SI',
  whatsapp_channels: 'SIU',
  whatsapp_contacts: 'SIU',
  whatsapp_consents: 'SI',
  message_templates: 'SIU',
  webhook_events: 'SIUD',
  messages: 'SIU',
  bot_sessions: 'SIUD',
  ai_settings: 'SIU',
  ai_runs: 'SIU',
  ai_suggestions: 'SIU',
  // Closing a hold or a request, and ticking off a file, are granted per column.
  customer_holds: 'SI',
  erasure_requests: 'SI',
  erasure_files: 'S',
  pgmigrations: '',
};

/**
 * Everything the AI login may read, column by column (SEC-42). Names, phone numbers, emails and
 * addresses are left out on purpose. Besides this it may insert suggestions, and nothing else.
 */
export const EXPECTED_AI_COLUMNS: Record<string, string[]> = {
  tenants: ['id', 'timezone', 'locale'],
  ai_settings: ['tenant_id', 'enabled'],
  leads: ['tenant_id', 'id', 'service', 'notes', 'source', 'status', 'next_follow_up_at', 'version', 'created_at'],
  lead_activities: ['tenant_id', 'id', 'lead_id', 'activity_type', 'details', 'occurred_at'],
  customers: ['tenant_id', 'id', 'version', 'created_at', 'archived_at'],
  jobs: [
    'tenant_id', 'id', 'number', 'customer_id', 'asset_id', 'job_type_id', 'status_id', 'description', 'priority', 'starts_at',
    'ends_at', 'exception', 'exception_reason', 'actual_started_at', 'actual_completed_at', 'cancelled_at', 'version', 'created_at',
  ],
  job_events: ['tenant_id', 'id', 'job_id', 'kind', 'data', 'occurred_at'],
  job_types: ['tenant_id', 'id', 'name'],
  workflow_statuses: ['tenant_id', 'id', 'label', 'category'],
  assets: ['tenant_id', 'id', 'customer_id', 'name', 'installed_on', 'archived_at'],
  contracts: ['tenant_id', 'id', 'customer_id', 'starts_on', 'ends_on', 'visits_total'],
  messages: ['tenant_id', 'id', 'customer_id', 'direction', 'kind', 'body', 'throttled', 'at'],
  job_sla_instances: ['tenant_id', 'job_id', 'status', 'response_breached_at', 'resolution_breached_at'],
};

/**
 * Everything the erasing role may change, column by column (migration 018). It holds texts, the marks
 * that say they are gone, and no amount, number, tax or date of the books.
 */
export const EXPECTED_ERASER_COLUMNS: Record<string, string[]> = {
  customers: ['name', 'phone', 'email', 'address', 'lat', 'lng', 'notes', 'archived_at', 'erased_at'],
  customer_contacts: ['name', 'title', 'phone', 'email'],
  customer_locations: ['label', 'address', 'lat', 'lng'],
  customer_holds: ['reason'],
  assets: ['code', 'name', 'attributes'],
  leads: ['name', 'phone', 'email', 'service', 'notes', 'source', 'conversion_source', 'lost_reason', 'status', 'next_follow_up_at'],
  lead_activities: ['details'],
  jobs: ['description', 'exception_reason', 'cancellation_reason'],
  job_events: ['data'],
  job_form_responses: ['answers'],
  attachments: ['signer_name', 'signed_scope', 'superseded_at'],
  extra_work: ['description', 'decision_note', 'status', 'decided_at'],
  job_readings: ['name', 'unit'],
  job_surveys: ['comment'],
  job_feedback: ['comment'],
  sync_reviews: ['operations', 'resolution_note', 'outcome'],
  sync_review_files: ['signer_name', 'signed_scope'],
  service_tickets: ['subject', 'description', 'resolution_summary', 'status', 'closed_at'],
  contracts: ['name', 'notes', 'cancellation_reason'],
  quotation_revisions: ['notes', 'decision_note'],
  quotation_lines: ['description'],
  invoice_lines: ['description'],
  invoices: ['notes', 'void_reason', 'snapshot'],
  payments: ['payment_reference'],
  payment_events: ['detail'],
  refunds: ['reference', 'reason'],
  credit_notes: ['reason'],
  invoice_reminders: ['sent_to'],
  stock_movements: ['note'],
  stock_use_holds: ['note'],
  whatsapp_contacts: ['phone', 'provider_user_id', 'profile_name', 'needs_person_at'],
  whatsapp_consents: ['phone', 'provider_user_id', 'wording', 'note'],
  messages: ['body', 'parameters', 'provider_id', 'error', 'error_code', 'status', 'next_attempt_at', 'failed_at'],
  ai_runs: ['instructions'],
  ai_suggestions: ['payload', 'source_refs', 'review_note', 'result', 'status', 'texts_removed_at'],
  export_jobs: ['status', 'content'],
  idempotency_keys: ['response_body'],
  audit_log: ['changes', 'ip_address', 'user_agent'],
  erasure_requests: ['status', 'erased_at'],
};
const ERASER_DELETES = ['bot_sessions', 'portal_links', 'portal_sessions', 'webhook_events'];
const ERASER_INSERTS = ['erasure_files', 'whatsapp_consents'];

interface TableRow {
  name: string;
  kind: string;
  rls: boolean;
  forced: boolean;
  has_tenant: boolean;
  names_customer: boolean;
  options: string[] | null;
}

/** Tables that reach a customer without a customer_id or job_id column of their own. */
const ALSO_CUSTOMER_DATA = new Set([
  'customers', 'payments', 'quotation_revisions', 'quotation_lines', 'invoice_lines', 'invoice_line_taxes',
  'credit_note_lines', 'refunds', 'payment_events', 'items', 'stock_locations', 'stock_balances',
  'purchase_orders', 'purchase_order_lines', 'goods_receipts', 'goods_receipt_lines', 'export_jobs',
  'erasure_files', 'tax_approvals', 'whatsapp_channels', 'message_templates', 'webhook_events', 'bot_sessions', 'ai_settings', 'ai_runs', 'ai_suggestions',
]);

interface PolicyRow {
  table: string;
  policy: string;
  permissive: boolean;
  roles: string[];
  using: string | null;
  check: string | null;
}

export async function checkRowLevelSecurity(db: ClientBase): Promise<string[]> {
  const violations: string[] = [];
  const { rows: tables } = await db.query<TableRow>(`
    SELECT c.relname AS name, c.relkind AS kind, c.relrowsecurity AS rls,
           c.relforcerowsecurity AS forced, c.reloptions AS options,
           EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid
                   AND a.attname = 'tenant_id' AND NOT a.attisdropped) AS has_tenant,
           EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid
                   AND a.attname IN ('customer_id','job_id') AND NOT a.attisdropped) AS names_customer
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m')`);
  const { rows: policies } = await db.query<PolicyRow>(`
    SELECT c.relname AS table, p.polname AS policy, p.polpermissive AS permissive,
           ARRAY(SELECT coalesce(r.rolname, 'public')::text FROM unnest(p.polroles) AS o(oid)
                 LEFT JOIN pg_roles r ON r.oid = o.oid) AS roles,
           pg_get_expr(p.polqual, p.polrelid) AS using,
           pg_get_expr(p.polwithcheck, p.polrelid) AS check
    FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public'`);

  for (const table of tables) {
    if (table.kind === 'v' || table.kind === 'm') {
      if (!table.options?.includes('security_invoker=true')) {
        violations.push(`view ${table.name} would bypass row-level security`);
      }
      continue;
    }
    const tenantPolicy = table.name === 'tenants' ? 'own_tenant' : 'tenant_isolation';
    if (!table.has_tenant && table.name !== 'tenants') {
      if (!GLOBAL_TABLES.has(table.name)) violations.push(`${table.name} has no tenant_id`);
      continue;
    }
    if (!table.rls) violations.push(`${table.name}: row-level security is not enabled`);
    if (!table.forced) violations.push(`${table.name}: row-level security is not forced`);

    const own = policies.filter((p) => p.table === table.name);
    const main = own.find((p) => p.policy === tenantPolicy);
    if (!main) violations.push(`${table.name}: policy ${tenantPolicy} is missing`);
    else if (!main.using?.includes('app.tenant_id') || !main.check?.includes('app.tenant_id')) {
      violations.push(`${table.name}: policy ${tenantPolicy} does not filter by app.tenant_id`);
    }
    for (const extra of own) {
      if (extra.policy === tenantPolicy) continue;
      // A restrictive policy can only take rows away.
      if (!extra.permissive) continue;
      if (extra.roles.join() !== 'cf_provisioner') {
        violations.push(`${table.name}: policy ${extra.policy} widens access for ${extra.roles.join()}`);
      }
    }
    if (table.names_customer || ALSO_CUSTOMER_DATA.has(table.name)) {
      const portal = own.find((p) => p.policy === 'portal_customer');
      if (!portal || portal.permissive || !portal.using?.includes('app.customer_id')) {
        violations.push(`${table.name}: no restrictive portal_customer policy separates customers`);
      }
    }
  }
  return violations;
}

/** Every foreign key between two tenant tables must include tenant_id. */
export async function checkTenantForeignKeys(db: ClientBase): Promise<string[]> {
  const { rows } = await db.query<{ name: string; source: string; target: string }>(`
    SELECT con.conname AS name, src.relname AS source, dst.relname AS target
    FROM pg_constraint con
    JOIN pg_class src ON src.oid = con.conrelid
    JOIN pg_class dst ON dst.oid = con.confrelid
    JOIN pg_attribute a ON a.attrelid = src.oid AND a.attname = 'tenant_id'
    JOIN pg_attribute b ON b.attrelid = dst.oid AND b.attname = 'tenant_id'
    WHERE con.contype = 'f' AND NOT (a.attnum = ANY (con.conkey))`);
  return rows.map((r) => `${r.source}.${r.name} references ${r.target} without tenant_id`);
}

export async function checkRuntimeRoles(db: ClientBase): Promise<string[]> {
  const violations: string[] = [];
  const roles = await db.query<{ name: string; unsafe: boolean; login: boolean }>(
    `SELECT rolname AS name, rolcanlogin AS login,
            (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb) AS unsafe
     FROM pg_roles WHERE rolname = ANY($1)`,
    [RUNTIME_ROLES],
  );
  for (const role of roles.rows) {
    if (role.unsafe) violations.push(`${role.name} has superuser-like attributes`);
    if (role.login && !role.name.endsWith('_login')) violations.push(`${role.name} can log in`);
  }

  const owned = await db.query<{ owner: string; name: string }>(
    `SELECT r.rolname AS owner, c.relname AS name FROM pg_class c
     JOIN pg_roles r ON r.oid = c.relowner WHERE r.rolname = ANY($1)`,
    [RUNTIME_ROLES],
  );
  violations.push(...owned.rows.map((r) => `${r.owner} owns ${r.name}`));

  for (const special of ['cf_provisioner', 'cf_eraser']) {
    const members = await db.query<{ name: string }>(
      `SELECT rolname AS name FROM pg_roles
       WHERE rolname = ANY($1) AND rolname <> $2 AND pg_has_role(oid, $2::name, 'MEMBER')`,
      [RUNTIME_ROLES, special],
    );
    violations.push(...members.rows.map((r) => `${r.name} is a member of ${special}`));
  }
  return violations;
}

export async function checkGrants(db: ClientBase): Promise<string[]> {
  const violations: string[] = [];
  const tables = await db.query<{ name: string }>(
    `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r','p')`,
  );
  const roles = await db.query<{ name: string }>(
    'SELECT rolname AS name FROM pg_roles WHERE rolname = ANY($1)',
    [['cf_api', 'cf_api_login', 'cf_worker', 'cf_worker_login', 'cf_ai', 'cf_ai_login']],
  );

  for (const { name: table } of tables.rows) {
    const expected = EXPECTED_API_GRANTS[table];
    if (expected === undefined) {
      violations.push(`${table}: no expected grants are declared`);
      continue;
    }
    for (const { name: role } of roles.rows) {
      const { rows } = await db.query<Record<string, boolean>>(
        `SELECT ${PRIVILEGES.map((p) => `has_table_privilege($1, $2, '${p}') AS "${p}"`).join(', ')}`,
        [role, `public.${table}`],
      );
      const actual = PRIVILEGES.filter((p) => rows[0]![p])
        .map((p) => p[0])
        .join('');
      const wanted = role.startsWith('cf_ai') ? (table === 'ai_suggestions' ? 'SI' : '') : expected;
      if (actual !== wanted) violations.push(`${role} on ${table}: has "${actual}", expected "${wanted}"`);
    }
  }

  for (const { name: role } of roles.rows.filter((r) => r.name.startsWith('cf_ai'))) {
    const { rows } = await db.query<{ table: string; column: string; reads: boolean; writes: boolean }>(
      `SELECT c.relname AS table, a.attname AS column, has_column_privilege($1, c.oid, a.attnum, 'SELECT') AS reads,
              has_column_privilege($1, c.oid, a.attnum, 'INSERT') OR has_column_privilege($1, c.oid, a.attnum, 'UPDATE') AS writes
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_attribute a ON a.attrelid = c.oid
       WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m') AND a.attnum > 0 AND NOT a.attisdropped
         AND c.relname <> 'ai_suggestions'`,
      [role],
    );
    for (const r of rows) {
      const wanted = EXPECTED_AI_COLUMNS[r.table]?.includes(r.column) ?? false;
      if (r.reads !== wanted) violations.push(`${role} on ${r.table}.${r.column}: ${r.reads ? 'may' : 'cannot'} read it`);
      if (r.writes) violations.push(`${role} on ${r.table}.${r.column}: may write it`);
    }
  }

  const eraser = await db.query<{ table: string; column: string; updates: boolean; inserts: boolean; deletes: boolean }>(
    `SELECT c.relname AS table, a.attname AS column, has_column_privilege('cf_eraser', c.oid, a.attnum, 'UPDATE') AS updates,
            has_column_privilege('cf_eraser', c.oid, a.attnum, 'INSERT') AS inserts,
            has_table_privilege('cf_eraser', c.oid, 'DELETE') OR has_table_privilege('cf_eraser', c.oid, 'TRUNCATE') AS deletes
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_attribute a ON a.attrelid = c.oid
     WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND a.attnum > 0 AND NOT a.attisdropped`,
  );
  for (const r of eraser.rows) {
    const wanted = EXPECTED_ERASER_COLUMNS[r.table]?.includes(r.column) ?? false;
    if (r.updates !== wanted) violations.push(`cf_eraser on ${r.table}.${r.column}: ${r.updates ? 'may' : 'cannot'} change it`);
    if (r.inserts !== ERASER_INSERTS.includes(r.table)) violations.push(`cf_eraser on ${r.table}: INSERT is ${r.inserts}`);
    if (r.deletes !== ERASER_DELETES.includes(r.table)) violations.push(`cf_eraser on ${r.table}: DELETE is ${r.deletes}`);
  }

  const functions: Array<[string, string, boolean]> = [
    ['cf_api', 'lookup_tenant(text)', true],
    ['cf_api', 'signup_tenant(text,text,text,text,text,text,text)', true],
    ['cf_api', 'list_tenant_ids()', false],
    ['cf_api', 'apply_tenant_rls()', false],
    ['cf_api', 'change_stock_balance(uuid,uuid,uuid,numeric,numeric)', false],
    ['public', 'change_stock_balance(uuid,uuid,uuid,numeric,numeric)', false],
    ['cf_worker', 'list_tenant_ids()', true],
    ['cf_api', 'tax_invoicing_state(uuid)', true],
    ['cf_ai', 'tax_configuration(uuid)', false],
    ['cf_api', 'lookup_channel(text)', true],
    ['public', 'lookup_channel(text)', false],
    ['cf_ai', 'lookup_channel(text)', false],
    ['cf_api', 'company_uses_whatsapp()', true],
    ['public', 'company_uses_whatsapp()', false],
    ['cf_ai', 'whatsapp_refusal(uuid,uuid,uuid,text,timestamptz)', false],
    ['cf_worker', 'erase_customer(uuid)', true],
    ['cf_api', 'erase_customer(uuid)', false],
    ['cf_ai', 'erase_customer(uuid)', false],
    ['public', 'erase_customer(uuid)', false],
    ['cf_worker', 'expire_texts()', true],
    ['cf_api', 'expire_texts()', false],
    ['cf_ai', 'expire_texts()', false],
    ['public', 'expire_texts()', false],
    ['cf_ai', 'list_tenant_ids()', false],
    ['cf_ai', 'lookup_tenant(text)', false],
    ['cf_ai', 'signup_tenant(text,text,text,text,text,text,text)', false],
    ['public', 'lookup_tenant(text)', false],
    ['public', 'list_tenant_ids()', false],
    ['public', 'signup_tenant(text,text,text,text,text,text,text)', false],
  ];
  for (const [role, fn, wanted] of functions) {
    const { rows } = await db.query<{ allowed: boolean }>(
      `SELECT has_function_privilege($1, $2, 'EXECUTE') AS allowed`,
      [role, `public.${fn}`],
    );
    if (rows[0]!.allowed !== wanted) {
      violations.push(`${role} EXECUTE on ${fn}: expected ${wanted}`);
    }
  }
  return violations;
}

export async function runAllChecks(db: ClientBase): Promise<string[]> {
  return [
    ...(await checkRowLevelSecurity(db)),
    ...(await checkTenantForeignKeys(db)),
    ...(await checkRuntimeRoles(db)),
    ...(await checkGrants(db)),
  ];
}
