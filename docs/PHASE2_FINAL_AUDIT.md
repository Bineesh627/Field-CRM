# Phase 2 Final Audit

| | |
| --- | --- |
| Date | 2026-12-22 |
| Commit | `b78f4ba`, "Implement Phase 2 core operations API" |
| Branch | `master` (same as `origin/master`). The branch `phase-2` was renamed; it no longer exists |
| Authority | `CORE_FIELD_ARCHITECTURE.md.md`, Revision 4 |
| Changes made | This document only. No code or migration was changed |

## Update after the audit (2026-12-22)

**Phase 2 was accepted by the product owner on 2026-12-22**, after the five blocking corrections were
made in commit `3d3d132` and [CI passed](https://github.com/Bineesh627/Field-CRM/actions/runs/51046866712) on it. The rest of this document describes commit `b78f4ba` as it was audited.

| ID | Correction | Check |
| --- | --- | --- |
| S-01 | Large bodies are read only on their own routes. Imports refuse other types before hashing, and bytes are hashed directly | The 3 MB and 10 MB requests now get 415 in under 35 ms; the API keeps running |
| S-02 | Each move writes `job.status_changed` or `job.cancelled` to the audit log in the same transaction | New test |
| S-03 | Approved extra work, or a changed description, asset or job type, ends the signature. This also covers one still being uploaded | New tests, including both at the same moment |
| S-04 | Extra work and exception details need their own permission in job views and history | New test for six roles |
| Q-01 | `npm run lint` builds the shared packages first | Passes in a clean copy and on GitHub, with every later step |

Form answers and files can still change after signing without ending the signature. Extra work can
still be approved on a finished job (M-03). That now ends its signature, and a new one needs the job
to be reopened. All medium and low findings remain open.

## 1. Result

**Phase 2 is not accepted yet.** All six acceptance criteria pass, and no way to read or change another company's data was found. Five problems block acceptance:

| ID | Severity | Problem |
| --- | --- | --- |
| S-01 | **Critical** | One request from a signed-in office user or surveyor can crash the API for every company |
| S-02 | High | Job status changes and cancellations are missing from the audit log, which Revision 4 requires |
| S-03 | High | A signature stays valid after the price or scope changes, against Revision 4 |
| S-04 | High | Extra-work prices and exception reasons are shown to roles that may not see them |
| Q-01 | High | CI fails on this commit, so lint, types and tests have never passed on GitHub |

**Independence.** The auditor is the same AI assistant that wrote Phase 2. Every result below was measured again, but a review by another person is still worthwhile.

## 2. How it was checked

- Read migrations 007 and 008, all six Phase 2 modules, the shared kernel and the worker against Revision 4.
- Cloned the commit into an empty folder and ran the CI steps there.
- Ran temporary probes against the real API, PostgreSQL, Redis and S3 test services, using the real runtime logins. They lived in the clone, not in this repository.

| Check in the clean clone | Result |
| --- | --- |
| `npm run lint` straight after `npm ci`, as CI does | **Fails, 237 errors** |
| `npm run typecheck`, `npm run build`, then `npm run lint` | Pass |
| `npm test` | 185 of 185 pass, 20 files |
| `npm audit --audit-level=high` | 0 vulnerabilities |
| GitHub Actions run 51041642099 | `verify` **failed** at lint; `scan` and `images` passed |

Labels: **Measured** means a probe showed it. **Read** means it was found in the code and not reproduced.

## 3. Acceptance criteria

| Criterion | Result | Evidence (measured) |
| --- | --- | --- |
| Lead conversion creates the right customer and job, no duplicates | **Pass** | 6 parallel attempts, 3 sharing a key: 1 customer, 1 job, correctly linked. A failed job rolls the customer back |
| Cross-customer asset links rejected | **Pass** | 409 on create and on edit. The database also refuses a direct update (23503) |
| Invalid workflow transitions rejected | **Pass** | Skipping ahead and using another company's status: 409, job unchanged |
| Overlapping assignments rejected | **Pass** | 6 parallel overlapping bookings: 1 succeeds, 5 get 409 |
| Stale writes rejected | **Pass** | 409 `JOB_VERSION_CONFLICT` with `current_version` |
| Unauthorized access rejected | **Pass, with S-04** | Every role is tested on every route; other companies' records give 404. Two fields leak within a company |

The Revision 4 §9 exit criteria for Phase 2 are met.

## 4. Critical and high findings

### S-01 Critical: one request can crash the API

**Measured.** A `sales_support` user sent 3 MB to `POST /api/v1/imports/leads` with content type `image/png`. The API process ran out of memory and exited with code 134.

| Body | Result (512 MB memory cap) |
| --- | --- |
| 100 KB | 415 after 96 ms |
| 1 MB | 415 after 531 ms; a health check waited 399 ms |
| 3 MB | **Process crashed** |

- Cause: image bodies up to 10 MB are parsed on every route ([app.setup.ts:19](../apps/backend/src/app.setup.ts#L19)). Import routes hash the body before checking that it is CSV ([idempotency.ts:82](../apps/backend/src/kernel/idempotency.ts#L82)), and the hash treats each byte as a separate field.
- Hashing needs about 245 MB of memory per MB sent, so the permitted 10 MB would need about 2.4 GB. That figure is calculated from smaller sizes, not measured.
- It needs `lead.edit` or `customer.edit`: administrators, dispatchers, sales support and **surveyors**. The surveyor limit is checked only after hashing (read).
- `docker-compose.yml` sets no restart policy, so the API stays down.
- Routes with a validated JSON body are not affected: 10 MB was refused in 25 ms.

### S-02 High: job transitions are not audited

**Measured.** After full completion, and after cancellation, `audit_log` held only `job.created`. Revision 4 §3.1 lists job transitions as sensitive actions to audit. They are written only to `job_events` ([jobs.service.ts:257](../apps/backend/src/modules/jobs/jobs.service.ts#L257)). Reopening, extra-work decisions and lead conversion are audited.

### S-03 High: a signature survives a price or scope change

**Measured.** A customer signed job version 6. A 999.00 extra was then approved, the form answers were replaced and the description was edited. The job still completed with that signature.

Also measured: a signature registered before an edit can be uploaded after it and is accepted. The version is checked at registration ([execution.service.ts:84](../apps/backend/src/modules/jobs/execution.service.ts#L84)) and not again at upload or completion.

Revision 4 §4.3 says "A material scope or price change requires renewed approval." PROGRESS.md defers this to Phase 4, but the rule can already be broken through the Phase 2 API.

### S-04 High: restricted fields reach the wrong roles

**Measured.** A storekeeper gets 403 from the extra-work list, but sees the same amount in `GET /jobs/:id/events` ([extra-work.service.ts:43](../apps/backend/src/modules/jobs/extra-work.service.ts#L43)). The storekeeper also sees `exceptionReason` on the job ([jobs.service.ts:407](../apps/backend/src/modules/jobs/jobs.service.ts#L407)) without `exception.view`. By the role table, sales support and accounts have the same exception leak (read).

### Q-01 High: CI fails

**Measured.** Lint needs the compiled shared packages, but CI runs it before anything is built ([ci.yml](../.github/workflows/ci.yml)). It passes on a developer machine because old build output is present. The order dates from Phase 1. Type checking, build and tests were skipped on GitHub, so the tests have never run on Linux. PROGRESS.md wrongly says that CI has not run and that there is no remote.

## 5. Medium findings

| ID | Finding | Basis |
| --- | --- | --- |
| M-01 | **A job can be stranded.** Retiring a status while a job moves into it left the job in the retired status in 18 of 18 tries. Where the update also replaced the transitions (6 of 6), the job could not move on. One after the other, it is correctly refused | Measured |
| M-02 | **An import can stay `queued` for ever.** If the worker dies twice during an import, the job fails after 1 of 5 attempts, and the clean-up runs only after all 5 ([worker.ts:33](../apps/backend/src/worker.ts#L33)) | Measured |
| M-03 | **Extra work can be approved on a finished or cancelled job** | Measured |
| M-04 | **Text with a NUL character gives 500** in names, searches and asset attributes. It should be 400 | Measured |
| M-05 | **Storage failures give 500 `INTERNAL_ERROR`**, both when storage is down and when a file is missing | Measured |
| M-06 | **Bodies are read before sign-in is checked**, up to 10 MB each. No rate limit covers the new routes | Measured (order); read (limits) |
| M-07 | **Page positions are row counts.** A new event between two pages repeated a row. §7.2 asks for a stable sort and prefers cursors for timelines | Measured |
| M-08 | **Some lists have no page limit**: workflows, forms, job types, attachments, extra work and import row results. §7.2 requires bounded pagination | Read |
| M-09 | **Device time is not checked.** 1990 and 2099 were both accepted | Measured |
| M-10 | **Editing a customer to a duplicate phone gives no warning.** Creating one does | Measured |
| M-11 | **Repeat enquiries are dropped on import.** A lead that was already converted counts as a duplicate, so the new enquiry is skipped. It is reported in the result | Measured |
| M-12 | **A deactivated technician stays assigned** and nothing warns the dispatcher | Measured |
| M-13 | **Import completion does not name the person** who started it. The separate `import.requested` entry does | Measured |
| M-14 | **Some updates take no idempotency key**: customers, assets, leads and workflows. The version check prevents double changes, but a retry gets 409 instead of the first answer. Surveyors may make these edits offline in Phase 4 | Read |

## 6. Low findings

- A customer with open jobs can be archived without a warning (measured).
- A custom workflow can complete a job without its required form, and leaves the actual start empty (measured). An administrator has to configure it that way.
- After being unassigned, a worker who repeats an old request with the same key gets the stored job back (measured). It is their own earlier response.
- Assigning, unassigning and exceptions are recorded in job history but not in the audit log (read).
- Workflows are changed in place, so running jobs follow new rules at once. Only forms keep versions (read).
- `docs/openapi.json` has no response schemas, although §7.3 asks for conflict responses to be documented.
- Announced files that are never uploaded stay as `pending` rows.

## 7. Business rules

PROGRESS.md lists **eleven** unresolved rules, not nine. All were checked. None may be changed without your decision.

| # | Rule | Behaviour confirmed | Assessment |
| --- | --- | --- | --- |
| 1 | Who may cancel | Supervisors and dispatchers get 403 | **Discrepancy.** RBAC_MATRIX.md proposes that they may cancel and move jobs before work starts. The cancel step itself asks for `job.edit`, which they have, but the route also needs `job.transition`. In practice only administrators can cancel |
| 2 | Customer approval of extra work | Staff only; own requests refused except for administrators, and audited | Acceptable until Phase 5 |
| 3 | Completing with pending extra work | Allowed | **Needs a decision**, together with M-03 |
| 4 | Local and international phone numbers | Not matched (read) | Duplicates will be missed. Needs a default country per company |
| 5 | Actual start and finish | Server time; device time only in history | Acceptable now. Add limits (M-09) before Phase 4 |
| 6 | Early finish | The rest of the booking stays blocked; the next job gets 409 | **Needs a decision before Phase 3**, as it affects dispatch |
| 7 | Signature after changes | Stays valid | **Conflicts with Revision 4** (S-03) |
| 8 | Worker's view after a job ends | Job visible, customer hidden (read) | Consistent and restrictive. Confirm |
| 9 | Several portal users | Contacts only | No effect until Phase 5 |
| 10 | One visit per job | As described | Confirm before Phase 3; changing it later is expensive |
| 11 | Malware scanning | None. Size, real type and checksum are checked, and files download as attachments | Accept the risk or add scanning before production |

## 8. Migrations 007 and 008 against Revision 4

**No blocking discrepancy.** A direct read of the database catalogue found all 29 company-owned tables with forced row-level security, and no link between them that leaves out the company ID.

| Item | Assessment |
| --- | --- |
| Groups 014 to 016 merged into 007 and 008 | Allowed by §9.1 |
| Contract link on jobs left for a later migration | Correct; contracts do not exist yet |
| Extra tables and columns: contacts, locations, imports, `lost`, versions, archiving | Consistent with recorded decisions |
| `follow_up_at` replaced by `next_follow_up_at` | Recorded as C-15 |
| Signature uniqueness ignores superseded signatures | Recorded as ADR-024, which is still only a proposal |
| **D-01** History can be truncated by the table owner | `job_events` and `lead_activities` allow it; `audit_log` refuses (measured). Runtime logins cannot do this |
| **D-02** Missing consistency checks | A decided extra-work row need not name who decided it, and a `stored` file need not have a stored time |
| **D-03** Upgrade test is narrow | It covers only the transitions backfill, not a realistic Phase 1 database |
| **D-04** `DATABASE_SCHEMA.md` and `DEVELOPMENT_PLAN.md` | Still show old migration numbers |

Applied migrations must not be edited, so D-01 and D-02 need a new migration.

## 9. Areas reviewed

| Area | Result |
| --- | --- |
| 1. Customers and contacts | Sound; M-10 |
| 2. Locations and assets | Sound |
| 3. Leads and conversion | Sound |
| 4. Imports and background work | S-01, M-02, M-11 |
| 5. Workflow configuration | M-01 |
| 6. Job lifecycle | Engine sound; S-02 |
| 7. Assignments | Sound; M-12 |
| 8. Extra work | One decision wins when four arrive at once; M-03 |
| 9. Attachments | Checks sound; S-03, M-05 |
| 10. Validation and pagination | M-04, M-07, M-08 |
| 11. Tenant isolation | Sound |
| 12. Roles and scopes | Routes sound; S-04 and rule 1 |
| 13. Idempotency and stale writes | Sound for keyed routes; S-01, M-14 |
| 14. Audit log | S-02, M-13 |
| 15. Migrations | Section 8 |
| 16. Errors and worker failures | M-02, M-04, M-05 |
| 17. Tests and CI | Q-01, section 10 |

## 10. Missing tests

1. Non-CSV and large bodies on import routes, with a memory limit (S-01).
2. Audit entries for each job transition (S-02).
3. Signature validity after changes to price, form or job (S-03).
4. Field-level visibility for each role, not just route access (S-04).
5. Retiring a status during a transition (M-01).
6. A real worker crash. Today's test calls the clean-up function directly (M-02).
7. Extra-work decisions on finished jobs, and at the same time (M-03).
8. NUL characters, storage outage and missing files (M-04, M-05).
9. Paging while new rows arrive (M-07).
10. Cancelling as each role, once rule 1 is decided.
11. Unit tests of transition evaluation, which §10.1 asks for. It is covered only through the API.
12. Upgrade of a realistic Phase 1 database (D-03).

The §10.3 browser test of lead to customer to job needs the Phase 3 screens.

## 11. Required corrections

**Before Phase 2 is accepted**

| Order | Correction | For |
| --- | --- | --- |
| 1 | Refuse the wrong content type before hashing, limit image parsing to the upload route, and hash raw bytes directly | S-01 |
| 2 | Build the shared packages before lint in CI, then confirm a green run | Q-01 |
| 3 | Write transitions and cancellations to `audit_log` in the same transaction | S-02 |
| 4 | Remove amounts and exception details for roles without permission | S-04 |
| 5 | Supersede the signature when price or scope changes, and recheck the version at upload | S-03. You need to define "material change" |
| 6 | Add tests 1 to 4 and correct PROGRESS.md | All of the above |

**Before Phase 3 starts:** M-01 to M-05, M-07, M-08, M-12, D-01, D-02, and your decisions on rules 1, 3, 6 and 10.

**Can be planned later:** M-06 and rule 11 before production; M-09 and M-14 before Phase 4; M-10, M-11, M-13, D-03, D-04 and section 6.

## 12. Decisions needed from you

1. **Signature:** which changes need a new signature? Suggested: approved extra work, and any change to the description, asset or job type.
2. **Cancelling:** may supervisors and dispatchers cancel jobs and move them before work starts? Suggested: yes, as the RBAC document proposes.
3. **Pending extra work:** should it block completion? Suggested: yes, and refuse decisions once a job is cancelled.
4. **Early finish:** should it free the remaining time? Suggested: yes.

## 13. Not verified

- Tests on Linux, because CI stops before them.
- Load and long-running behaviour.
- The 10 MB case of S-01 with default memory settings.
- Production deployment, backups and TLS.

## 14. Final status

**Not accepted: corrections required.** The design, tenant isolation and acceptance criteria hold up. Accept Phase 2 once S-01 to S-04 and Q-01 are fixed, tested and shown passing in CI. No correction has been started, and neither has Phase 3.
