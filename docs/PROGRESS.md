# Progress

Last updated: 2026-12-22

## Current state

**Phase 2 (core operations API) is complete**, accepted by the product owner on 2026-12-22.

**Phase 3 (admin web app): the screens are built and tested; the phase is not complete.** Shifts,
leave, attendance and availability are built, and approved leave refuses assignment. The Arabic
review and acceptance are still open. Branch `phase-3` is pushed and passed CI; it is not merged.

## Phases

| Phase | Status |
| --- | --- |
| Architecture review and planning | Done |
| 1. Foundation and security | Complete (confirmed by the product owner) |
| 2. CRM and field operations API | Complete (accepted by the product owner) |
| 3. Admin dashboard, dispatch and scheduling | In progress: screens and workforce scheduling done; Arabic review and acceptance open |
| 4. Field worker app | Not started |
| 5. Customer portal | Not started |
| 6. Commercial operations | Not started |
| 7. WhatsApp and AI | Not started |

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

### Outstanding Phase 3 requirements

Task numbers are from [DEVELOPMENT_PLAN.md](DEVELOPMENT_PLAN.md).

| Task | Still to do |
| --- | --- |
| P3-02 | A native speaker reviews the Arabic, using [ARABIC_REVIEW.csv](ARABIC_REVIEW.csv) |
| P3-10 | The phase gate: cannot pass until the items above are done, then your acceptance |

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
| 2 | Is customer approval of extra work needed, before or after staff approval? (PO-19) | Administrator or supervisor only, never the requester (an administrator may, and it is audited). Customer approval waits for Phase 5 |
| 3 | May a job be completed while extra work is still pending? | Yes |
| 4 | Should `050 123 4567` and `+971 50 123 4567` count as the same phone? | No: only spaces, punctuation and leading zeros are ignored. Needs a default country per company |
| 5 | Do reports use the phone's time or the server's for actual start and finish? (PO-33) | Job start and finish use server time. The phone's time is kept on the history event |
| 6 | Does finishing a job early free the rest of the booked time? | No |
| 7 | Does a signature stay valid if answers or files change after signing? | Yes, for answers and files. Decided 2026-12-22: approved extra work, or a change to the description, asset or job type, ends it. So does reopening |
| 8 | What may a field worker still see after a job ends? | The job stays visible while assigned; the customer record does not |
| 9 | May a customer have several portal users? (PO-03) | Several contacts exist; portal users are not built. Decide before Phase 5 |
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
- `docs/openapi.json` lists routes and request bodies but no response schemas.
- The worker invitation test timed out once during Phase 1 and the cause was not found.
- No customer portal sign-in exists yet. Staff routes reject tokens with another audience or key.
- `docs/CORE_FIELD_ARCHITECTURE.md` is saved as `CORE_FIELD_ARCHITECTURE.md.md`.
- `docs/DEVELOPMENT_PLAN.md` and the table in `docs/DATABASE_SCHEMA.md` still show the earlier
  Phase 1 numbering.

## Waiting on the product owner

1. Answer the unresolved rules above. The audit asked for rules 1, 3, 6 and 10 before Phase 3.
   To finish Phase 3: the Arabic review and acceptance.
2. Confirm or change the defaults built for PO-02, PO-14, PO-15, PO-16, PO-17 and PO-22 ([ARCHITECTURE_DECISIONS.md](ARCHITECTURE_DECISIONS.md), end).
3. Confirm the folder names `apps/backend` and `apps/admin-web`.
4. Later technical proposals: ADR-022 to ADR-024 (Phase 4) and ADR-020 (Phase 6).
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
| 2026-12-22 | Phase 3 CI | `phase-3` pushed at `74d4221`; all three jobs passed |
| 2026-12-22 | P3-08 Map and visit order | Position plot accepted; advisory straight-line visit order for a chosen technician |
| 2026-12-22 | P3-03 screens, P3-07 availability | Team schedule screens; the board, booking dialog and calendar show leave and shifts; a journey in both languages |
