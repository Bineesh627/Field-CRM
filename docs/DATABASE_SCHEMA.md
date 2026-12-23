# Database Schema and Migration Plan

Status: **planning document, nothing executed**. No migration files exist in this repository yet.

- Normative source: `docs/CORE_FIELD_ARCHITECTURE.md`, Revision 4. "§" below means a Revision 4 section unless "Rev 3" is stated.
- Column-level DDL stays in the architecture. This file records what each table is for, what must change before the DDL becomes a migration, and in what order.
- IDs `C-xx` (conflict), `G-xx` (gap), `PO-xx` (owner decision) and `ADR-xxx` are defined in [ARCHITECTURE_DECISIONS.md](ARCHITECTURE_DECISIONS.md).

**How this was checked.** The SQL was read and parsed statically. It was not run, because no PostgreSQL instance was available. All 79 composite foreign keys reference a declared primary or unique key. Findings about PostgreSQL runtime behaviour are by inspection and must be proven in tasks P1-04 to P1-12.

## 1. Rules for every table

| Rule | Source |
| --- | --- |
| `tenant_id uuid NOT NULL REFERENCES tenants` on every tenant table | Rev 3 isolation |
| Foreign keys between tenant tables include `tenant_id`; the target has the matching unique key | Rev 3 isolation, gate item 5 |
| RLS enabled and forced, with `USING` and `WITH CHECK` | Rev 3, §3.4 |
| Each migration contains its own grants, revokes, policies and indexes, then runs the RLS coverage check | §9.1 |
| Runtime roles own no tables and have no `BYPASSRLS` | §3.3 |
| New mutable business tables have `created_at` and `updated_at`, maintained by a shared mechanism | §2.11 |
| Master data uses `active` or `archived_at`; financial, inventory, audit and job history is never soft-deleted casually | §2.11 |
| Money is `numeric(14,3)`, quantities `numeric(12,3)`, times `timestamptz` | Rev 3 |
| Applied migrations are never edited | §9.1 |
| Each migration documents whether rollback is supported | §11.3 |

Only two tables legitimately lack a `tenant_id`: `tenants` (own policy on `id`) and `role_permissions` (platform-wide, read-only to the API). The RLS coverage test allowlists exactly these two, plus the migration tool's bookkeeping table.

## 2. Table inventory

The architecture defines 52 tables. "Phase" is when the table is first needed.

### Identity, tenancy and platform

| Table | Purpose | Phase | Must change before migration |
| --- | --- | --- | --- |
| `tenants` | Company, currency, rounding, locale, branding | 1 | No lifecycle status (G-22) |
| `tax_rates` | Tenant tax rates, one active default | 1 | None |
| `users` | Staff identities | 1 | No timestamps or email-verified marker (G-01, G-21); sign-in identifier undecided (PO-14) |
| `user_roles` | Staff roles; `customer` prohibited | 1 | None |
| `tenant_role_labels` | Display names per role and locale | 1 | None |
| `role_permissions` | Permission and scope per role | 1 | Scopes cannot express all matrix qualifiers (C-25) |
| `sessions` | Staff refresh sessions | 1 | Needs rotation/reuse fields, timestamps, unique hash, later device link (G-03) |
| `idempotency_keys` | Request deduplication | 1 | Add `principal_type` (§2.10) at creation; index `created_at` for cleanup |
| `audit_log` | Append-only audit trail | 1 | Apply §3.1 and §3.2 at creation (C-01, C-02); no key on `user_id` today |
| `number_sequences` | Per-tenant document numbers | 1 | None |

### Workflow, CRM and assets

| Table | Purpose | Phase | Must change before migration |
| --- | --- | --- | --- |
| `workflows`, `workflow_statuses` | Tenant statuses mapped to fixed categories | 1 | Add `UNIQUE (tenant_id, workflow_id, id)` (§2.1); no initial-status rule or `active` flag (G-20) |
| `form_templates` | Versioned forms | 1 | None |
| `job_types` | Type, workflow, form | 1 | Add `UNIQUE (tenant_id, id, workflow_id)` (§2.1); see C-22 |
| `workflow_transitions` | Allowed status changes (§2.5) | 2 | `permission` is free text; validate against the code catalogue |
| `customers` | Customer master | 2 | Single address, no contacts, no archive field (G-13, G-21) |
| `leads` | Lead pipeline | 2 | Two follow-up columns (C-15); no `lost` status (C-16) |
| `lead_activities` | Lead timeline (§2.3) | 2 | Make append-only (C-21) |
| `assets` | Customer equipment | 2 | Add `UNIQUE (tenant_id, customer_id, id)` (§2.2); no archive field (G-21) |

### Jobs, dispatch and workforce

| Table | Purpose | Phase | Must change before migration |
| --- | --- | --- | --- |
| `jobs` | Work orders | 2 | Create with `workflow_id`, §2.2 keys and §2.4 fields included |
| `job_assignments` | Staff time ranges, overlap excluded | 2 | `during` is mandatory (G-30); no actor or timestamps |
| `job_events` | Append-only timeline | 2 | Actor can only be staff (G-06); needs occurred/received times (C-19); revoke update/delete (C-21) |
| `job_form_responses` | Checklist answers, versioned | 2 | None |
| `attachments` | Photos, form files, signatures | 2 | Signature uniqueness (C-07); approval context (C-08); size and MIME fields (G-24) |
| `extra_work` | Extra charges needing approval | 2 | No requester or decider (G-05); approval chain unclear (C-11) |
| `staff_shifts`, `staff_leave`, `staff_attendance` | Availability (§2.6) | 3 | Open check-ins not unique; default availability undefined (G-27) |
| `user_devices` | Device registry (§4) | 4 | Built: `sessions.device_id` links them (G-03) |
| `job_readings`, `job_surveys` | Measurements and the customer's rating, append-only | 4 | Built; not in the architecture's SQL |
| `sync_reviews`, `sync_review_files` | Work held for a decision (ADR-023) | 4 | Built (G-15) |

### Portal and tickets

> **Phase 5 as built (2026-12-22):** `011_customer_portal.sql` creates `portal_links`, `portal_sessions`,
> `invoices`, `payments` (both read-only to the API until Phase 6), `service_tickets` (no events table
> yet) and `job_feedback`, adds `extra_work.decided_by_customer`, and adds a restrictive
> `portal_customer` policy to every table with a `customer_id` or `job_id`. Rows 014 to 019 of the plan
> below are superseded to that extent.

| Table | Purpose | Phase | Must change before migration |
| --- | --- | --- | --- |
| `portal_links`, `portal_sessions` | Magic links and sessions | 5 | None if one identity per customer; otherwise PO-03 |
| `service_tickets`, `service_ticket_events` | Complaints (§5.2) | 5 | Customer actor missing (G-06); comments, attachments and transition policy missing (G-12) |

### Commercial

| Table | Purpose | Phase | Must change before migration |
| --- | --- | --- | --- |
| `contracts`, `contract_assets` | Service contracts | 6 | Create with §2.2 keys; consumption table missing (G-10) |
| `quotations` | Quotes | 6 | No version, creator, validity or revisions (G-05, G-07) |
| `items`, `stock_locations` | Stock master | 6 | No unit, price, cost or tax link (G-29) |
| `purchase_orders` | Procurement | 6 | Lines are JSON only, so line-level receiving cannot reconcile (G-09) |
| `stock_movements` | Append-only ledger | 6 | Add a check on reason/location combinations (§2.8); no reason note for adjustments |
| `stock_reservations` | Available-to-promise (§2.8) | 6 | No actor |
| `invoices`, `invoice_lines` | Billing | 6 | Status model (C-09); protect issued rows |
| `payments` | Receipts | 6 | Needs `UNIQUE (tenant_id, id)`; null provider hole (G-26) |
| `sla_policies`, `job_sla_instances`, `sla_escalation_rules` | SLA (§5.1) | 6 | Calendars, pauses, snapshot and sent-escalation log missing (G-11) |
| `messages` | Message log | 6 | Phone is mandatory, so it cannot hold email (C-14) |

> **Phase 6 as built (2026-12-22):** two migrations. The architecture calls the group 010 and 011; those
> numbers were already used by applied migrations, so §9.1's renumbering applies.
>
> - `012_commercial.sql`: `tax_rate_components`, `items`, `stock_locations`, `stock_balances`,
>   `purchase_orders` and lines, `goods_receipts` and lines, `stock_reservations`, `stock_movements`,
>   `stock_use_holds`, `contracts`, `contract_assets`, `contract_visits`, `quotations`,
>   `quotation_revisions`, `quotation_lines`, `invoice_lines`, `invoice_line_taxes`, `credit_notes` and
>   lines, `refunds`, `payment_events`; `invoices` and `payments` of 011 are extended.
> - `013_sla_reminders_exports.sql`: `sla_policies`, `business_hours`, `holidays`,
>   `sla_escalation_rules`, `job_sla_instances`, `sla_escalations`, `payment_reminder_rules`,
>   `invoice_reminders`, `export_jobs`.
>
> `stock_movements` cannot be updated or deleted. `stock_balances` is written only by triggers and has a
> check that it never goes below zero; the movements stay the authority. Issued invoices, sent quotation
> revisions, payments, refunds and credit notes cannot be changed. The database itself refuses an
> invoice whose lines, taxes and rounding do not add up.

### WhatsApp and AI

> **Phase 7 as built (2026-12-23):** two migrations. The architecture calls them 012 and 013; those numbers
> were already used by applied migrations.
>
> - `014_whatsapp.sql`: `whatsapp_channels`, `whatsapp_contacts`, `message_templates`, `webhook_events`,
>   `messages`, `bot_sessions` and the function `lookup_channel`. A number is unique among confirmed channels
>   of all companies. Triggers keep messages from being reworded or deleted and delivery from going back.
> - `015_ai_suggestions.sql`: `ai_settings`, `ai_runs`, `ai_suggestions`, `leads.score`, and the column grants of
>   `cf_ai`. Triggers let a suggestion start only as an open proposal with an end, be decided once, and never be
>   reworded; its creation is written to the audit log in the same transaction.
>
> `db:check` compares every column that `cf_ai` can read with a list in `checks.ts`.

> **Lock on invoices with tax (2026-12-23):** `016_tax_approval.sql` adds `tax_approvals`, which cannot be changed or
> deleted, and the trigger `tax_lock` on `invoices`. The functions `tax_configuration` and `tax_invoicing_state` are the
> one place where it is decided whether the approval still fits. After applying 016 every company is locked.

> **WhatsApp opt-in (2026-12-23):** `017_whatsapp_consent.sql` adds `whatsapp_consents`, which cannot be changed or deleted;
> the newest row for a contact and purpose counts. `whatsapp_refusal` is the one place where it is decided whether a message
> may go out, and triggers on `messages` ask it when a message is queued and when it is sent. `whatsapp_contacts.opted_out_at`
> follows the history. Linking a number to another customer, or changing it, ends the consent. Contacts that had sent STOP
> are carried over as withdrawn, and nobody as having agreed.

> **Deletion and retention (2026-12-23):** `018_erasure_retention.sql` adds `customer_holds`, `erasure_requests`,
> `erasure_files`, `customers.erased_at`, `ai_suggestions.texts_removed_at` and two settings on `tenants`. The functions
> `erase_customer` and `expire_texts` belong to `cf_eraser`, a role without login that holds UPDATE on listed columns only;
> `db:check` compares them with the list in `checks.ts`. Only `cf_worker` may call the functions. The triggers that keep records
> unchanged make an exception for this role and nobody else. Triggers refuse new rows about an erased customer.
> **From the first hourly clean-up after applying 018, message texts older than 12 months are removed.**

| Table | Purpose | Phase | Must change before migration |
| --- | --- | --- | --- |
| `whatsapp_channels`, `webhook_events` | Channel mapping, raw events | 7 | Unknown channels and credentials undefined (G-25) |
| `bot_sessions` | Bot state, keyed to staff users | 7 | Audience unclear (PO-30) |
| `ai_suggestions` | Proposed changes awaiting review | 7 | None; `cf_ai` grants incomplete for leads (C-24) |

### Required by the text but without DDL

Each needs a reviewed design in the phase shown. Names are placeholders.

| Needed record | Reason | Phase | Issue |
| --- | --- | --- | --- |
| Email verification, password reset and invitation tokens | §1.1, Rev 3 signup rule | 1 | G-01 |
| Outbox for queue jobs | Reliable enqueue after commit | 1 | G-04 |
| Import and export job records | CSV import (2), exports (6) | 2, 6 | G-16 |
| Customer contacts and locations | §1.1 Customers module | 2 | G-13, PO-03, PO-21 |
| Sync review queue | "Send to supervisor" (built in 010), "hold for storekeeper" (with inventory) | 4, 6 | G-15 |
| Renewal requests | Portal action | 6 | G-19 |
| Contract visit consumption | §2.7 requires a unique record | 6 | G-10 |
| Credit notes and refunds | §2.9 | 6 | G-08 |
| Business calendars and holidays, SLA pauses, escalation log | §5.1 | 6 | G-11 |
| Notifications and templates | §1.1 Notifications module | 6 | G-14 |
| Customer feedback and ratings | §6 | 6 | G-17 |

## 3. Migration plan

### 3.1 Why the numbers need attention

The architecture numbers migrations 001–013 (Rev 3) and 014–024 (Rev 4). Read in numeric order they do not follow the phases: 014–016 belong to Phase 2, but 009 is Phase 5 and 010–013 are Phases 6 and 7 (C-04). A runner that applies files in order would either block Phase 2 or force later tables in early.

The architecture permits renumbering when a repository already has applied migrations. This one has none, so the case is not literally covered. **Approved (ADR-011):** number files in delivery order and record the architecture's group ID in each file header.

### 3.2 Migration order

> **Phase 1 as built (2026-12-22):** the Phase 1 request fixed the migrations at 001 to 006, which replaces rows 001 to 008 below. See `infrastructure/database/migrations` and [PHASE1_PLAN.md](PHASE1_PLAN.md). Numbers from Phase 2 on start at 007 and need reassigning before that work begins.

"Arch" is the architecture's own number. New items are marked "new".

| No. | Arch | Contents | Phase | Corrections folded in |
| --- | --- | --- | --- | --- |
| 001 | 001 | Extensions, `role_key`, group roles, `apply_tenant_rls()` | 1 | Idempotent role creation; additive RLS function (ADR-018) |
| 002 | 002 | `tenants`, `tax_rates` | 1 | |
| 003 | 003 | Users, roles, labels, permissions, sessions | 1 | Session rotation fields (G-03) |
| 004 | 004 + §2.10, §3.1, §3.2 | `audit_log`, `idempotency_keys`, `number_sequences`, append-only trigger | 1 | `customer_id` column without its key, which needs `customers` (C-02) |
| 005 | 005 | `signup_tenant`, `lookup_tenant`, provisioner policies | 1 | Signup audit attribution (C-01) |
| 006 | new | Auth tokens, outbox, tenant enumeration function | 1 | G-01, G-02, G-04 |
| 007 | 006 + part of 014–016 | Workflows, forms, job types, AC/HVAC template | 1 | §2.1 unique keys |
| 008 | part of 024 | Phase 1 permission seed | 1 | C-27 |
| 009 | 007 + 014 | Customers, leads with metadata, activities, assets | 2 | Audit customer key; C-15, C-16 |
| 010 | 008 + 015 | Jobs, assignments, events, responses, attachments, extra work | 2 | §2.1, §2.2 and §2.4 in the `CREATE`; `contract_id` without its key |
| 011 | 016 | Transition policies, seeded for existing tenants | 2 | |
| 012 | 017 | Shifts, leave, attendance | 3 | Built as `009_workforce.sql` |
| 013 | 018 | Devices, session link, sync review queue | 4 | Built as `010_field_sync.sql`, with readings, surveys and signed scope. G-03, G-15 |
| 014 | 009 | Portal links and sessions | 5 | |
| 015 | 020 | Tickets and events | 5 | G-06, G-12 |
| 016 | part of 010 | Contracts, contract assets, visit consumption, `jobs.contract_id` keys | 6 | G-10 |
| 017 | part of 010 | Quotations | 6 | G-05, G-07 |
| 018 | part of 010 + 022 | Items, locations, POs, movements, reservations | 6 | G-09 |
| 019 | part of 010 + 021 | Invoices, lines, payments, credit notes, refunds | 6 | C-09, G-08, G-26 |
| 020 | 019 | SLA | 6 | G-11 |
| 021 | 011 | Messages, notifications | 6 | C-14, G-14 |
| 022 | 023 | Reporting indexes, approved read models | 6 | |
| 023 | 012 | WhatsApp channels, webhook events, bot sessions, `lookup_channel` | 7 | G-25 |
| 024 | 013 | `ai_suggestions`, `cf_ai` grants | 7 | C-24 |

Each phase also ships its own permission-seed migration and extends the role-matrix test, rather than leaving all seeding to a final step.

Whether 016, 017 and part of 019 move into Phase 5 depends on **PO-20**.

### 3.3 Corrections needed in the SQL

| Issue | What goes wrong | Resolution |
| --- | --- | --- |
| C-01 | `signup_tenant` inserts an audit row with `actor_type='system'` and a `user_id`. §3.1's `audit_actor_consistency_check` forbids that, so **every signup would fail** once both are applied | `user_id` NULL, and record the new admin in `changes` (ADR-017) |
| C-02 | `audit_customer_fk` references `customers`, created three migrations later. §2.10, §3.1 and §3.2 are not assigned to any migration group | Columns, checks and trigger in 004; the key in the customers migration |
| C-23 | §2.1 adds `jobs_type_workflow_fk` before the unique key it references. The text says so, but the listing would fail if run as written | Create unique keys with `job_types` |
| C-06 | §2.1 and §2.2 backfills run as the table owner. `FORCE ROW LEVEL SECURITY` applies to owners too, so with no tenant context they update **zero rows without an error** | See 3.4 |
| C-05 | `cf_provisioner_login` would inherit `prov_read USING (true)` and `prov_add WITH CHECK (true)`, letting it list all tenants and insert an admin into any of them | Do not create this login (ADR-016) |
| C-21 | The blanket grant gives `cf_api` update and delete on `job_events` and later append-only tables | Explicit per-table grants |
| C-22 | `jobs_type_workflow_fk` blocks changing a job type's workflow once any job uses it | Keep the key; changing workflow means creating a new job type. Consequence to accept, see C-22 |
| C-26 | §2.7 compares `ends_on` with `CURRENT_DATE`, the database session's date, not the tenant's, and not the date the visit happened | Pass the visit date in the tenant's timezone |
| G-26 | `payments_provider_payment_uq` allows duplicates when `provider` is NULL | Require `provider` whenever `provider_payment_id` is set |

### 3.4 Migration mechanics

**Backfills under forced RLS.** Either loop over tenants and set `app.tenant_id` for each, or use a migration identity that can bypass RLS and is unavailable to the application. Either way the migration asserts the affected row count, and stops if any row is left. New foreign keys on populated tables also need an explicit orphan check: validation by an owner subject to forced RLS may not see the rows. Test this in P1-06.

**`apply_tenant_rls()` locking.** As written it drops and recreates the policy on every tenant table at each migration, taking an exclusive lock on all of them. On a live system that can stall traffic. Approved (ADR-018): only touch tables that lack RLS or the policy, with a separate read-only coverage check.

**Roles are cluster-wide.** `CREATE ROLE` fails the second time on a server that hosts several databases, such as dev plus test. Creation must be idempotent. On managed PostgreSQL 16 the migration user also needs explicit membership of `cf_provisioner` to assign function ownership.

**Folding amendments in.** Revision 4's `ALTER` statements are for existing databases. Where the base table and the amendment are in the same unapplied phase, write one correct `CREATE TABLE`. Across phases, use expand-and-contract.

**Required checks for each migration**

1. Applies to an empty database.
2. Applies on top of a populated database from the previous phase, with at least two tenants.
3. RLS coverage passes under runtime roles.
4. Grants match the expected list per role.
5. Every foreign-key target has its unique key.

### 3.5 Upgrading a database that already holds invoices

**Migration 012 stops if the database holds a single invoice from the Phase 5 table, and changes nothing.**
Tested in `tests/integration/legacy-invoices.spec.ts` with pending, part paid, paid, void, unissued,
foreign-currency and three-decimal invoices and their payments, in two companies.

**Why it stops.** The error is `check constraint "invoices_number_check" of relation "invoices" is violated
by some row`. In Phase 5 every invoice had a number. Since 012 a draft has none, and an existing row
would become a numbered draft. All pending migrations run in one transaction, so 012 is undone as a
whole: every record, column, permission and the migration history stay as they were. Until then the old
version of the application keeps working. Running it again gives the same answer.

**Who is affected.** The application could only read these two tables until Phase 6; its login has no right to
write them. Only records put in by hand or by an import from elsewhere are affected.

**Why they are not converted automatically.** 012 needs facts that the old table did not have: who issued the
invoice, both parties as they were then, tax for each line, and who voided it and why. Making them up would
falsify financial records.

**Procedure.** Never edit 001 to 013 to get past the error.

1. Stop the API and the worker. Take a full backup and check that it can be restored.
2. Count, **as a superuser**. The migration login sees no rows here because of row-level security, so
   its count is always 0:

   ```sql
   SELECT (SELECT count(*) FROM invoices) AS invoices, (SELECT count(*) FROM payments) AS payments;
   ```

   Two zeros: migrate as usual. Anything else: go on, with the agreement of whoever is responsible for the
   accounts.
3. Move the records to an archive, still as a superuser. The block stops by itself, and changes nothing, if
   the copy is not complete:

   ```sql
   BEGIN;
   CREATE SCHEMA legacy_finance;
   REVOKE ALL ON SCHEMA legacy_finance FROM PUBLIC;
   CREATE TABLE legacy_finance.invoices AS TABLE public.invoices;
   CREATE TABLE legacy_finance.payments AS TABLE public.payments;
   DO $$ BEGIN
     IF EXISTS (TABLE public.invoices EXCEPT TABLE legacy_finance.invoices)
       OR EXISTS (TABLE public.payments EXCEPT TABLE legacy_finance.payments)
       OR (SELECT count(*) FROM public.invoices) <> (SELECT count(*) FROM legacy_finance.invoices)
       OR (SELECT count(*) FROM public.payments) <> (SELECT count(*) FROM legacy_finance.payments) THEN
       RAISE EXCEPTION 'the archive is not complete';
     END IF;
   END $$;
   -- New invoices go on after the highest old number.
   INSERT INTO number_sequences (tenant_id, kind, last)
     SELECT tenant_id, 'invoice', max(number) FROM legacy_finance.invoices GROUP BY tenant_id
     ON CONFLICT (tenant_id, kind) DO UPDATE SET last = greatest(number_sequences.last, excluded.last);
   DELETE FROM public.payments;
   DELETE FROM public.invoices;
   COMMIT;
   ```

   Run it with `psql -v ON_ERROR_STOP=1`.
4. Run the migrations and `npm run db:check`, then start the new version.

**Afterwards.** The archive keeps every value, and the application cannot read it. The old invoices are therefore
**not in the app, the portal or the reports**, and money still owed on them has to be followed up from the
archive. The finance report will show the check "invoice numbers without gaps" as not agreeing, because the
old numbers are missing from it; that is true and expected. Bringing old invoices into the new tables needs
a migration of its own, written for the actual records, once the missing facts are supplied.

## 4. Concurrency-sensitive writes

| Operation | Mechanism | Source |
| --- | --- | --- |
| Overlapping assignment | Exclusion constraint, plus locked or serializable availability check | §2.6 |
| Document number | Row lock on `number_sequences` in the same transaction | Rev 3 |
| Lead conversion | Lock the lead row | §2.3 |
| Contract visit | Guarded single update plus unique consumption record | §2.7 |
| Stock use, issue, reserve | Lock the item's balance row at that place, check, append the movement | §2.8, C-17 |
| Reserving or using stock while its job ends | Shared lock on the job before its status is read; ending the job takes the same row, then its reservations | Phase 6 validation |
| Stock arriving while its item or place is archived | Shared lock on the item and place; archiving takes them exclusively, then checks that they are empty | Phase 6 validation |
| Invoice number, issue, void, payment, refund, credit note | Lock the invoice row, compute from the records under the lock; triggers check the same limits again | §2.9 |
| Last tenant admin | Lock one stable row per tenant before counting | §8 |
| AI approval | Lock the suggestion, compare `target_version` | Rev 3 |
| Offline retry | Idempotency row inserted in the same transaction | Rev 3, C-18 |

## 5. Open schema decisions

These change table shape, so settle them before the phase shown: PO-14 and PO-16 (Phase 1); PO-03, PO-04, PO-18, PO-19 and PO-21 (Phase 2); PO-32 (Phase 3); PO-33 (Phase 4, but it affects `job_events` in Phase 2); PO-11 and PO-20 (Phase 5); PO-01, PO-05, PO-08, PO-10 and PO-23 to PO-26 (Phase 6).
