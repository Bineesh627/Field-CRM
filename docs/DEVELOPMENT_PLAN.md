# Development Plan

Status: **proposed**. The Phase 1 technical decisions are approved; Phase 1 product decisions are open. No phase has started. Source: Revision 4, with Revision 3 where not superseded.

Related: [decisions and issues](ARCHITECTURE_DECISIONS.md) · [schema](DATABASE_SCHEMA.md) · [RBAC](RBAC_MATRIX.md) · [API](API_CONTRACT.md) · [security](SECURITY_MODEL.md) · [offline](OFFLINE_SYNC.md) · [progress](PROGRESS.md)

## 1. Modules

The 21 modules of Revision 4 §1.1. "Phase" is when each first ships.

| Module | Responsibility | Depends on | Phase |
| --- | --- | --- | --- |
| Audit | Append-only security and business trail | Kernel | 1 |
| Tenants | Provisioning, settings, branding, locale | Audit | 1 |
| Users and RBAC | Staff, roles, permissions, scopes | Tenants, Audit | 1 |
| Authentication | Credentials, sessions, rotation, reset | Users and RBAC, Tenants, Audit | 1 |
| Workflows | Job types, templates, statuses, transitions | Tenants, Users and RBAC | 1 seed, 2 full |
| Customers | Profiles, contacts, locations | Users and RBAC | 2 |
| Assets | Equipment, identifiers, history | Customers | 2 |
| CRM and Leads | Capture, activity, follow-up, conversion | Customers, Jobs | 2 |
| Jobs | Work orders, lifecycle, events, forms, attachments | Customers, Assets, Workflows, Files | 2 |
| Workforce | Attendance, shifts, leave, availability | Users and RBAC | 3 |
| Scheduling and Dispatch | Assignments, availability checks, route planning | Jobs, Workforce | 2 assignments, 3 full |
| Field Operations | Checklists, readings, photos, signatures, offline actions | Jobs, Scheduling and Dispatch, Files | 4 |
| Complaints | Tickets, escalation, resolution, feedback | Customers, Jobs | 5 submission, 6 full |
| Contracts and SLA | Contracts, entitlements, clocks, escalation | Customers, Assets, Jobs | 6 |
| Inventory | Items, locations, reservations, movements, procurement | Jobs, Users and RBAC | 6 |
| Quotations | Revisions, line snapshots, approval | Customers, Jobs | 6 (PO-20) |
| Billing | Invoices, payments, credit notes, refunds | Customers, Jobs, Quotations, Inventory items | 6 |
| Notifications | Email, in-app, reminders | Tenants, Users and RBAC | 1 email only, 6 full |
| Reports | Operational, financial, SLA, workforce | Read access to all above | 6 |
| WhatsApp | Channels, messages, webhooks | Notifications, Customers, Jobs | 7 |
| AI | Suggestions, scoring, summaries, approval | Services of the modules it suggests changes to | 7 |

**Supporting parts, not domain modules**

| Part | Role |
| --- | --- |
| Kernel | Configuration, request IDs, errors, tenant-scoped transactions, guards, idempotency, outbox |
| Files | Object storage access and upload verification |
| Portal API | Customer guard and routes; calls the domain services |
| Worker | Second entry point running queue jobs through the same services |

## 2. Dependency map

An arrow means "calls". Every module also uses the kernel and Audit; those arrows are left out.

```mermaid
flowchart LR
  subgraph P1[Phase 1]
    AUTH[Authentication] --> USERS[Users and RBAC] --> TEN[Tenants]
    WF[Workflows] --> TEN
    NOTIF[Notifications] --> USERS
    AUTH --> NOTIF
  end
  subgraph P2[Phase 2]
    LEADS[CRM and Leads] --> CUST[Customers]
    ASSETS[Assets] --> CUST
    JOBS[Jobs] --> ASSETS
    JOBS --> WF
    LEADS --> JOBS
    CUST --> USERS
  end
  subgraph P3[Phase 3]
    DISP[Scheduling and Dispatch] --> JOBS
    DISP --> WORK[Workforce] --> USERS
  end
  subgraph P4[Phase 4]
    FIELD[Field Operations] --> DISP
  end
  subgraph P5[Phase 5]
    PORTAL[Portal API] --> JOBS
    PORTAL --> TICK[Complaints]
    TICK --> JOBS
  end
  subgraph P6[Phase 6]
    CONTR[Contracts and SLA] --> JOBS
    INV[Inventory] --> JOBS
    QUOTE[Quotations] --> JOBS
    BILL[Billing] --> QUOTE
    BILL --> INV
    REP[Reports] --> BILL
    REP --> CONTR
    REP --> WORK
  end
  subgraph P7[Phase 7]
    WA[WhatsApp] --> NOTIF
    AI[AI] --> LEADS
    AI --> DISP
  end
```

**Keeping it free of cycles**

- Completing a job affects contracts, stock and SLA clocks, but Jobs must not call those modules. Jobs defines an interface they implement for work that must happen in the same transaction, such as visit consumption. Everything else reacts to outbox events.
- Notifications defines a channel interface. WhatsApp implements it.
- Quotations and Billing hold job IDs. Jobs never imports them.
- A CI import rule enforces the map (task P1-15).

## 3. Phases and acceptance criteria

Approved reading (ADR-021): both columns must pass. The Revision 4 implementation gate applies to each phase's own schema.

| Phase | Revision 3 "done when" | Revision 4 exit criteria |
| --- | --- | --- |
| 1. Foundation and security | Cross-tenant tests are refused; every role matches the matrix; a repeated request has one effect | Tests run under real runtime logins; cross-tenant access and unauthorised mutations are refused |
| 2. CRM and field operations API | A lead converts to customer and job; overlapping and stale writes are refused | Lead conversion is idempotent; cross-customer asset links and invalid transitions are rejected |
| 3. Admin dashboard, dispatch and scheduling | A dispatcher runs a full day in English and Arabic | Conflicting assignments and assignments during approved leave are refused |
| 4. Field worker app | A job is finished in flight mode and syncs once, including after forced retries | Offline work survives app closure and session expiry; recovery and sync are verified |
| 5. Customer portal | A customer approves work with no password; cross-customer access is attempted on every portal endpoint and refused | Cross-customer IDOR tests fail safely on every portal endpoint |
| 6. Commercial operations | Stock, tax and invoice totals reconcile | Stock, payment, invoice and SLA calculations reconcile under concurrency tests |
| 7. WhatsApp and AI | Replayed webhooks have no extra effect; no AI change without approval | Replayed events have no duplicate effect; AI cannot write core records without approval |

**Before any phase is marked complete:** all its tasks merged, its tests green in CI, migrations run on an empty and a populated database, RBAC seed matches the matrix, OpenAPI reviewed, security suite green, deferred items recorded and approved by you.

## 4. Test strategy

Testing is a release gate (§10). PostgreSQL is used wherever the database matters; SQLite is not.

| Level | Covers | Runs |
| --- | --- | --- |
| Unit | Transitions, permission and scope resolution, request hashing, rounding and tax, SLA hours, stock and visit rules | Every push |
| Integration | Real PostgreSQL and Redis with runtime logins: RLS, keys, triggers, services, workers | Every push |
| Concurrency | Parallel transactions on the operations below | Every push |
| Security | Tenant, customer and role access; tokens; uploads; grants | Every push |
| Contract | OpenAPI matches the implementation | Every push |
| Migration | Empty database, and upgrade of a populated one | When migrations change |
| E2E | Browser flows below | Merge to main and before release |
| Device | Offline behaviour on real iOS and Android phones | Phase 4 onward, before release |
| Restore drill | Backup restores and passes checks | Before production, then regularly |

**Concurrency cases:** duplicate key, overlapping assignment, last admin, lead conversion, document numbers, stock use, reservation, payment and refund, visit consumption, AI approval, webhook replay. Each uses real parallel connections and asserts the final state, not only the errors.

**Security suites**

| Suite | Method |
| --- | --- |
| Cross-tenant | Two seeded tenants; every table and route is tried with the other tenant's IDs |
| Role matrix | Every staff route called as every role, anonymous and portal |
| Portal IDOR | Two customers in one tenant; routes are discovered, so new ones cannot be skipped |
| Token confusion | Staff token on portal, portal on staff, expired, revoked, reused refresh |
| Database roles | Grants compared with an expected list; missing context returns nothing |
| Uploads | Wrong type, oversize, bad checksum, another job's ID |

**E2E flows (§10.3):** lead to customer to job; dispatch and reassignment; offline completion and sync; quote and extra-work approval; complaint to resolution; invoice and partial payment; role restrictions. The Phase 3 dispatcher day runs in English and Arabic.

**Rules:** each module ships with its tests. Test data is created by factories in test code only and never ships in production code. Time, timezone and IDs are controllable. Every task's "done when" is an automated test unless stated.

## 5. Tasks

Size is relative scope, not time: **S** one endpoint group or table set · **M** several with business rules · **L** should be split further when its phase is planned. "Needs" lists tasks and decisions.

### Readiness

| ID | Task | Needs | Done when |
| --- | --- | --- | --- |
| R-01 | Decide the remaining Phase 1 items: PO-02, PO-13 to PO-17, PO-22. ADR-011 to ADR-019 and ADR-021 were approved on 2026-12-22 | You | Decision log updated |
| R-02 | Rename `docs/CORE_FIELD_ARCHITECTURE.md.md` to the name `CLAUDE.md` uses | You | Links resolve |
| R-03 | Make the first commit and settle the branch name: the checkout is on `master`, `main` is expected | You | One default branch |
| R-04 | Get Docker running for local PostgreSQL, Redis and storage | - | Containers start |

### Phase 1: foundation and security

| ID | Task | Size | Needs | Done when |
| --- | --- | --- | --- | --- |
| P1-01 | Repository skeleton, TypeScript, lint, test runner, README, `.env.example` | S | ADR-012, ADR-013 | Build, lint and an empty test run pass |
| P1-02 | Docker Compose: PostgreSQL 16, Redis, S3-compatible storage | S | P1-01, R-04 | A clean checkout starts with one command |
| P1-03 | CI: build, lint, tests with services, dependency and secret scan | S | P1-02 | A failing test blocks merge |
| P1-04 | Migration runner and 001: extensions, roles, RLS function | M | P1-02, ADR-011, ADR-016, ADR-018 | Runs twice on one server without error |
| P1-05 | Database test harness using runtime logins; RLS and grant coverage checks | M | P1-04 | A deliberately unprotected table fails CI |
| P1-06 | Prove the backfill, orphan-check and upgrade pattern under forced RLS | S | P1-05 | A backfill that misses rows fails loudly |
| P1-07 | 002 and 003: tenants, tax, users, roles, sessions | M | P1-05, PO-14 | Isolation tests pass on each table |
| P1-08 | 004: audit, idempotency, sequences | M | P1-07 | Audit update, delete and truncate are refused |
| P1-09 | 005: signup and lookup functions | S | P1-08, ADR-017 | Signup works with the audit check in place; functions leak nothing else |
| P1-10 | 006: auth tokens, outbox, tenant enumeration | S | P1-08, ADR-014, ADR-015 | Only the worker role can list tenants |
| P1-11 | 007: workflows, forms, job types | S | P1-07 | §2.1 unique keys exist and are tested |
| P1-12 | 008: permission seed and code catalogue | S | P1-07, PO-17 | Database, code and matrix agree |
| P1-13 | API kernel: configuration, request IDs, error envelope, validation, safe logging, health | M | P1-01 | Error and log redaction tests pass |
| P1-14 | Tenant resolution and tenant-scoped transactions | M | P1-09, P1-13, PO-02 | Parallel requests for two tenants on a small pool never mix |
| P1-15 | Guards, `@Requires`, scopes, route test, module import rule | M | P1-12, P1-14 | An undeclared route fails the build |
| P1-16 | Staff login, refresh rotation, reuse detection, logout, CSRF, rate limits | M | P1-15, PO-15 | Token suite passes |
| P1-17 | Email adapter; signup and verification | M | P1-10, P1-14, PO-16, PO-22 | Reserved and duplicate slugs refused; abuse limits work |
| P1-18 | Password reset and staff invitation | S | P1-16, P1-17, PO-14 | Tokens are single-use and expire; no account disclosure |
| P1-19 | User and role management with last-admin protection | M | P1-15 | Two parallel demotions leave one admin |
| P1-20 | Idempotency layer | M | P1-08, P1-14 | Repeat, parallel repeat, changed body and rollback cases pass |
| P1-21 | Audit service and viewer | S | P1-15 | Actor types are correct; listed Phase 1 actions are recorded |
| P1-22 | Tenant settings, tax rates, currency, role labels | M | P1-15 | One default tax; label fallback works |
| P1-23 | AC/HVAC template copied at signup | S | P1-11, P1-17 | A new tenant has editable copies |
| P1-24 | Queue, outbox relay, worker context, cleanup sweep | M | P1-10, P1-14 | Killing the relay loses no event; workers respect RLS |
| P1-25 | OpenAPI generation and contract test | S | P1-16 to P1-22 | Drift fails CI |
| P1-26 | Phase 1 gate: full matrix, cross-tenant, concurrency, upgrade run | M | All above | Exit criteria met, then submitted for your approval |

### Phase 2: CRM and field operations API

| ID | Task | Size | Needs | Done when |
| --- | --- | --- | --- | --- |
| P2-01 | 009: customers, leads, activities, assets | M | PO-03, PO-18, PO-21 | Isolation and constraint tests pass |
| P2-02 | Customers and assets API with archiving | M | P2-01 | Scopes and archived filtering tested |
| P2-03 | CSV import in the worker | M | P2-02 | Bad rows reported; a re-run creates no duplicates |
| P2-04 | Leads and activity timeline | S | P2-01 | Timeline cannot be edited |
| P2-05 | 010: jobs and related tables | M | P2-01, PO-04, PO-19, PO-33 | Cross-customer asset and wrong-workflow status refused |
| P2-06 | 011 and transition engine | M | P2-05 | Every invalid move refused; event written with the change |
| P2-07 | Workflow, form and job type management | M | P2-06 | Finished jobs keep their form version |
| P2-08 | Jobs API: create, edit, reopen, exceptions | M | P2-06 | Stale versions get 409 |
| P2-09 | Assignments | M | P2-08 | Parallel overlaps: exactly one succeeds |
| P2-10 | Lead conversion | M | P2-04, P2-08 | Parallel and repeated conversion creates one result |
| P2-11 | Files and attachment verification | M | P2-08, G-24 | Bad type, size or checksum never becomes `stored` |
| P2-12 | Form responses and extra work | M | P2-08, PO-19 | Self-approval refused |
| P2-13 | Phase 2 gate | S | All | Exit criteria met |

### Phase 3: admin dashboard, dispatch and scheduling

| ID | Task | Size | Needs | Done when |
| --- | --- | --- | --- | --- |
| P3-01 | Web app shell: sign-in, permission-aware navigation, CSP | M | Phase 2 | Role access E2E passes |
| P3-02 | Translations and right-to-left layout | M | P3-01, PO-31 | No hard-coded text; both directions checked |
| P3-03 | 012 and Workforce API: shifts, leave, attendance | M | PO-07, PO-32 | One open attendance; leave rules tested |
| P3-04 | Availability check on assignment | M | P3-03 | Approved leave refuses assignment, even in parallel |
| P3-05 | CRM screens | M | P3-01 | Lead-to-job E2E passes |
| P3-06 | Settings, users and template screens | M | P3-01 | Admin tasks need no API tool |
| P3-07 | Dispatch list and calendar | L | P3-04 | Reassignment E2E passes |
| P3-08 | Dispatch map; route suggestions are advisory | M | P3-07, PO-34 | Suggestions never change an assignment |
| P3-09 | Dashboard | S | P3-05 | Numbers match the database |
| P3-10 | Phase 3 gate: a full dispatcher day in both languages | S | All | Exit criteria met |

### Phase 4: field worker app

| ID | Task | Size | Needs | Done when |
| --- | --- | --- | --- | --- |
| P4-01 | 013 and device registry | M | ADR-023 | Revoked device cannot refresh or sync |
| P4-02 | Installable app, sign-in, local database with versioned upgrades | M | P4-01, PO-12 | Works offline; upgrade keeps a waiting outbox |
| P4-03 | Outbox engine | L | ADR-022 | Forced-retry suite passes |
| P4-04 | Download and change feed | M | P4-02, PO-06 | Reassigned jobs are removed safely |
| P4-05 | Job queue, status changes, checklist and merge | M | P4-03 | Merge rules tested |
| P4-06 | Photos and resumable upload | M | P4-03 | Survives app closure |
| P4-07 | Signature with approval snapshot | M | P4-06, ADR-024 | Price change after signing is held |
| P4-08 | Asset scan, survey readings, extra work | M | P4-05 | Works offline |
| P4-09 | Session expiry, revocation and logout protection | M | P4-03 | No captured work is lost |
| P4-10 | Review queue API and supervisor screen | M | P4-03 | Held work can be applied or rejected with a reason |
| P4-11 | Phase 4 gate, including real devices | M | All | Exit criteria met |

Stock usage waits for inventory unless PO-20 says otherwise.

### Phase 5: customer portal

| ID | Task | Size | Needs | Done when |
| --- | --- | --- | --- | --- |
| P5-01 | 014, magic links, portal sessions and guard | M | PO-03, PO-22 | Revoking a link ends its sessions |
| P5-02 | IDOR suite that discovers portal routes | S | P5-01 | A new unprotected route fails CI |
| P5-03 | Job status and report | M | P5-01 | Uses categories, not labels |
| P5-04 | Extra-work approval | S | P5-01, PO-19 | Approval applies only to the version shown |
| P5-05 | 015 and ticket submission | M | PO-11 | Customer is recorded as the actor |
| P5-06 | Portal web app in both languages | M | P5-03 | Approval E2E passes |
| P5-07 | Phase 5 gate | S | All | Exit criteria met |

### Phase 6: commercial operations

| ID | Task | Size | Needs | Done when |
| --- | --- | --- | --- | --- |
| P6-01 | Money and tax calculation library | M | PO-01 | Rounding tests pass for 0 to 3 decimals |
| P6-02 | Contracts and visit consumption | M | PO-05, PO-26 | Retry or parallel completion uses one visit |
| P6-03 | Quotations with revisions and portal approval | M | P6-01, PO-19 | Self-approval and stale approval refused |
| P6-04 | Items, locations and ledger | M | PO-10, PO-24 | Parallel use never goes negative |
| P6-05 | Reservations | S | P6-04, PO-08 | Available equals on hand less active reservations |
| P6-06 | Purchase orders and receiving | M | P6-04 | Partial receipts reconcile by line |
| P6-07 | Offline stock use and storekeeper holds | M | P6-04, P4-10 | Negative use is held, not lost |
| P6-08 | Invoices: draft, issue, void, lines, portal view | L | P6-01, PO-23, ADR-020 | Lines and header reconcile; issued invoices are fixed |
| P6-09 | Payments | M | P6-08, PO-09 | Parallel payments never exceed the balance |
| P6-10 | Credit notes and refunds | M | P6-09, PO-23 | Separate permission; repeat has one effect |
| P6-11 | SLA policies, calendars, clocks, escalation | L | PO-25 | Holidays, pauses and time zones tested |
| P6-12 | Ticket management | M | P5-05 | Complaint E2E passes |
| P6-13 | Notifications and reminders | M | PO-22 | Each reminder is sent once |
| P6-14 | KPI and workforce reports, CSV exports | L | PO-27 | Definitions shown; totals reconcile |
| P6-15 | Phase 6 gate | M | All | Exit criteria met |

### Phase 7: WhatsApp and AI

| ID | Task | Size | Needs | Done when |
| --- | --- | --- | --- | --- |
| P7-01 | Channels, webhook intake, sweeper | M | PO-30 | Replay and bad signature have no effect |
| P7-02 | Outbound messages, templates, throttling, delivery status | M | P7-01 | Status only moves forward |
| P7-03 | Bot | L | P7-02, PO-30 | Limited senders are stored but not processed |
| P7-04 | AI role, suggestion pipeline and scoring | M | PO-30, C-24 | AI login cannot write core tables |
| P7-05 | Review and approval | M | P7-04 | Stale, expired and unauthorised accepts refused |
| P7-06 | Phase 7 gate | S | All | Exit criteria met |

### Production readiness

Required by §11 but outside the seven phases. Start hosting decisions (PO-28, PO-29) early.

| ID | Task | Done when |
| --- | --- | --- |
| OPS-01 | Separate environments, secret manager, migration identity | Runtime cannot run migrations |
| OPS-02 | Encrypted backups, point-in-time recovery, storage versioning | A restore drill meets the agreed RPO and RTO |
| OPS-03 | Metrics and alerts from §11.2 | Test alerts arrive |
| OPS-04 | Health checks, graceful shutdown, worker draining, rollback guide | A deploy loses no requests or jobs |
| OPS-05 | Independent security review | Findings fixed or accepted by you |

## 6. Order and parallel work

Phases run in order. Within Phase 1, the critical path is P1-01, 02, 04, 05, 07, 08, 09, 14, 15, 16. P1-13 can run beside the migrations. `CLAUDE.md` asks for one module at a time, so parallel work needs your approval.

## 7. Main risks

| Risk | Response |
| --- | --- |
| Isolation bug reaches production | Runtime-login tests from P1-05, before features exist |
| Late business answers force schema changes | Decisions are tied to phases in the register |
| Offline sync is underestimated | API rules built and tested in Phases 1 and 2; real devices in Phase 4 |
| Phase 6 is very large | Split by task; tax rules wait for PO-01 |
| Portal phase stalls on commercial tables | PO-20 |
| Architecture SQL has not been run | P1-04 to P1-12 run and test it piece by piece |
