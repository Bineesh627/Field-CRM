/**
 * Carries out one request to the model, in the worker. The AI login reads the records and writes
 * the proposal; the worker's own login only looks up what has to be taken out of the text and
 * keeps the request's state. No transaction is open while the model thinks.
 */
import type { RequestableKind, SuggestionTarget } from '@core-field/validation';
import { sql } from 'kysely';
import type { Database, Tx } from '../../kernel/database/database.js';
import { type Context, gather } from './context.js';
import { KINDS } from './kinds.js';
import { type AiModel, PROMPT_VERSION } from './model.js';
import { AiError, checkOutput } from './output.js';
import { type KnownDetails, redact } from './redact.js';

export interface AiDeps {
  db: Database;
  /** Signed in as cf_ai_login. Missing where the AI worker is not set up. */
  aiDb: Database | null;
  model: AiModel | null;
}

export async function runRequest(deps: AiDeps, tenantId: string, runId: string): Promise<void> {
  const start = await deps.db.withTenant(tenantId, async (tx) => {
    const run = await tx.selectFrom('ai_runs').selectAll().where('id', '=', runId).where('status', '=', 'queued').executeTakeFirst();
    if (!run) return null;
    const agreed = await tx.selectFrom('ai_settings').select('enabled').where('enabled', '=', true).executeTakeFirst();
    // Written by an attempt that stopped before it could say so.
    const done = await tx.selectFrom('ai_suggestions').select('id').where('run_id', '=', runId).executeTakeFirst();
    return { run, agreed: agreed !== undefined, done: done !== undefined, known: await knownDetails(tx, run.target_entity, run.target_id) };
  });
  if (!start) return;
  if (start.done) return finish(deps.db, tenantId, runId, { status: 'completed' });
  const { run, known } = start;
  const failed = (code: string) => finish(deps.db, tenantId, runId, { status: 'failed', error_code: code });
  // Asked again here: the company may have changed its mind since.
  if (!start.agreed) return failed('AI_DISABLED');
  if (!deps.aiDb || !deps.model) return failed('NOT_CONFIGURED');

  const context = await deps.aiDb.withTenant(tenantId, (tx) => gather(tx, run.kind, run.target_id, known));
  if (!context) return failed('NOTHING_TO_USE');
  try {
    const { answer, proposal } = await ask(deps.model, run.kind, context, run.instructions && redact(run.instructions, known), known.names[0] ?? '');
    await deps.aiDb.withTenant(tenantId, (tx) => tx.insertInto('ai_suggestions').values({
      tenant_id: tenantId, run_id: runId, kind: run.kind, payload: JSON.stringify(proposal.payload), confidence: proposal.confidence,
      source_type: 'model', model: answer.model, prompt_version: PROMPT_VERSION, source_refs: JSON.stringify(proposal.sourceRefs),
      target_entity: run.target_entity, target_id: run.target_id, target_version: context.targetVersion,
      expires_at: new Date(Date.now() + KINDS[run.kind].hours * 3_600_000),
    }).onConflict((oc) => oc.columns(['tenant_id', 'run_id']).doNothing()).execute());
    await finish(deps.db, tenantId, runId, {
      status: 'completed', model: answer.model, input_tokens: answer.inputTokens, output_tokens: answer.outputTokens,
    });
  } catch (error) {
    if (error instanceof AiError && !error.retry) return failed(error.code);
    throw error;
  }
}

/** An answer that fails the checks is asked for once more, then given up: each one costs money. */
async function ask(model: AiModel, kind: RequestableKind, context: Context, instructions: string | null, customerName: string) {
  for (let last = false; ; last = true) {
    try {
      const answer = await model.complete(kind, context, instructions);
      return { answer, proposal: checkOutput(kind, answer.output, context, customerName) };
    } catch (error) {
      if (!(error instanceof AiError) || error.code !== 'INVALID_OUTPUT') throw error;
      if (last) throw new AiError('INVALID_OUTPUT', false, error.message);
    }
  }
}

/** The queue has given up. */
export const abandonRequest = (db: Database, tenantId: string, runId: string, code: string) =>
  finish(db, tenantId, runId, { status: 'failed', error_code: code });

async function finish(
  db: Database, tenantId: string, runId: string,
  change: { status: 'completed' | 'failed'; error_code?: string; model?: string; input_tokens?: number; output_tokens?: number },
): Promise<void> {
  await db.withTenant(tenantId, (tx) =>
    tx.updateTable('ai_runs').set({ ...change, finished_at: new Date() }).where('id', '=', runId).where('status', '=', 'queued').execute());
}

/** What must not leave the server. Read with the worker's login and given only to the redaction. */
async function knownDetails(tx: Tx, entity: SuggestionTarget, id: string): Promise<KnownDetails> {
  const staff = await tx.selectFrom('users').select('name').limit(1000).execute();
  const known: KnownDetails = { names: [], people: staff.map((u) => u.name), phones: [], emails: [], addresses: [] };
  const note = (row: { phone?: string | null; email?: string | null; address?: string | null }) => {
    if (row.phone) known.phones.push(row.phone);
    if (row.email) known.emails.push(row.email);
    if (row.address) known.addresses.push(row.address, ...row.address.split(/[,\n]/));
  };
  if (entity === 'tenant') return known;
  if (entity === 'lead') {
    const lead = await tx.selectFrom('leads').select(['name', 'phone', 'email']).where('id', '=', id).executeTakeFirst();
    if (lead) {
      known.names.push(lead.name);
      note(lead);
    }
    return known;
  }
  const customerId = entity === 'customer' ? id
    : (await tx.selectFrom('jobs').select('customer_id').where('id', '=', id).executeTakeFirst())?.customer_id;
  if (!customerId) return known;
  const customer = await tx.selectFrom('customers').select(['name', 'phone', 'email', 'address']).where('id', '=', customerId).executeTakeFirst();
  if (customer) {
    known.names.push(customer.name);
    note(customer);
  }
  for (const contact of await tx.selectFrom('customer_contacts').select(['name', 'phone', 'email']).where('customer_id', '=', customerId).execute()) {
    known.people.push(contact.name);
    note(contact);
  }
  for (const place of await tx.selectFrom('customer_locations').select(['address']).where('customer_id', '=', customerId).execute()) note(place);
  for (const person of await tx.selectFrom('whatsapp_contacts').select(['profile_name', 'phone']).where('customer_id', '=', customerId).execute()) {
    if (person.profile_name) known.people.push(person.profile_name);
    note(person);
  }
  return known;
}

/** Refuses to start with a login that could do more than read and propose. */
export async function assertAiLogin(aiDb: Database): Promise<void> {
  await aiDb.assertSafeLogin();
  const { rows } = await sql<{ too_much: boolean }>`
    select bool_or(has_table_privilege(c.oid, 'INSERT') and c.relname <> 'ai_suggestions' or has_table_privilege(c.oid, 'UPDATE')
      or has_table_privilege(c.oid, 'DELETE')) as too_much
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r'`.execute(aiDb.kysely);
  if (rows[0]?.too_much) throw new Error('Refusing to start: AI_DATABASE_URL has to use the restricted cf_ai_login.');
}
