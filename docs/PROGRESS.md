# Progress

Last updated: 2026-12-23

## Current state

**Phase 2 (core operations API) is complete**, accepted by the product owner on 2026-12-22.

**Phase 3 (admin web app) is complete**, accepted by the product owner on 2026-12-22. The Arabic
wording has not yet had a native-speaker review; it stays open as a follow-up. It passed CI and is
not merged.

**Phase 4 (field worker app): built and tested on this machine; the phase is not complete.** It
has not been tried on real phones, which its gate requires (P4-11), and it is pushed on
`phase-3`, where it passed CI, but not merged.

**Phase 5 (customer portal) is complete**, approved by the product owner on 2026-12-22. The
portal is at `/portal/` on each company's own address. Customers can approve extra work from a link
with no password. It is pushed and passed CI. Approved with these still open: its choices under
"To confirm" are not yet confirmed, it has not been tried on real phones or with real email
delivery, and its Arabic wording needs review (rows
in [ARABIC_REVIEW.csv](ARABIC_REVIEW.csv) starting `portal`; the email text is in `messages.ts` of the
notifications module).

**Phase 6 (commercial operations): conditionally accepted** by the product owner on 2026-12-23. The conditions: no
claim of UAE or Indian tax compliance; no tax invoicing in production until an accountant has approved the tax
configuration; all financial controls stay; the limitations are recorded. The product enforces the
second condition: no invoice with tax can be issued until an administrator records an accountant's approval of
exactly the settings in use. No such approval exists yet. In the
tests, stock, tax and invoice totals reconcile with no difference. It is not merged and not on the
development database. **Core Field supplies no tax rates or rules and claims no
tax, accounting or e-invoicing compliance** for the UAE or India. There is no live payment gateway.

**Phase 7 (WhatsApp and AI): built and passed CI, but not yet accepted** (decision of 2026-12-23). Six requirements have to
be met first; they are planned in [PHASE7_COMPLETION_PLAN.md](PHASE7_COMPLETION_PLAN.md), which is approved.
The decision is in [PHASE6_7_ACCEPTANCE.md](PHASE6_7_ACCEPTANCE.md), section 8. In the tests,
replayed webhooks have no further effect, no AI proposal changes anything until a permitted person accepts it, and
every one is in the audit trail. It has only talked to stand-ins: **no real WhatsApp message has been sent and
the real AI model has not been asked**, as that needs your Meta app and API key. It is not merged.

**Security and production readiness audit (2026-12-23): not ready for production.** Commit `b2e1da4` was reviewed in 22 areas;
the audit itself changed no code. No critical finding, 4 high, 14 medium, 7 low. No way to another company's data was found.
The remediation plan in [SECURITY_AUDIT.md](SECURITY_AUDIT.md), section 8, was approved on 2026-12-23. **Step 1 (SA-01, SA-02,
SA-05, SA-09) is built, tested and pushed; its CI result is not recorded yet.** Steps 2 to 7 have not started. Two high findings remain: backup and
production configuration.
See also [PRODUCTION_CHECKLIST.md](PRODUCTION_CHECKLIST.md) and [DEPLOYMENT_GUIDE.md](DEPLOYMENT_GUIDE.md).

## Phases

| Phase | Status |
| --- | --- |
| Architecture review and planning | Done |
| 1. Foundation and security | Complete (confirmed by the product owner) |
| 2. CRM and field operations API | Complete (accepted by the product owner) |
| 3. Admin dashboard, dispatch and scheduling | Complete (accepted by the product owner); Arabic review open |
| 4. Field worker app | In progress: built and tested locally; real phones, Arabic review and acceptance open |
| 5. Customer portal | Complete (approved by the product owner); Arabic review and real-device checks still open |
| 6. Commercial operations | Conditionally accepted (by the product owner, 2026-12-23); tax invoices are locked until an accountant approves the tax configuration; payment gateway and Arabic review open |
| 7. WhatsApp and AI | In progress: built, passed CI, **not yet accepted**; opt-in built and passed CI; deletion and retention built and pushed, CI failed; Arabic review, trials with Meta and Anthropic, AI limits open |

A phase is marked complete only after its exit criteria pass and you approve it.

## What Phase 2 contains

| Module | What it does |
| --- | --- |
| `customers` | Customers, contacts, locations, archive, duplicate warning on phone or email |
| `assets` | Customer equipment with per-company codes |
| `crm` | Leads, assignment, follow-up, append-only activity timeline, conversion |
| `imports` | CSV lead and customer import, run by the worker, with a per-row report |
| `workflows` | Workflows, statuses, allowed transitions, versioned forms, job types, AC/HVAC template |
| `jobs` | Jobs, transitions, history, exceptions, assignments, form answers, attachments, extra work |

Migrations 007 (customers, assets, leads, imports) and 008 (jobs and everything on them). 008
also gives companies that already exist their default workflow transitions.

Other changes: a `Storage` service for S3-compatible storage; the development storage
service now requires credentials; the proxy accepts 11 MB bodies.

## Rules the code enforces

- A lead converts once, in one transaction. A retry with the same key replays the answer.
- A job status belongs to the workflow of its job type, enforced by foreign keys. Status
  categories cannot change. Lists filter by category, never by a company's own label.
- A job moves only along a configured transition, or by an administrator reopening it.
- One person cannot have overlapping assignments, enforced by an exclusion constraint.
- Writes to jobs, leads, customers, assets, workflows and extra work carry the version they
  were based on.
- A job keeps the form version it was created with.
- Every status change and cancellation is written to the audit log.
- A signature ends when extra work is approved or the description, asset or job type changes.
- Seeing a job does not include extra work or exception details; those need their own permission.
- Attachments are stored only after size, type (from the bytes) and SHA-256 match.

## Verification (2026-12-22, local machine)

| Check | Result |
| --- | --- |
| Lint, typecheck, build | Pass |
| Unit, web, integration and security tests | 200 of 200 pass |
| Migrations 001 to 008 on a clean PostgreSQL 16 | Pass; database checks pass |
| Upgrade of a populated database from 006 to 008 | Pass |
| Compiled API and worker against a throwaway database | Start; health check answers |
| Docker images `api` and `web` | Build |
| Running development stack | **Not updated**: its database is still at migration 006 |
| CI on GitHub, commit `3d3d132` | [Pass](https://github.com/Bineesh627/Field-CRM/actions/runs/51046866712): lint, typecheck, build, tests, dependency and secret scans, images |

## Test coverage requested for Phase 2

| Area | Tests |
| --- | --- |
| Lead conversion, duplicate and parallel retries | `tests/integration/crm.spec.ts` |
| Cross-tenant access | `tests/security/field-isolation.spec.ts`, `database-isolation.spec.ts` |
| Workflow and status consistency, invalid transitions, stale writes, overlaps | `tests/integration/jobs.spec.ts` |
| Upload validation | `tests/integration/uploads.spec.ts`, `modules/jobs/execution.spec.ts` |
| CSV failures and duplicates | `tests/integration/imports.spec.ts`, `modules/imports/csv.spec.ts` |
| Every role on every route | `tests/security/roles-and-routes.spec.ts` |

## What Phase 3 contains so far

The inventory of pages, routes, components and APIs is in [PHASE3_PLAN.md](PHASE3_PLAN.md).

| Area | Screens |
| --- | --- |
| Access | Signup, sign-in, password reset, invitation, session expiry, sign-out across tabs |
| Operations | Dashboard, leads, customers, equipment, jobs, dispatch board, calendar, map |
| Configuration | Workflows, job types, form builder |
| Administration | Staff, roles and role names, company, tax and currency, localization, audit history |

English and Arabic throughout, with the layout mirrored in Arabic. Times are shown and entered in
the company's time zone. Menus and buttons follow the user's permissions; the API still decides.

Server additions, all reads: `GET /api/v1/dashboard`; sorting on the job, customer, lead and
equipment lists; job list search and filters, with bookings and, for callers who may see all
customers, customer name and site; audit log filters; company time zone, locale and currency on
`GET /api/v1/me`. No migration was added for those. Scheduling later added migration `009_workforce.sql`.

### Verification of Phase 3 (2026-12-22, local machine)

| Check | Result |
| --- | --- |
| Lint, typecheck, build | Pass |
| Unit, web, integration and security tests | 234 of 234 pass |
| Browser journeys (`npm run test:e2e`, Edge) | 11 of 11 pass |
| Docker images `api` and `web` | Build |
| Dependency audit (`npm audit --audit-level=high`) | No vulnerabilities |
| Secret scan of the changes | Pattern search finds none; the CI `scan` job passed |
| Development database | Not touched; still at migration 006, so migration 009 is not applied to it |
| CI on GitHub, commit `74d4221` | Pass: `verify` (with the browser journeys), `scan` and `images` ([run](https://github.com/Bineesh627/Field-CRM/actions/runs/51074008554)) |
| Running development stack | **Not updated** |

The journeys cover a dispatcher's day in English and in Arabic (new customer, two jobs, booking,
a refused double booking, reassignment, calendar, map, exception), company setup and invitation,
session handling, lead to customer to job, and every signed-in screen at desktop and tablet width
in both languages.

### Open after acceptance

A native speaker reviews the Arabic, using [ARABIC_REVIEW.csv](ARABIC_REVIEW.csv) (P3-02).
The limits below were accepted with the phase.

### Not built or limited

- **A dispatcher cannot move or cancel a job** (rule 1 below), so their day ends at booking and
  raising exceptions.
- **No base map.** Accepted for Phase 3 (PO-34): sites are plotted by position only, and a paid
  map service is left for later. No live technician positions (PO-07).
- The suggested visit order uses straight-line distance. It keeps the first open visit first,
  ignores appointment times and changes nothing.
- No screen for CSV import or for uploading attachments.
- The dispatch board has no drag and drop.
- The Arabic wording has not been reviewed by a native speaker. What companies type, including the
  starter template, stays as typed.
- Browser journeys run against `vite preview` with the headers read from the proxy's
  configuration, not against nginx itself. A map tile host would need adding to `img-src`.

## What Phase 4 contains

The field app is at `/field/` on each company's own address. The design and where the code is:
[OFFLINE_SYNC.md](OFFLINE_SYNC.md). Migration `010_field_sync.sql`.

| # | Requested | Built |
| --- | --- | --- |
| 1 | Secure staff login | The existing sign-in, bound to the phone. Only roles that do field work |
| 2, 3 | Job queue, details, customer | Own jobs for the next 7 days, with contact, address and a link to the phone's maps app |
| 4 | Asset lookup and scanning | Camera or typed code; searches the phone, then the server; checks that it is the job's equipment |
| 5, 6 | Checklist, readings | Every field type of the form builder; free readings with a unit |
| 7 | Before and after photos | Reduced and cleaned of location data |
| 8 | Extra work requests | With price; the office decides |
| 9 | Signature | Shows the scope and approved prices, and stores them with it |
| 10 | Survey | 1 to 5 and a comment, can be skipped |
| 11 | Completion | Shown as "not confirmed" until the server has it |
| 12 to 14 | Outbox, background sync, retry, conflicts | Including a choice between both answers, and "send to a supervisor" |
| 15 | Checksum, deduplication | SHA-256 on both sides; the same picture is refused twice |
| 16 | Devices | Registered at sign-in; administrators block them under Staff, Phones |

Admin app additions: **Held work** (administrators and supervisors), **Phones**, and readings and the
survey on a job.

### The requested test scenario

All ten steps run in a browser in `e2e/field-offline.spec.ts`. The connection is really cut, the
browser is closed and started again offline, the first answer to every write is lost after the server
acted, and two windows are made to sync repeatedly. The server then holds one completed job with
exactly five status changes, three files, one reading, one survey, one extra work request and one
saved checklist. Further journeys cover conflicts, sending with the app closed, a
blocked phone, and scanning a QR code with a (simulated) camera while offline.

### Verification of Phase 4 (2026-12-22, local machine)

| Check | Result |
| --- | --- |
| Lint, typecheck, build | Pass |
| Unit, web, field, integration, security and sync tests | 292 of 292 pass |
| Browser journeys (Edge) | 16 of 16 pass, five of them for the field app |
| Docker images `api` and `web`; field app served by nginx | Both build; nginx answers `/field/`, its deep links, service worker and manifest with the intended headers |
| Dependency audit (`npm audit --audit-level=high`) | No vulnerabilities |
| CI on GitHub, commit `14090cd` | Pass: `verify` (with the browser journeys), `scan` and `images` ([run](https://github.com/Bineesh627/Field-CRM/actions/runs/51111002563)) |
| Real Android and iOS phones | **Not tested** |
| Development database and running stack | Not touched; migrations 007 to 010 are not applied to them |

Two faults were found and fixed while testing: opening the app offline from its Jobs page would have
failed after a reload, and a colleague signing in during a running sync could have had the first
person's work sent under their name. Both have tests.

### Limits of Phase 4

- **iOS has no Background Sync**: work is sent only while the app is open. iOS may also clear the storage
  of an app that is not installed.
- **Bar codes** need a browser with its own reader (Chrome on Android). Elsewhere the camera reads QR codes
  only, and codes can be typed. The browser's own reader has not been tested: desktop Edge has none.
- **No app PIN**, as decided. Whoever can unlock the phone can open the app.
- **Real phones need HTTPS.** Installing, offline use and the camera do not work over plain HTTP.
- A blocked phone stays blocked for that person until the browser's site data is cleared. They
  can save unsent work to a file first; that file is not encrypted, and no screen imports it.
- If the app is closed at the very moment its session is renewed, the worker may have to sign in again.
  No work is lost.
- Raising an exception from the phone is not built; it was not in the request.
- Supervisors cannot block phones: the matrix leaves that open.
- Declared files that never arrive for held work stay listed as "on the way". Nothing removes them.
- The Arabic wording of the new screens also needs the native review. It has been added to
  [ARABIC_REVIEW.csv](ARABIC_REVIEW.csv); rows starting with `field:` are the field app.

### To confirm

- Accepting held work adds what is missing but never changes the job's status; somebody then moves the job.
- An administrator may decide on held work they sent themselves; it is audited.
- Readings and surveys cannot be edited. A wrong reading is followed by a new one.

## What Phase 5 contains

Migration `011_customer_portal.sql`. The architecture calls it 009; 009 and 010 were already used.

| # | Requested | Built |
| --- | --- | --- |
| 1, 2 | Magic-link access, expiring and revocable | A link staff copy or email from the customer's page. Seven days by default, 30 at most. Only its hash is kept. Revoking it ends the visits it opened |
| 3 | Separate session management | Own signing key, audience, cookie and session table; one hour by default (`PORTAL_SESSION_TTL_MINUTES`) |
| 4, 5 | Live status, progress, technician updates | Status refreshed every 30 seconds; a timeline with technician names and no office notes |
| 6 | Work reports | Answers, photos, signature, readings and approved extra work, once the job is finished; printable |
| 7 | Approvals | Approve or decline extra work, with the price shown again before confirming |
| 8 | Invoice and payment status | Read only; unpaid, part paid, paid, overdue and void are worked out by the server |
| 9 | Service history | Finished and cancelled jobs |
| 10 | Renewal and service requests | Customers send them; staff answer them under **Customer requests** |
| 11 | Feedback | 1 to 5 and a comment, once per finished job; shown on the job to staff |

**Security.** Every portal route is `/portal/v1/*` and carries `PortalGuard`; no staff guard runs on it.
Requests take no customer or company ID: both come from the session, and a body that names one is
refused. Every query filters by both, and a second, restrictive row-level security policy per customer
repeats that in the database (`app.customer_id`). Records of others answer 404. The design is in
[SECURITY_MODEL.md](SECURITY_MODEL.md).

### Verification of Phase 5 (2026-12-22, local machine)

| Check | Result |
| --- | --- |
| Lint, typecheck, build | Pass |
| Unit, web, field, portal, integration, security and sync tests | 336 of 336 pass |
| Portal security tests | Every `/portal/v1/*` route attacked across customers and companies; a route without an attack fails the run. Checked that removing the isolation makes them fail |
| Browser journeys (Edge) | 17 of 17 pass, including a link opened on a phone-sized screen |
| Docker image `web`; portal served by nginx | Builds; `/portal/` has its own headers and `/portal/v1` goes to the API |
| CI on GitHub, commit `14090cd` | Pass: `verify` (with the browser journeys), `scan` and `images` ([run](https://github.com/Bineesh627/Field-CRM/actions/runs/51111002563)) |
| Real phones and real email delivery | **Not tested** |
| Migrations 009, 010 and 011 | Applied one at a time to a fresh database holding a company, a customer, a job and extra work: records kept, nothing left to apply on a second run, isolation and grant checks clean |
| Development database and running stack | Not touched; migration 011 is not applied to them |

To run it, add `PORTAL_JWT_SECRET` (32 characters or more, different from `STAFF_JWT_SECRET`) to `.env`.
The API and Docker Compose refuse to start without it.

### Limits of Phase 5

- Creating invoices, quotations and contracts came with Phase 6. A renewal is a kind of request.
- **A link is the only factor.** Whoever holds it acts as the customer until it expires or is revoked.
- **One portal identity per customer.** Contacts do not get their own links (PO-03).
- A link is emailed only to the customer's address, not to a contact's. No SMS or WhatsApp.
- Customers cannot upload files with a request, and requests have no message thread.
- Staff are not notified of a new request or an approval; they see it on screen.

### To confirm

- **Only administrators and supervisors may give portal access** (`portal.manage`). Anyone holding a
  link can approve work, so wider access would let someone approve their own extra work.
- Requests are handled by the roles that can create a job.
- A customer can approve any pending extra work, without staff approving first. Staff can still decide
  it; the first decision stands (PO-19).
- Portal emails carry English and Arabic text, as customers have no language setting.

## What Phase 6 contains

Migrations `012_commercial.sql` and `013_sla_reminders_exports.sql`. The request and Revision 4 call them
010 and 011; those numbers were already used by the field app and the portal.

| # | Requested | Built |
| --- | --- | --- |
| 1 to 3 | Quotations, revisions, approvals | A sent revision never changes; a change makes a new one. Staff or the customer (portal) approve the newest. Nobody approves their own, except an audited administrator |
| 4, 5 | Contracts and entitlements | A number of visits in a period, for chosen equipment. Only a completed job uses a visit; reopening gives it back. Due visits are listed and created with one click |
| 6 | SLA clocks and escalations | Response and resolution times per priority, working hours, holidays, pause on hold, one email per rule |
| 7 to 10 | Items, places, reservations, movements | An append-only ledger. Balances are locked, and the database refuses to go below zero |
| 11, 12 | Purchase orders and goods receipts | Received in parts, never more than ordered |
| 13 to 15 | Invoices, lines, tax, rounding | Numbered at issue, then fixed. Each line keeps its tax parts. The database refuses an invoice that does not add up |
| 16, 17 | Payments, credit notes, refunds | Part payments, never above the balance. Credit by line and quantity. A payment event has one effect however often it arrives |
| 18 | Payment reminders | By email, by rule or by hand |
| 19 | CSV exports | Written by the worker, audited, kept seven days |
| 20 | Reports | Operations, sales, finance, stock and personal, with the definition beside each figure and a reconciliation of the finance and stock figures |

Also: used parts can be recorded offline in the field app, and customers read and answer quotations and
see their contracts in the portal.

### The requested tests

| Requested | Where |
| --- | --- |
| Stock reservation and release; concurrent stock use; purchase order and goods receipt | `tests/integration/inventory.spec.ts` |
| Invoice calculation; tax rounding; part payments; payment retries; refunds and credit notes | `tests/integration/billing.spec.ts`, `apps/backend/src/kernel/money.spec.ts` |
| Contract entitlements; SLA escalation | `tests/integration/contracts-sla.spec.ts` |
| Financial report reconciliation, also with a deliberately damaged invoice, which is reported | `tests/integration/reports.spec.ts` |
| Isolation between companies and customers | `tests/security/commercial-isolation.spec.ts`, `portal.spec.ts`, `database-isolation.spec.ts` |
| Parts used offline, with lost answers | `tests/sync/parts.spec.ts` |
| Offer, approval, invoice, payment, credit note, refund and both reports, in a browser | `e2e/screens.spec.ts` |

### Verification of Phase 6 (2026-12-22, local machine)

| Check | Result |
| --- | --- |
| Lint, typecheck, build | Pass |
| Unit and app tests | 127 of 127 pass |
| Integration, security and sync tests | 358 of 358 pass, with those added by the validation below |
| Browser journeys (Edge) | 18 of 18 pass; every new screen in both languages, on desktop and tablet |
| Stock, tax and invoice totals | Reconcile with no difference, in the API tests and in the browser journey |
| Migrations 001 to 013 | Apply to an empty database, and to one holding companies from migration 006 |
| CI on GitHub, commit `95e3f07` | Pass: `verify` (with the browser journeys), `scan` and `images` ([run](https://github.com/Bineesh627/Field-CRM/actions/runs/51141499945)) |
| Real phones, real email | **Not tested** |
| Development database and running stack | Not touched; 012 and 013 are not applied to them |

Found and corrected during this verification:

- The working-hours screen crashed for everyone, because of a wrong date behind the name of Saturday.
- Three tests were unreliable, not the code they test: one searched for digits that a random ID can
  contain, one copied an arbitrary invoice, and one checked all roles within a single time limit.

### Validation before the push (2026-12-23)

**Migration safety.** Migration 012 was run against throwaway databases holding invoices and payments of the
Phase 5 shape: six kinds, one at a time and all together. It refused each time, and every record, sum,
column, permission and history entry was the same before and after. The documented way through was run as
well: the archive was identical to the original, and the upgraded database passed the isolation and grant
checks. No applied migration was changed.

**Financial integrity.** Reviewed in the code and the database rules:

| Area | Finding |
| --- | --- |
| Transactions | Each command, its audit entry and its idempotency key commit together or not at all |
| Issuing | The invoice is locked; the number is part of the same transaction, so a refusal leaves no gap; the database refuses lines, taxes and totals that do not add up |
| Payments and overpayment | Worked out under the invoice lock, then checked again by the database. Eight at the same moment took no more than the balance |
| Credit notes and refunds | Never more than was invoiced, per line and in total, or than was paid. Pieces end on exactly the invoiced amount |
| Voiding | Only while nothing was paid or credited, enforced twice |
| Stock | One locked balance per item and place, which cannot go below zero; the ledger and the balances reconcile |
| Tax | No rate comes with the product, for the UAE, India or anywhere. A line without a tax choice is refused. Nothing in the product claims compliance, and the tax settings now say that rates are not checked |

**Two stock races were found, reproduced by tests and corrected.** Neither could make stock negative or touch
money. A reservation made at the moment its job ended stayed on the finished job. Stock could arrive at a place
or for an item at the moment it was being archived.

### Limits of Phase 6

- **No tax or invoicing compliance.** Rates, rules and required invoice fields for the UAE and India have
  to come from you or an accountant. Until then the invoices are plain commercial documents.
- **No payment gateway and no public webhook.** Staff record payments. The part that gives each
  provider event one effect is built and tested, but nothing outside can reach it.
- **Migration 012 stops if a database already holds invoices**, and changes nothing. The way through is in
  [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md) section 3.5. Old invoices are archived, not converted.
- Two people who record the same bank transfer as two payments are stopped only by the balance: the
  reference is not compared.
- SLA uses the server's time, so work finished offline counts when it arrives. A change of priority keeps
  earlier misses, and a change of working hours does not move clocks that are already running.
- A payment entered with an earlier date changes the reports of that period.
- Exports have English headings. Stock is not valued. Reminders and warnings go by email only.
- Requests cannot be assigned to a person or commented on (P6-12).

### To confirm

- No batch or serial tracking (PO-10).
- Only administrators adjust stock; purchase costs are recorded but stock is not valued (PO-24).
- First-time fix uses a 30-day window, and an arrival is on time within 15 minutes (PO-27).
- Only administrators may export data.

### Lock on invoices with tax (2026-12-23)

Condition 2 of the acceptance, built as step 1 of [PHASE7_COMPLETION_PLAN.md](PHASE7_COMPLETION_PLAN.md). Migration
`016_tax_approval.sql`; the design and its limits are in the plan.

| Check | Result |
| --- | --- |
| Tests written first | Failed on the code before: an invoice with tax was issued without any approval, by the API and by SQL |
| `tests/integration/tax-lock.spec.ts` | 23 of 23 pass, with eleven ways of changing the configuration |
| Unit and app tests | 148 of 148 pass |
| Integration, security and sync tests | 435 of 435 pass |
| Browser journeys | 20 of 20 pass |
| Books | Payments, credit notes, refunds and voiding work while the lock is closed, and the finance report agrees |
| Existing controls | Unchanged. Two billing tests now record an approval first; every check in them is kept |
| CI | Run 51188388114 on `342e84e` **failed**: `scan` and `images` passed, `verify` stopped at one WhatsApp test, so the browser tests did not run. The test took the last message sent to anyone for its own; the lock is not involved. Corrected in the test. Run 51190309811 on `ddefeb9` **passed**: `verify` with the browser tests, `images` and `scan` |

### WhatsApp opt-in (2026-12-23)

Requirement 1 for accepting Phase 7, built as step 2 of [PHASE7_COMPLETION_PLAN.md](PHASE7_COMPLETION_PLAN.md) after decision
D3. Migration `017_whatsapp_consent.sql`; the rules, how they are read and what is not covered are in the plan.

| Check | Result |
| --- | --- |
| Tests written first | All 20 failed on the code before. Two more were added while building |
| `tests/integration/whatsapp-consent.spec.ts` | 22 of 22 pass, also three times side by side |
| Unit and app tests | 150 of 150 pass |
| Integration, security and sync tests | 457 of 457 pass |
| Browser journeys | 21 of 21 pass, with a new one for consent in both apps |
| Existing controls | Tax approval, billing and migrations 001 to 016 unchanged. One WhatsApp test now records consent before it sends a template |
| CI | Run 51197337930 on `e5efeef` passed: `verify` with the browser tests, `images` and `scan` |

### Deletion and retention (2026-12-23)

Requirement 2 for accepting Phase 7, built as step 3 of [PHASE7_COMPLETION_PLAN.md](PHASE7_COMPLETION_PLAN.md) after decisions
D4 to D7. Migration `018_erasure_retention.sql`; how the decisions are read and what is out of reach are in the plan.

| Check | Result |
| --- | --- |
| `tests/integration/erasure.spec.ts` | 24 of 24 pass. A customer with a full history is searched for in every text column and in the file storage |
| Books | The finance and stock reports are identical before and after |
| Unit and app tests | 150 of 150 pass |
| Integration, security and sync tests | 481 of 481 pass. One, which lists the migrations, failed first and was brought up to date |
| Browser journeys | 22 of 22 pass, with a new one for holds, erasing and the retention setting. In the first full run the last one failed: the run signed in 51 times and the app allows 50 in 15 minutes. The tests now sign in less often; the limit is unchanged |
| Existing controls | Tax approval, consent and migrations 001 to 017 unchanged. Tests that list the migrations or the rights were extended |
| CI | Run 51211754431 on `b2e1da4` **failed**: `images` and `scan` passed; `verify` passed lint, types, build and `npm test`, then failed at the browser tests. Which test is not known yet. Open |

## What Phase 7 contains

Migrations `014_whatsapp.sql` and `015_ai_suggestions.sql`. The request calls them 012 and 013; those numbers were
already used by Phase 6 and are on GitHub, so they are not changed.

**WhatsApp**, through Meta's Cloud API:

| # | Requested | Built |
| --- | --- | --- |
| 1, 2 | Channels, lookup and verification | Each company enters its own number and token. It is used only after Meta has confirmed them; a number belongs to one company |
| 3, 7, 8 | Webhook, event storage, deduplication | Signature first, then one stored event per message and delivery step, processed by the worker in one transaction |
| 4, 6 | Sending and delivery status | A queue in the database. Status only moves forward |
| 5 | Templates | Loaded from Meta, where they are written and approved. Needed when the customer has not written for 24 hours |
| 9 | Rate limits | Per number for sending, per sender for the bot, per address for forged posts |
| 10 | Retries and dead letters | Five attempts for sending, three rounds of five for events. What is left waits for a person, who can try again |
| 11 | Bot sessions | A menu for known customers in English and Arabic: own open jobs, service request, fetch a person. Quiet once a person has written |
| 12 | Message history | By conversation and by customer |

Also: STOP and START words, and an inbox that shows who waits for an answer.

**AI**, with Claude and fixed rules:

| # | Requested | Kind | Accepting it |
| --- | --- | --- | --- |
| 1 | Lead scoring | Model | Saves the score on the lead |
| 2 | Lead summaries | Model | Adds a note to the lead |
| 3 | Communication drafts | Model | Sends the message, which can be changed first |
| 4 | Job summaries | Model | Marks it as read |
| 5 | Service recommendations | Model | Creates a new lead |
| 6 | Follow-up suggestions | Model and rule | Plans the follow-up |
| 7 | SLA risk alerts | Rule | Marks it as seen |
| 8 | Operational insights | Model, figures only | Marks it as read |

The safety rules asked for and how each is kept are in [SECURITY_MODEL.md](SECURITY_MODEL.md).

### The requested tests

| Requested | Where |
| --- | --- |
| Identical webhooks many times, in turn and at once; no duplicate messages or business effects | `tests/integration/whatsapp.spec.ts` |
| Isolation of channels between companies | The same, and `tests/security/database-isolation.spec.ts` |
| Rate limits and signature verification | `tests/integration/whatsapp.spec.ts` |
| Suggestions without approval change nothing: 21 tables compared before and after | `tests/integration/ai.spec.ts` |
| Approval, also five times at once; rejection; too late; record changed; missing right | `tests/integration/ai.spec.ts` |
| The AI login cannot change any table but its proposals | `tests/security/ai-role.spec.ts` |
| Message, answer, draft, acceptance and audit trail in a browser | `e2e/screens.spec.ts` |

### Verification of Phase 7 (2026-12-23, local machine)

| Check | Result |
| --- | --- |
| Lint, typecheck, build | Pass |
| Unit and app tests | 148 of 148 pass |
| Integration, security and sync tests | 412 of 412 pass |
| Browser journeys (Edge) | 19 of 19 pass; every new screen in both languages, on desktop and tablet |
| Migrations 001 to 015 | Apply to an empty database, and to one holding companies from migration 006 |
| Real WhatsApp, real AI model | **Not tried**: a local stand-in answered in the formats that Meta and the SDK document |
| CI on GitHub, commit `1f26e3d` | Pass: `verify` (with the browser journeys), `scan` and `images` ([run](https://github.com/Bineesh627/Field-CRM/actions/runs/51167478761)). The run before it failed on one new test that compared days in UTC instead of the company's zone |
| Development database and running stack | Not touched |

Found and corrected during this verification:

- Two messages sent within one second could be shown in the wrong order, as Meta's times are whole seconds.
- The bot interrupted people: it answered a greeting meant for a colleague, and a "thank you" after staff had written.
- Three older tests were unreliable, not the code they test: the dashboard figures between 23:31 and midnight in
  Dubai, the browser journeys once they passed 50 sign-ins in 15 minutes, and a journey that left the page before
  its sign-out had arrived.

### Limits of Phase 7

- The quality of the model's answers has not been judged. Try it with a few real leads before relying on it.
- Taking names out finds what is on record. A misspelt or unrecorded name can reach the model.
- Pictures, voice messages and documents from customers are noted but not fetched. Templates can only be filled in
  the text.
- Phone numbers must be on record with their country code to be matched to a customer.
- If one suggestion is accepted, others about the same lead can become out of date, since the lead has changed.
- Payment reminders, portal links and SLA warnings still go by email only.
- Staff can be handed no conversation of their own: everybody with the right sees the whole inbox.

### To confirm

- The limits and periods listed in [ARCHITECTURE_DECISIONS.md](ARCHITECTURE_DECISIONS.md) under Phase 7 decisions.
- That customers' agreement and the law where you work allow sending the redacted text to Anthropic, which keeps it
  for 30 days.

## Scheduling rules (decided 2026-12-22)

| Rule | Source |
| --- | --- |
| Shifts limit a company day only if a working shift starts on it; a day with none is open | PO-32 |
| Booking outside a shift, in a break or during approved leave is refused. No override | PO-32 |
| Leave is not approved over unfinished jobs; they are reassigned first | PO-32 |
| Dispatchers manage shifts; only administrators and supervisors approve leave | RBAC matrix |
| One open check-in per person; no location is collected | PO-07 |
| Leave types are annual, sick, unpaid and other | Product owner |

Choices made while building, for you to confirm:

- Nobody approves their own leave except an administrator, as with extra work.
- A person may withdraw their own pending request; an approver may also cancel approved leave.
- Only an administrator may record leave for someone else.
- A shift or break entered after a booking does not move or refuse it.
- A check-in can be corrected but not created for someone else.
- "On call" shifts exist in the database but cannot be entered.

## Unresolved business rules

Each has a working behaviour today. Changing one is a change request.

| # | Question | Built as |
| --- | --- | --- |
| 1 | Should supervisors and dispatchers move or cancel jobs? (PO-17) | **Only an administrator can cancel.** Only administrators and the assigned field worker or surveyor can move a job |
| 2 | Is customer approval of extra work needed, before or after staff approval? (PO-19) | Administrator or supervisor (never the requester, except an audited administrator), or the customer through the portal. The first decision stands |
| 3 | May a job be completed while extra work is still pending? | Yes |
| 4 | Should `050 123 4567` and `+971 50 123 4567` count as the same phone? | No: only spaces, punctuation and leading zeros are ignored. Needs a default country per company |
| 5 | Do reports use the phone's time or the server's for actual start and finish? (PO-33) | Job start and finish use server time. The phone's time is kept on the history event |
| 6 | Does finishing a job early free the rest of the booked time? | No |
| 7 | Does a signature stay valid if answers or files change after signing? | Yes, for answers and files. Decided 2026-12-22: approved extra work, or a change to the description, asset or job type, ends it. So does reopening |
| 8 | What may a field worker still see after a job ends? | The job stays visible while assigned; the customer record does not |
| 9 | May a customer have several portal users? (PO-03) | Several contacts exist; the portal has one identity per customer |
| 10 | Can a job need several visits? (PO-04) | No: one visit per job, one or more technicians |
| 11 | Are uploaded files scanned for malware? (G-24) | No |
| 12 | Which day starts the week for "completed this week"? | Monday, in the company's time zone |

## Known issues

- Booking an unscheduled job sets its time first, so a refused booking leaves the job scheduled.
- Reopening a finished job does not check its old booking against leave approved since.
- The medium and low findings of the Phase 2 audit are still open.
- Tests and browser journeys use database 15 of the same Redis server as development, and leave
  expiring keys there.
- Attachments announced but never uploaded stay as `pending` rows. Nothing removes them.
- Job attachments pass through the API, not presigned storage links.
- CI warns that `actions/checkout@v4` and `actions/setup-node@v4` target Node.js 20, which GitHub has
  deprecated; they run on Node.js 24 for now.
- `docs/openapi.json` lists routes and request bodies but no response schemas.
- The worker invitation test timed out once during Phase 1 and the cause was not found.
- The browser journeys sign up ten companies, the app's limit per hour. A retried journey that signs
  up again is refused.
- `docs/CORE_FIELD_ARCHITECTURE.md` is saved as `CORE_FIELD_ARCHITECTURE.md.md`.
- `docs/DEVELOPMENT_PLAN.md` and the table in `docs/DATABASE_SCHEMA.md` still show the earlier
  Phase 1 numbering.

## Waiting on the product owner

0. **Decisions for the remediation plan** in [SECURITY_AUDIT.md](SECURITY_AUDIT.md), section 8. Step 2 needs hosting, a domain, an email provider and the log of the failed CI run.
1. Answer the unresolved rules above. The audit asked for rules 1, 3, 6 and 10 before Phase 3.
   Phase 3 is accepted; the Arabic review is still wanted.
   Left open when Phase 5 was approved: the Arabic review, real phones and email, and its "To confirm" list.
2. Confirm or change the defaults built for PO-02, PO-14, PO-15, PO-16, PO-17 and PO-22 ([ARCHITECTURE_DECISIONS.md](ARCHITECTURE_DECISIONS.md), end).
3. Confirm the folder names `apps/backend` and `apps/admin-web`.
4. Confirm ADR-022 to ADR-024 as built in Phase 4.
   For Phase 6 (conditionally accepted): its "To confirm" list, the tax rules, rates and invoice fields for the UAE and
   India, and the choice of a payment gateway.
   For Phase 7 (not yet accepted): decisions D8 and D9 in [PHASE7_COMPLETION_PLAN.md](PHASE7_COMPLETION_PLAN.md),
   for how many years the law wants the buyer kept on invoices (D5, ask a lawyer for each country),
   its "To confirm" list, a Meta app, an Anthropic API key and a native speaker for the Arabic.
5. Housekeeping: the architecture filename (R-02) and the default branch (R-03; the checkout is on `master`).

## Log

| Date | Task | Result |
| --- | --- | --- |
| 2026-12-22 | Revision 4 review and planning | Eight planning documents created or filled. Foreign-key targets checked statically. No code written and no tests run |
| 2026-12-22 | Phase 1 technical decisions | ADR-011 to ADR-019 and ADR-021 approved and recorded |
| 2026-12-22 | Phase 2 implementation requested | Not started: no Phase 1 existed to build on |
| 2026-12-22 | Phase 1 implementation | Built and verified as above |
| 2026-12-22 | Phase 2 readiness check | No Phase 2 code exists. Lint and typecheck pass; 103 of 103 tests pass. Migrations 007 and 008 are free |
| 2026-12-22 | Phase 2 implementation | Built with the approved defaults and verified as above |
| 2026-12-22 | Phase 2 final audit | Not accepted: five blocking findings (S-01 to S-04, Q-01). No code changed |
| 2026-12-22 | Audit corrections | All five fixed with 15 new tests, verified in a clean copy |
| 2026-12-22 | Phase 2 acceptance | CI passed on `3d3d132`; accepted by the product owner |
| 2026-12-22 | Phase 3 admin web app | Screens built and verified as above. Workforce scheduling not built |
| 2026-12-22 | Phase 3 checkpoint | Checks rerun and committed on `phase-3`. Phase 3 stays open |
| 2026-12-22 | P3-01 Content-Security-Policy | Every screen runs under the proxy policy with no violation, both languages. Policy unchanged |
| 2026-12-22 | P3-02 names | Audit actions, record types and permissions are translated. Native-speaker review still open. One intermittent security test made exact |
| 2026-12-22 | P3-09 Dashboard figures | Today, overdue, completed this week, exceptions and follow-ups checked against seeded records |
| 2026-12-22 | P3-03 Workforce API, P3-04 availability check | Migration 009; bookings and reschedules refuse leave, breaks and off-shift time, also in parallel |
| 2026-12-22 | Phase 3 acceptance | Accepted by the product owner with the native-speaker Arabic review open |
| 2026-12-22 | Phase 3 CI | `phase-3` pushed at `74d4221`; all three jobs passed |
| 2026-12-22 | P3-08 Map and visit order | Position plot accepted; advisory straight-line visit order for a chosen technician |
| 2026-12-22 | P3-03 screens, P3-07 availability | Team schedule screens; the board, booking dialog and calendar show leave and shifts; a journey in both languages |
| 2026-12-22 | Phase 4 decisions | Seven days offline, held work to administrators and supervisors, rating with comment, no app PIN |
| 2026-12-22 | Phase 4 field app | Migration 010, device registry, sync API, installable offline app, admin screens; verified as above. Committed with Phase 5 as `14090cd` |
| 2026-12-22 | Phase 5 customer portal | Migration 011, portal API and app, staff screens, security tests; verified as above. Committed with Phase 4 as `14090cd` |
| 2026-12-22 | Phase 4 and 5 CI | `phase-3` pushed at `14090cd`; `verify`, `scan` and `images` passed. Migrations 009 to 011 checked one at a time on a fresh database. Phase 5 awaits approval |
| 2026-12-22 | Phase 5 approval | Approved by the product owner as complete. Arabic review, real phones and email, and the built choices stay open. Phase 6 not started |
| 2026-12-22 | Phase 6 decisions | UAE and India, strict invoicing, gateway later, only completed jobs use a visit, SLA from job creation, reserving optional |
| 2026-12-22 | Phase 6 commercial operations | Migrations 012 and 013, commercial modules, screens in all three apps, reports and exports; verified as above. Awaits acceptance |
| 2026-12-23 | Phase 6 validation and push | Migration 012 tested on legacy invoices; two stock races fixed; `phase-3` pushed at `95e3f07`; `verify`, `scan` and `images` passed |
| 2026-12-23 | Phase 7 decisions | Meta Cloud API, Claude plus fixed rules, agreement per company with details removed, bot for customers |
| 2026-12-23 | Phase 7 WhatsApp and AI | Migrations 014 and 015, webhook, queue, bot, inbox, AI proposals with approval, restricted database login; verified as above. Awaits acceptance |
| 2026-12-23 | Phase 7 CI | `phase-3` pushed at `1f26e3d`; `verify`, `scan` and `images` passed. Awaits acceptance |
| 2026-12-23 | Decision on Phases 6 and 7 | Phase 6 conditionally accepted with four conditions. Phase 7 not yet accepted; six requirements recorded and planned. No code changed |
| 2026-12-23 | Lock on invoices with tax | Plan approved; step 1 built with migration 016, an approval card in the tax settings and notices on drafts and quotations; verified as above |
| 2026-12-23 | WhatsApp opt-in | D3 approved; step 2 built with migration 017, consent cards for staff and in the portal, and the rules enforced by the database for every outgoing message; verified as above. `phase-3` pushed at `e5efeef`; CI passed |
| 2026-12-23 | Deletion and retention | D4 to D7 approved; step 3 built with migration 018, an erasure card on the customer's page and a privacy page in the settings; verified as above. Not pushed yet |
| 2026-12-23 | Security and production readiness audit | 25 findings on `b2e1da4`, most reproduced with temporary probes on throwaway databases. 631 tests and 22 browser journeys pass locally; CI on this commit failed. Three documents written. No code changed; the plan awaits approval |
| 2026-12-23 | Remediation step 1: availability | Imports in batches, database time limits, a share of connections per company, `TRUST_PROXY_HOPS` required in production, uploads checked before they are read, failing companies isolated in the worker. 648 tests and 22 browser journeys pass locally. No migration. Pushed; CI result to be recorded |
| 2026-12-23 | Separate hosting of backend and frontend | `build:backend`, `build:frontend`, `start:api`, `start:worker`; the two images build apart; the web server takes the backend address from `API_UPSTREAM`; fixed: the web image was built without `VITE_BASE_DOMAIN`. Containers tried apart on one machine, not on two servers. Not committed |
| 2026-12-23 | Frontend on Vercel | `vercel.json` and `build:vercel`; with `FRONTEND_PROXY_SECRET` the API takes the visitor's host from the frontend and refuses other callers. Not deployed: nothing tried on Vercel. Not committed |
| 2026-12-23 | Backend on Render | `render.yaml` for API, worker, PostgreSQL and Redis; migrations from the operator's computer. Settings pass the start-up checks. Open: not deployed; whether Render's database user may create roles, and what Render does to `X-Forwarded-Host`, are unknown. Not committed |
| 2026-12-23 | Split into `backend/` and `frontend/` | Moved without changing application code; package versions unchanged. Documents written before this use the old paths (`apps/`, `packages/`, `infrastructure/`). Not committed |
| 2026-12-23 | Frontend redesign: phone first | Shared tokens, base styles and icons in `frontend/design/`; admin has a phone bottom bar, drawer, card tables and screens loaded on demand (main script 702.70 kB to 496.66 kB, 195.46 to 152.04 kB gzipped); field app and portal restyled. 55 unit and 22 browser tests pass; at 375 and 1280 px no sideways overflow on the pages sampled. Open: Arabic for 7 new strings awaits review; dispatch board still scrolls sideways on phones; web image build, real phones and a slow network not tried. Not committed |
| 2026-12-23 | Frontend restyle: dark theme | The first redesign was judged too traditional. All three apps are now dark by default with a light/dark switch (`frontend/design/theme.ts`), floating menu and docks, gradient controls, and new sign-in and dashboard looks. 55 unit and 22 browser tests pass; on 33 sampled screens no sideways overflow, no phone target under 44px and no contrast failure in an approximate check. Open: Arabic for the theme labels awaits review; real phones not tried. Not committed |
| 2026-12-23 | Plain-language project guide | A shared document outside the repository ("Core Field CRM: a simple guide"): apps, roles and permissions, features, workflows, screenshots from test data and current status, for non-technical readers. Role and permission statements checked against `permissions.ts`. No code changed, no tests run |
