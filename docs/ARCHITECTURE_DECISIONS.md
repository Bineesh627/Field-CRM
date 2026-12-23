# Architecture Decisions, Conflicts and Open Questions

Status: **review of Revision 4**. This is the single register for IDs used in the other planning documents.

| Prefix | Meaning | Who settles it |
| --- | --- | --- |
| `PO-xx` | Product or business decision | Product owner |
| `ADR-xxx` | Technical decision | Accepted ones come from the architecture or your approval; proposed ones still need it |
| `C-xx` | Two statements conflict, or cannot both work | Resolved by the linked decision |
| `G-xx` | Something required but undefined | Resolved by the linked decision or a design task |

Revision 4 is normative and wins over conflicting Revision 3 text. Where Revision 4 is silent, Revision 3 still applies.

## 1. Product-owner decisions

PO-01 to PO-12 are Revision 4 §12, in its order. PO-13 is from Revision 3. The rest were found in this review. A recommendation is a suggestion, not an assumption anyone may build on.

### Needed before or during Phase 1

| ID | Decision | Recommendation |
| --- | --- | --- |
| PO-02 | Tenant entry point: company subdomain, shared login with tenant selection, or both? | Subdomain only. Isolation layer 1 and all token lookups are designed around it |
| PO-13 | Does demo role Office Staff become `dispatcher` plus `sales_support`? | Yes, as the architecture suggests |
| PO-14 | Do staff sign in with email, phone or either? How does a worker without email get invited and reset a password? | Email for office staff. Workers need an answer |
| PO-15 | Is multi-factor sign-in required, and for whom? What are the session lifetimes, password rules and lockout policy? | At least optional for `tenant_admin`; architecture is silent |
| PO-16 | Is signup open self-service, or approved by you? Is the tenant created before or after the email is verified? | Create the tenant only after verification |
| PO-17 | Approve the RBAC matrix, including all Revision 4 areas and the meaning of F, E, A and O | See [RBAC_MATRIX.md](RBAC_MATRIX.md) section 5 |
| PO-22 | Which email provider, and how are magic links and Phase 6 reminders delivered before WhatsApp exists? | Email from Phase 1; staff can also copy a portal link |

### Needed before Phase 2

| ID | Decision | Recommendation |
| --- | --- | --- |
| PO-03 | May a customer have several portal users and contacts? | Decide now: it changes `customers`, portal links and who counts as the approver |
| PO-04 | May a job have several service visits and several technicians? | Several technicians already fit the schema. Several visits need a new table |
| PO-18 | Leads: add a `lost` status? What counts as a duplicate customer? Does conversion also create the job? | Add `lost`. Warn on matching phone or email and let the user choose. Create the job as an optional part of conversion |
| PO-19 | Who approves extra work and quotations: supervisor, customer, or both in order? | No assumption made. The matrix gives both the right but there is one status |
| PO-21 | May a customer have several service addresses, and does a job record its own site? | Likely yes for contracts and facilities; schema has one address per customer |
| PO-33 | Offline work: is the device's time accepted as the actual start and finish? Within what clock error? | Store device time and server time, and report on device time within a set tolerance |

### Needed before Phases 3 to 5

| ID | Phase | Decision | Recommendation |
| --- | --- | --- | --- |
| PO-31 | 3 | Languages beyond English and Arabic? Which browsers and phones must work? | Name the minimum iOS and Android versions; iOS storage limits matter offline |
| PO-32 | 3 | Is a worker with no shift records available? Can a dispatcher override? What happens to existing jobs when leave is approved? | No assumption made |
| PO-34 | 3 | Map and geocoding provider, and budget | Needed for the dispatch map. Decided 2026-12-22 for Phase 3: no provider; position plot and straight-line visit order |
| PO-06 | 4 | Maximum offline time and local data retention | Key retention must exceed this; 30 days is the current minimum |
| PO-07 | 4 | GPS: required, optional or off? Consent and retention? | Leave off until decided. `staff_attendance` already has coordinate columns |
| PO-12 | 4 | PWA only, or a native wrapper later? | PWA now; keep device access behind an interface |
| PO-11 | 5 | Are complaints standalone or always linked to a job? | The draft schema allows both |
| PO-20 | 5 | Portal quotes, bills and renewals are in Phase 5, but their tables are Phase 6. Pull them forward or deliver those screens in Phase 6? The same applies to Phase 4 stock usage | Deliver those parts in Phase 6. Phase 5 can still prove "approves work with no password" through extra work |

### Needed before Phase 6, 7 or production

| ID | Phase | Decision |
| --- | --- | --- |
| PO-01 | 6 | First tax and invoicing jurisdiction: India, UAE or both. **Decided 2026-12-22: both.** The rules, rates and required invoice fields still have to come from the product owner or an accountant (see below) |
| PO-05 | 6 | Which outcomes use a contract visit: completed, no-show, revisit, cancelled. **Decided 2026-12-22: only completed** |
| PO-08 | 6 | Are stock reservations mandatory for scheduled jobs? **Decided 2026-12-22: optional** |
| PO-09 | 6 | Is payment collection manual, by gateway, or both? **Decided 2026-12-22: both; which gateway is decided later** |
| PO-10 | 6 | Which industries need batch or serial tracking? |
| PO-23 | 6 | Overpayment policy, invoice number format, when a number is assigned, and when to void versus issue a credit note. **Decided 2026-12-22: strict** (see below) |
| PO-24 | 6 | Who approves stock adjustments; is stock costed or valued? |
| PO-25 | 6 | SLA: which jobs or contracts have one, clock start, pause and stop, calendars, and whether tickets have SLAs. **Decided 2026-12-22: every job, from its creation** (see below) |
| PO-26 | 6 | Contracts: do due visits create jobs automatically? Pricing and renewal rules? **Decided 2026-12-22: no; staff create each visit with one click** |
| PO-27 | 6 | KPI definitions: first-time-fix denominator, revisit window, arrival tolerance. How is customer feedback collected? |
| PO-30 | 7 | WhatsApp provider, AI provider, consent to send customer data to an AI model, and whether the bot serves staff, customers or both. **Decided 2026-12-23** (see Phase 7 decisions) |
| PO-28 | Production | Platform operator: who can suspend, support or close a tenant? Is subscription billing in scope? |
| PO-29 | Production | Hosting region, data residency, retention and deletion rules, RPO and RTO. **Partly decided 2026-12-23**: deletion and message retention (D4 to D7). The legal period for invoices is still open |

## 2. Technical decisions

### Accepted: set by the architecture

| ID | Decision |
| --- | --- |
| ADR-001 | NestJS modular monolith; the portal is a module, not a service; no microservices |
| ADR-002 | TypeScript, NestJS, React with Vite, PostgreSQL 16, Redis with BullMQ, S3-compatible storage |
| ADR-003 | Four-layer tenant isolation: subdomain, transaction-scoped setting, forced RLS, composite keys |
| ADR-004 | Separate staff and portal principals, routes, guards, keys and sessions |
| ADR-005 | Offline-first PWA with an outbox, idempotency keys and version checks |
| ADR-006 | Append-only stock ledger and audit log |
| ADR-007 | AI only suggests; a permitted person applies changes through the normal service |
| ADR-008 | Fixed role keys, tenant labels and platform-wide permissions |
| ADR-009 | Fixed status categories, tenant status labels and explicit transition policies |
| ADR-010 | Modules call each other through services or interfaces, never through another module's tables |

### Accepted: approved by the product owner on 2026-12-22

| ID | Decision | Why | Resolves |
| --- | --- | --- | --- |
| ADR-011 | Number migrations in delivery order and keep the architecture's group ID in each header | Architecture order puts Phase 2 migrations after Phases 5 to 7 | C-04 |
| ADR-012 | SQL-first migrations, with a typed query layer that allows explicit transactions. Tools: `node-pg-migrate` and Kysely | No ORM or migration tool is named. RLS, exclusion constraints and `SECURITY DEFINER` functions need hand-written SQL, and each request must stay on one connection | |
| ADR-013 | One repository with npm workspaces: `apps/api`, `apps/web`, `apps/field`, `apps/portal`, `packages/shared`. The worker is a second entry point of the API codebase | Not specified; keeps one codebase and one deployment unit | |
| ADR-014 | Workers use the same tenant-scoped transaction. Sweeps get tenant IDs from one narrow `SECURITY DEFINER` function that only a worker role may call | Under forced RLS nothing can see work across tenants, so sweepers and expiry jobs cannot run | G-02 |
| ADR-015 | Transactional outbox: write the event with the change; a relay adds it to BullMQ | Enqueuing after commit can lose jobs; before commit can run them early | G-04 |
| ADR-016 | Do not create `cf_provisioner_login`; keep `cf_provisioner` as a function owner only | The API already reaches it through `EXECUTE`. A login would inherit broad policies | C-05 |
| ADR-017 | Signup is audited as `system` with no `user_id`, and the new admin's ID in `changes` | Current function breaks the new check constraint | C-01 |
| ADR-018 | Make `apply_tenant_rls()` additive; backfills set tenant context or use a separate migration identity and assert row counts | Avoids locking every table, and silent zero-row backfills | C-06 |
| ADR-019 | Express matrix qualifiers such as "billing only" as separate permissions; scopes stay `all`, `assigned`, `own` | The scope column cannot hold them | C-25 |
| ADR-021 | Revision 4 exit criteria add to Revision 3's; both must pass | §9 calls them "additions and emphasis" | C-20 |

ADR-016 replaces the `cf_provisioner_login` example in Revision 4 §3.3. ADR-011 replaces the numbering in Rev 3 and §9.1; the contents of each group are unchanged.

### Proposed: need approval

| ID | Proposal | Why | Resolves |
| --- | --- | --- | --- |
| ADR-022 | A queued action's base version is filled in when it is first sent, then frozen for its retries | Otherwise a chain of offline edits conflicts with itself, or a retry changes the body and gets 422 | C-18 |
| ADR-023 | One review queue for work that cannot be applied automatically | "Send to supervisor" and "hold for storekeeper" have nowhere to live | G-15 |
| ADR-024 | Signatures are superseded, not replaced: only one *current* signature per job, with a snapshot of the scope and price shown | One-per-job blocks the renewed approval Revision 4 requires | C-07, C-08 |

### Phase 6 decisions (product owner, 2026-12-22)

| ID | Decision | What follows |
| --- | --- | --- |
| PO-01 | UAE and India | A tax rate can consist of up to six named parts, each with its own amount on every line. **Core Field ships no tax rate, no rule set and no list of required invoice fields, and claims no tax, accounting or e-invoicing compliance.** Companies enter their own rates and the details printed on documents |
| PO-05 | Only a completed job uses a contract visit | No-show, revisit and cancelled jobs use none. Reopening a completed job gives the visit back |
| PO-08, PO-26 | Reserving is optional; due visits are listed, not created | One click creates the job |
| PO-09 | Staff record payments; a gateway comes later | The part that does not depend on a provider is built: a stored event log in which one event has one effect. **There is no public webhook and no live gateway** |
| PO-23, ADR-020 | Strict | A number is given at issue; drafts have none. An issued invoice never changes. It can be voided only while nothing is paid or credited; after that, credit notes. A payment above the balance is refused |
| PO-25 | Every job whose priority has an active policy gets a clock when it is created | Response ends when work starts, resolution when it is completed. On hold pauses it. Requests have no SLA. Each company sets the times, working hours and holidays |
| Roles | Accounts create and issue invoices and record payments; only administrators void, credit and refund | See RBAC_MATRIX.md section 3 |
| ADR-020 | Approved with PO-23 | Document state and settlement state are separate; the second is worked out from payments, credits and refunds |

Built with these defaults, **awaiting confirmation**:

| ID | Built as |
| --- | --- |
| PO-10 | No batch or serial tracking |
| PO-24 | Only administrators adjust stock, with a reason. Purchase costs are recorded; stock is not valued |
| PO-27 | First-time fix: completed jobs that are not a revisit themselves and had none within 30 days. Arrival tolerance: 15 minutes. The definition is shown next to every figure |
| PO-22 | Payment reminders and SLA warnings by email only, until WhatsApp in Phase 7 |

### Phase 7 decisions (product owner, 2026-12-23)

| ID | Decision | What follows |
| --- | --- | --- |
| PO-30 | Meta's Cloud API for WhatsApp | One Meta app for the whole installation, whose secret and verify token are server settings. Each company enters its own number, business account and access token, stored encrypted |
| PO-30 | Claude, plus fixed rules | `claude-opus-5-6` for scores, summaries, drafts and insights, only when a person asks. SLA risks and quiet leads come from fixed rules, without a model. Anthropic keeps requests for 30 days |
| PO-30 | Agreement per company, details removed | Off until an administrator turns it on. Names, phone numbers, emails and addresses on record are replaced before anything is sent |
| PO-30 | The bot answers customers | Menu only, no model. Sessions belong to a WhatsApp contact, not to a staff user as the draft schema had it |
| D3 | WhatsApp opt-in for every conversation the company starts (2026-12-23) | Service and marketing consent are separate, and kept in an append-only history. Replies within 24 hours of the customer's message need none. The database refuses what has no consent. Rules and readings: [PHASE7_COMPLETION_PLAN.md](PHASE7_COMPLETION_PLAN.md), step 2 |
| D4 | Erasing a customer blanks personal text and keeps the rows (2026-12-23) | Amounts, dates and numbers stay, so the books still add up. The role `cf_eraser` can change only the listed columns |
| D5 | Buyers on issued invoices stay as long as the law requires (2026-12-23) | The years are unknown, so nothing is removed. `tenants.invoice_buyer_years` is empty and no login of the program can set it |
| D6 | Message texts are kept 12 months, or 1 to 60 as each company chooses (2026-12-23) | The worker removes older texts and AI requests. A hold on a customer stops it |
| D7 | No erasing with open jobs or unsettled invoices (2026-12-23) | Checked when asked and again when carried out. Readings: [PHASE7_COMPLETION_PLAN.md](PHASE7_COMPLETION_PLAN.md), step 3 |
| G-25 | Events for unknown numbers are acknowledged and not stored | They belong to no company. The log counts them without their content |
| C-24 | `cf_ai` reads selected columns, `leads` included | Narrower than the architecture's whole tables: no names, contact details, money or secrets |

Built with these defaults, **awaiting confirmation**: ten messages a minute per sender before the bot stops
answering; no automatic second sending when Meta's answer was lost; suggestions valid from one day (messages)
to fourteen days; a hundred AI requests a day per company; SLA risk from 75% of the time; a lead counts as quiet
after three days. Payment reminders, portal links and SLA warnings still go by email only.

## 3. Conflicts

### Would break the system as written

| ID | Conflict | Resolution |
| --- | --- | --- |
| C-01 | `signup_tenant` writes a `system` audit row with a `user_id`; §3.1's check forbids it, so signup would always fail | ADR-017 |
| C-02 | `audit_customer_fk` needs `customers`, created after `audit_log`. The §2.10, §3.1 and §3.2 changes belong to no migration group | Add the columns early and the key later |
| C-05 | Rev 3: the provisioner role "cannot log in". Rev 4: adds a login for it, which could list all tenants and add an admin to any | ADR-016 |
| C-06 | Rev 4 backfills run as table owner under forced RLS and would silently update nothing | ADR-018 |
| C-07 | `one_signature` allows one signature per job ever; §4.3 requires new approval after a material change | ADR-024 |
| C-23 | §2.1 SQL adds a foreign key before the unique key it needs. The text acknowledges this | Reorder |

### Sequence conflicts

| ID | Conflict | Resolution |
| --- | --- | --- |
| C-03 | Phase 5 needs quotes, bills and renewals; their tables are in migration 010, Phase 6 | PO-20 |
| C-04 | Migration numbers do not follow phase order | ADR-011 |
| C-12 | Tickets are "Phase 5 or 6", but Phase 5 scope includes ticket submission | Tables and submission in 5; full management in 6 |
| C-13 | Phase 4 includes stock usage; inventory is Phase 6 | PO-20 |
| C-14 | Phase 6 reminders use `messages`, which requires a phone number, while WhatsApp arrives in Phase 7. SLA escalation also lists WhatsApp | PO-22; enable that channel in Phase 7 |
| C-20 | The implementation gate describes converting the whole schema and running E2E before Phase 1 completes; Rev 3 limits Phase 1 CI to its own tables | ADR-021: apply the gate to each phase's own schema |
| C-27 | Permission seeding is "final" in 024, yet Phase 1 requires every role to match the matrix | Seed per phase, verify at the end |

### Rule conflicts

| ID | Conflict | Resolution |
| --- | --- | --- |
| C-08 | Signatures compare the job version, but any job edit raises it, and an extra-work price change does not | ADR-024 |
| C-09 | Invoice status is `pending`, `paid` or `void`; Rev 4 needs drafts and partial payment, and `number` is mandatory even for drafts | ADR-020 |
| C-10 | Rev 3: void and reissue. Rev 4: credit notes | PO-23 |
| C-11 | Supervisor and customer can both approve extra work and quotes, with one status | PO-19 |
| C-15 | `leads.follow_up_at` and the new `next_follow_up_at` mean the same thing | Keep `next_follow_up_at` |
| C-16 | `marked_lost` and `lost_reason` exist, but there is no lost status | PO-18 |
| C-17 | Rev 3 locks the item row; Rev 4 locks an item/location key | Rev 4 wins |
| C-18 | Keys are saved in the same transaction, so an unfinished request is never visible, yet cleanup must skip "processing" keys. Also, a retry must send the same body even though the base version may have moved | ADR-022; the cleanup rule matters only if long operations use a visible claim |
| C-19 | Actual start and finish are set when the server accepts the transition; offline work would then show the sync time | PO-33 |
| C-21 | `job_events` is append-only, but the blanket grant allows update and delete | Explicit grants |
| C-22 | The new job/workflow key prevents changing a job type's workflow once used | Accept; make a new job type |
| C-24 | AI scoring and lead suggestions need `leads`, which `cf_ai` cannot read | Add a reviewed grant in Phase 7 |
| C-25 | Matrix entries like "A, dispatch" do not fit the scope column | ADR-019 |
| C-26 | The contract visit guard uses the database's date, and would refuse a valid visit synced after the contract ended | Use the visit date in the tenant's timezone |

## 4. Gaps

| ID | Missing | Phase | Settled by |
| --- | --- | --- | --- |
| G-01 | Tables for email verification, password reset and staff invitations | 1 | PO-14, PO-16 |
| G-02 | A way for sweepers to work across tenants under RLS | 1 | ADR-014 |
| G-03 | Session rotation family, reuse detection, timestamps and device link | 1, 4 | P1-07, P1-16, P4-01 |
| G-04 | Outbox for queue jobs | 1 | ADR-015 |
| G-05 | Requester and decider on `extra_work` and `quotations`, needed for the self-approval rule | 2, 6 | PO-19 |
| G-06 | Customer as actor in `job_events` and `service_ticket_events` | 2, 5 | Design with migration |
| G-07 | Quotation version, revisions, validity and sent state; approval cannot be tied to what the customer saw | 6 | PO-20 |
| G-08 | Credit note and refund tables | 6 | PO-23 |
| G-09 | Line-level purchase receiving | 6 | PO-24 |
| G-10 | Contract visit consumption record | 6 | PO-05 |
| G-11 | Business calendars, pause history, policy snapshot, sent-escalation log | 6 | PO-25 |
| G-12 | Ticket comments, attachments, assignment history and transition policy | 5, 6 | PO-11 |
| G-13 | Customer contacts and locations, and a job's service address | 2 | PO-03, PO-21 |
| G-14 | Notification storage and templates | 6 | PO-22 |
| G-15 | Review queue for conflicts, held stock use and signatures | 4 | ADR-023 |
| G-16 | Import and export job records | 2, 6 | Design with migration |
| G-17 | Customer feedback and ratings | 6 | PO-27 |
| G-18 | Travel time and location data | 6 | PO-07 |
| G-19 | Renewal requests | 6 | PO-20, PO-26 |
| G-20 | Which status a new job starts in; retiring a status; how the signup function copies the template | 1, 2 | Design with migration |
| G-21 | Timestamps and archive fields on Revision 3 tables | 1 onward | Add at creation, per §2.11 |
| G-22 | Tenant status and platform operator access | Production | PO-28 |
| G-23 | CSRF protection, token lifetimes, lockout, MFA | 1 | PO-15 |
| G-24 | Upload size and type limits, malware scanning, files not tied to a job | 2 | [SECURITY_MODEL.md](SECURITY_MODEL.md) |
| G-25 | Webhook events for unknown numbers; storage of channel credentials | 7 | PO-30 |
| G-26 | Duplicate payments possible when provider is null; `payments` lacks the key refunds must reference | 6 | Design with migration |
| G-27 | One open attendance record per person; default availability | 3 | PO-32 |
| G-28 | Role mapping for all Revision 4 permissions | 1 onward | PO-17 |
| G-29 | Item unit, price, cost and tax | 6 | PO-24 |
| G-30 | Assigning a worker to a job with no time set | 2 | PO-04 |

## 5. Decision log

| Date | Decision | By |
| --- | --- | --- |
| 2026-12-22 | Approved stack confirmed as Revision 4 (from the planning brief) | Product owner |
| 2026-12-22 | Approved ADR-011 to ADR-019 and ADR-021 as recommended | Product owner |

Add a row for each decision as it is made, then update the affected documents.
| 2026-12-22 | Phase 1 migrations are 001 to 006, as fixed by the Phase 1 request. Replaces the Phase 1 numbering in ADR-011 | Product owner |
| 2026-12-22 | Kept the existing folders `apps/backend` and `apps/admin-web` in place of ADR-013's `apps/api` and `apps/web` | Implementation; needs your confirmation |

### Defaults built in Phase 1, awaiting your confirmation

These product decisions are still open. Phase 1 could not be built without an answer, so it uses the following. Changing one is a change request, not a bug.

| ID | Built as |
| --- | --- |
| PO-02 | Company subdomain only |
| PO-14 | Staff sign in with email and password; phone-only workers cannot be invited |
| PO-15 | Access token 15 minutes; refresh 14 days sliding, 60 days maximum; password 12 to 128 characters; rate limits; no multi-factor sign-in |
| PO-16 | Open self-service signup; the tenant is created only after email verification |
| PO-17 | Permissions from the approved grid; every `?` is denied; the proposed Revision 4 areas are not seeded |
| PO-22 | Any SMTP provider; Mailpit in development |

### Defaults approved for Phase 2 (2026-12-22)

| ID | Approved |
| --- | --- |
| PO-18 | Leads have a `lost` status. A matching phone or email warns, and the user reuses the customer or creates another. Converting creates the customer; a job is optional |
| PO-04 | One visit per job, one or more technicians. An assignment has a start and end so overlaps can be refused |
| PO-19 | An administrator or supervisor approves extra work, never the requester. Customer approval waits for the portal |
| PO-33 | The device's time and the server's time are both stored |
| CSV | Duplicates are skipped and reported, never overwritten |
| G-24 | JPEG, PNG, WebP and PDF up to 10 MB. No malware scanning yet |

### Implementation choices made in Phase 2

- Attachments are streamed through the API and checked before they reach storage, in place of
  presigned uploads with a quarantine key and a `complete` call.
- Rescheduling a job moves its assignments with it; clearing the schedule needs them removed.
- Cancelling uses the `job.edit` permission on the transition, but the transition route also
  needs `job.transition`. Under PO-17 only an administrator holds both.
- Reopening a job supersedes its signature. So does approving extra work, or changing the
  description, asset or job type (rule approved by the product owner on 2026-12-22). Form answers,
  files, schedule, priority and location do not.
- An administrator may approve their own extra work request; the audit log records it.
- "Assigned" scope means an active assignment on the job. A customer is reachable only
  through such a job while it is unfinished.

### Decided for Phase 4 (2026-12-22, product owner)

| ID | Decision |
| --- | --- |
| PO-06 | Seven days offline. After that the phone removes job and customer details and starts nothing new until it connects. Unsent work is never removed |
| PO-17 (part) | Administrators and supervisors decide about held work: new permission `sync.review` |
| PO-27 (part) | Customer survey: 1 to 5 plus an optional comment, and it can be skipped. KPI definitions stay open |
| App lock | No separate PIN; the phone's own lock is relied on, and stored data is encrypted |

### Built in Phase 4, awaiting your confirmation

- **ADR-022, ADR-023 and ADR-024 are built as proposed.** The base version is filled in at first sending
  and frozen; one queue takes held work; a signature stores the scope and price shown and is superseded,
  not replaced. Stock holds join the queue with inventory (Phase 6).
- PO-07 stays "off": no location is collected, and it is removed from photos.
- PO-12: PWA only.
- A harmless office change (such as a new time) does not stop the worker's next step: the app repeats it on
  the new version with a new key, and points out what changed.
- Accepting held work never changes a job's status. A person moves the job.
- `GET /sync/changes` from the plan is not built; the snapshot replaces it.

### Built in Phase 5, awaiting your confirmation

| ID | Built as |
| --- | --- |
| PO-03 | One portal identity per customer; no portal users or per-contact links |
| PO-17 (part) | `portal.manage` to administrators and supervisors only. Requests are handled with `job.create` |
| PO-19 | The customer may approve or decline any pending extra work; staff still can. The first decision stands |
| PO-20 | Invoices and payments exist as read-only tables. Quotations, contracts and creating invoices stay in Phase 6. Renewal is a request category |
| Links | Seven days by default, 30 at most, usable more than once until then. Sessions last an hour and never outlive the link |
| 2026-12-23 | Two folders, `backend/` and `frontend/`, each with its own dependencies and its own copy of the shared code, so that each is hosted alone. `scripts/check-shared.mjs` keeps the copies the same. Replaces the single workspace of ADR-013 | Product owner |
