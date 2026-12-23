# Security and production readiness audit

| | |
| --- | --- |
| Date | 2026-12-23 |
| Code | Branch `phase-3`, commit `b2e1da4` |
| Changes made by the audit | Documents only: this file, [PRODUCTION_CHECKLIST.md](PRODUCTION_CHECKLIST.md), [DEPLOYMENT_GUIDE.md](DEPLOYMENT_GUIDE.md) and [PROGRESS.md](PROGRESS.md). No code, test, migration or configuration was changed |
| Status | Remediation plan (section 8) approved by the product owner on 2026-12-23. **Step 1 is built, tested and pushed.** Steps 2 to 7 have not started |

## 1. Result

**Core Field is not ready for production.** The audit found four high-severity findings and no critical one. After step 1, two
high findings are still open: backup (SA-03) and production configuration (SA-04). The findings below describe the code as it
was audited, line numbers included; a "Status" line says what has been fixed since.

| Severity | Confirmed findings |
| --- | --- |
| Critical | 0 |
| High | 4 |
| Medium | 14 |
| Low | 7 |

- **No way to read or change another company's data was found**, and none to reach another customer's records in the portal.
- **The main weakness is availability.** One company's ordinary import held up every other company for 12 seconds, and one stranger can block sign-in for everybody.
- **The product cannot be operated safely yet.** The repository has no backup or restore, no production configuration and no monitoring.

This is a code review with tests. It is not a certification, a penetration test by an outside party or a statement of
legal or tax compliance. The reviewer is an AI assistant of the same kind that wrote the code, so a review by an independent
person is still worthwhile.

## 2. How it was checked

- **Read:** all 18 migrations, the database checks, the API, the worker, the session, storage and sync code of the three web apps, and the Docker, nginx and CI files.
- **Ran:** the project's own checks on this commit (table below).
- **Attacked:** temporary probes against the real API code with throwaway databases, under the real runtime logins. They ran in a private copy and are not in the repository.
- **Restored:** a dump of a small test database onto a second, empty server.

The development database and the running development stack were not touched. No real or third-party service was contacted.

| Check on `b2e1da4` | Result |
| --- | --- |
| Lint and type checks | Pass |
| Unit and screen tests | 150 of 150 pass |
| Integration tests | 353 of 353 pass |
| Security tests | 97 of 97 pass |
| Offline sync tests | 31 of 31 pass |
| Browser journeys | 22 of 22 pass |
| `db:check` on a fresh database and on the restored one | Pass |
| `npm audit`, all packages | 0 known vulnerabilities |
| Secret scan of the whole history (gitleaks) | No leaks found |
| GitHub CI run 51211754431 | **Failed**, see SA-18 |

**How sure each finding is.** *Reproduced*: a probe showed it. *Read*: the code or its absence proves it, but it was not run.
Section 5 lists possible risks that are neither.

**Severity**

| Level | Meaning |
| --- | --- |
| Critical | Data of another company or full control can be taken now |
| High | All companies can lose the service or their data. Blocks production |
| Medium | Limited harm, or harm under conditions that will occur in normal use |
| Low | Small effect, or an extra layer of protection |

## 3. High findings

### SA-01 One company's import stops the API for every company

| | |
| --- | --- |
| Status | **Fixed** in step 1. A 2,000-row import runs in batches of 50 rows. The API gives up on a lock after 5 s, on a statement after 15 s and on a connection after 5 s, and answers 503 `BUSY`. One company holds half of the connections at most |
| Severity | **High**, reproduced |
| Where | [import.processor.ts:32](../apps/backend/src/modules/imports/import.processor.ts#L32), [customers.service.ts:127](../apps/backend/src/modules/customers/customers.service.ts#L127), [database.ts:18](../apps/backend/src/kernel/database/database.ts#L18); `POST /api/v1/imports/*`, `POST /api/v1/customers` |
| Reproduction | Import a CSV of 2,000 customers, which is the permitted size, in company A. While it runs, send ten "create customer" requests in company A. Then call `GET /api/v1/me` in company B |
| Measured | The import took 12.7 s. Company B waited **12.2 s** instead of 26 ms. When a row lock was held without end, company B and `/health/ready` got no answer within the 8 s measured |
| Cause | An import keeps one lock for the whole file. Every new customer of that company waits for it and keeps a database connection. The API has 10 connections for all companies, and no time limit: `statement_timeout`, `lock_timeout` and `idle_in_transaction_session_timeout` are all 0 |
| Business impact | Normal office work in one company stops all others. One stuck transaction stops the whole service until somebody steps in |
| Remediation | Set the three time limits, and a limit on waiting for a connection, for the API and the worker. Answer 503 when it is exceeded. Import in small batches, each with its own short lock. Cap how many connections one company can hold |
| Regression test | During a 2,000-row import and ten waiting creates, another company's request answers within 1 s. A held row lock ends in an error within the limit, and `/health/ready` keeps answering |

### SA-02 Behind an HTTPS proxy, all users share one sign-in limit

| | |
| --- | --- |
| Status | **Fixed** in step 1. Production refuses to start without `TRUST_PROXY_HOPS`, and a warning is logged when most requests come from one private address. Whether the number is right must still be checked on the real server |
| Severity | **High**, reproduced |
| Where | [config.ts:25](../apps/backend/src/kernel/config.ts#L25), [docker-compose.yml:120](../docker-compose.yml#L120), [auth.service.ts:48](../apps/backend/src/modules/auth/auth.service.ts#L48); every limit that counts by address |
| Reproduction | Use the value from `docker-compose.yml`, `TRUST_PROXY_HOPS=1`, and add the HTTPS proxy that `nginx.conf` says stands in front. Send 50 wrong sign-ins from 50 different addresses, then sign in correctly at another company |
| Measured | The correct sign-in was refused with 429 |
| Cause | With two proxies the value has to be 2. With 1, the API takes the HTTPS proxy's address for everyone's. The default is 0. Nothing checks or reports it, also not in production |
| Business impact | Fifty sign-ins in 15 minutes, wrong or right, block sign-in for all companies. Anybody can do it on purpose. Password resets, sign-ups and portal links share the fault, and the audit log records the wrong address |
| Remediation | Require `TRUST_PROXY_HOPS` in production and refuse to start without it. Describe how to verify it (done in the deployment guide). Log a warning when most requests come from one private address |
| Regression test | A production configuration without the value is refused. With two proxies and the value 2, 50 failures from one address do not affect another |

### SA-03 There is no backup, and no tested way to restore

| | |
| --- | --- |
| Severity | **High**, readiness gap, read |
| Where | The whole repository. Required by SEC-44 and architecture section 11.1 |
| Reproduction | Search the repository for a backup job, script or schedule: there is none. A dump as `cf_migrator`, the obvious login to use, **fails** with "query would be affected by row-level security policy" (reproduced) |
| Business impact | A lost disk, a bad migration or a mistake loses all data of all companies: customers, invoices, signatures and photos |
| Remediation | Choose hosting with encrypted automatic backups and point-in-time recovery, or build it. Version the file storage. Agree how much data may be lost (RPO) and how long a restore may take (RTO). Practise a full restore |
| Regression test | A scheduled restore drill that restores database and files, then runs `db:check` and compares record counts |

A trial restore of a small database worked, with the right roles created first. The steps are in the deployment guide. File storage, encryption and point-in-time recovery were not tried.

### SA-04 There is no production deployment configuration

| | |
| --- | --- |
| Severity | **High**, readiness gap, read |
| Where | [docker-compose.yml](../docker-compose.yml) |
| Reproduction | The compose file is the only way to run the product, and it says it is for development. It sets `NODE_ENV: development`, which switches off all production checks in `config.ts` and publishes the API description |
| Also missing | Restart policy, memory limits, health checks for API, worker and web, HTTPS. SMTP user, password and encryption cannot be passed in, and mail goes to a test mailbox. Storage falls back to a key that is written in the repository |
| Business impact | Whoever deploys what is there runs without the safety checks, with a published storage key and without real email. A crashed API stays down |
| Remediation | Add a separate production configuration (compose file or the hosting platform's own) with `NODE_ENV=production`, no default secrets, restart, limits, health checks, HTTPS and real SMTP. Set up staging the same way |
| Regression test | CI starts the production configuration with generated secrets, signs in over HTTPS, and confirms that it refuses to start when a secret is missing |

## 4. Medium and low findings

### Medium

#### SA-05 File uploads are read into memory before sign-in is checked

| | |
| --- | --- |
| Status | **Fixed in the API** in step 1. The session, or the form of Meta's signature, is checked before the body is read. At most 5 large bodies per company and 20 in all are in memory. **Open:** limits in nginx come with step 2, because they also need the visitor's real address |
| Severity | Medium, reproduced. Phase 2 audit M-06, still open |
| Where | [app.setup.ts:29](../apps/backend/src/app.setup.ts#L29); `PUT /api/v1/attachments/:id/content`, `PUT /api/v1/sync/reviews/:id/files/:id` (10 MB), webhook (3 MB), imports (2 MB) |
| Reproduction | Open 40 connections without signing in, and send almost 10 MB on each |
| Measured | The API held 400 MB. The 401 came only after the last byte. Tested directly against the API; nginx collects slow uploads first, which softens this but does not stop it |
| Business impact | A stranger can exhaust the server's memory, and the API stops for all companies |
| Remediation | Check the session before reading the body. Limit how many uploads run at once. Add connection and rate limits in nginx |
| Regression test | An upload without a session gets 401 before its body is sent, and memory does not grow |

#### SA-06 Anyone who knows an email address can keep its owner out

| | |
| --- | --- |
| Severity | Medium, reproduced |
| Where | [auth.service.ts:47](../apps/backend/src/modules/auth/auth.service.ts#L47); `POST /api/v1/auth/login` |
| Reproduction | Send 10 wrong passwords for an address, then sign in as its owner with the right password from elsewhere: 429 |
| Business impact | A former employee can lock an administrator or dispatcher out for as long as they like, with 10 requests every 15 minutes |
| Remediation | Count failures by account and address together, with a higher limit for the account alone. Tell the owner by email |
| Regression test | Ten failures from one address do not stop the right password from another. Guessing from many addresses is still slowed |

#### SA-07 A lost answer while renewing the session signs the person out

| | |
| --- | --- |
| Severity | Medium, reproduced |
| Where | [auth.service.ts:127](../apps/backend/src/modules/auth/auth.service.ts#L127); `POST /api/v1/auth/refresh` |
| Reproduction | Renew a session, drop the answer, and send the same request again: 401, and the new session is dead too |
| Business impact | Field workers on weak connections have to enter their password again on site. Their unsent work is kept. The audit log fills with false theft warnings, which hide a real one |
| Remediation | For a few seconds after a renewal, accept a repeat from the same device and browser, once. Later repeats still end the session |
| Regression test | A repeat at once succeeds. A repeat after the grace time, or from another device, ends the session |

#### SA-08 Background work is lost after a short outage or a crash

| | |
| --- | --- |
| Severity | Medium. The crash was reproduced; the email part was read. Includes Phase 2 audit M-02 |
| Where | [worker.ts:52](../apps/backend/src/worker.ts#L52), [jobs.ts:64](../apps/backend/src/worker/jobs.ts#L64) |
| Reproduction | (a) Stop the worker twice in the middle of a job: the queue gives up after 1 of 5 attempts, and the clean-up is skipped because it waits for the fifth. (b) Email is tried 5 times, with waits of 75 seconds in total, and then dropped with one log line |
| Business impact | After a mail outage of a few minutes, invitations, password resets, portal links, invoice reminders and SLA warnings are gone, and nobody is told. An import stays "queued", and an AI request for the same record is refused as "already asked", both without end |
| Remediation | Keep email in the database with its state, retry it for hours and show failures to an administrator. Let a regular sweep find work that stays unfinished, as already happens for WhatsApp events |
| Regression test | A mail server that is down for an hour still leads to exactly one delivered email. A worker killed twice leaves no import or AI request waiting |

#### SA-09 One failing company stops email and clean-up for the companies after it

| | |
| --- | --- |
| Status | **Fixed** in step 1. The relay and the clean-up go on with the next company and report the failures at the end |
| Severity | Medium, reproduced |
| Where | [jobs.ts:64](../apps/backend/src/worker/jobs.ts#L64) `relayOutbox`, [jobs.ts:281](../apps/backend/src/worker/jobs.ts#L281) `cleanup` |
| Reproduction | Make the first company's step fail. The company after it is not reached, in either function |
| Business impact | While the fault lasts, other companies get no email, imports, exports or incoming WhatsApp messages. Old texts are not removed when the company's own setting says so |
| Remediation | Handle each company separately and report the failures at the end, as `sweep` already does |
| Regression test | With one failing company, all others are still served and the failure is reported |

#### SA-10 Unsafe production settings are accepted

| | |
| --- | --- |
| Severity | Medium, reproduced |
| Where | [config.ts:75](../apps/backend/src/kernel/config.ts#L75), [mailer.ts](../apps/backend/src/modules/notifications/mailer.ts), [provision.ts](../infrastructure/database/src/provision.ts) |
| Reproduction | Load a production configuration with the database password `change-me`, storage over plain `http`, email without required encryption and no proxy setting: it is accepted |
| Business impact | Password reset and portal links can travel unencrypted. A forgotten placeholder password protects all data. Database passwords of 8 characters are accepted |
| Remediation | In production, refuse placeholder database passwords and plain `http` storage, require encrypted email, and require encrypted database and Redis connections unless an operator states that the network is private. Raise the minimum to 24 characters |
| Regression test | One refused configuration for each rule |

#### SA-11 Signed-in users have no limits

| | |
| --- | --- |
| Severity | Medium, reproduced |
| Where | All `/api/v1` routes except sign-in and a few others; attachments and held files |
| Reproduction | 500 dashboard requests in 6 s, all answered. One field worker stored 150 files on one job, with no limit in sight |
| Business impact | One faulty script or one bad account can slow all companies and fill the storage at your cost |
| Remediation | A limit per user and per company, with stricter ones for reports, exports, imports and uploads. A storage allowance per company. Remove announced files that never arrive |
| Regression test | Requests above the limit get 429 and other companies do not notice. An upload above the allowance is refused |

#### SA-12 Extra work can be approved on a finished or cancelled job

| | |
| --- | --- |
| Severity | Medium, reproduced. Phase 2 audit M-03, still open |
| Where | [extra-work.service.ts:52](../apps/backend/src/modules/jobs/extra-work.service.ts#L52); `POST /api/v1/extra-work/:id/approve`. The portal refuses cancelled jobs but not finished ones |
| Reproduction | Request 999.00 of extra work, finish the job with a signature, then approve. Do the same on a cancelled job. Both answer 200 |
| Business impact | The finished job loses its valid signature, so its proof of acceptance is gone. A charge exists for work that was cancelled |
| Remediation | **Needs your decision** (rule 3 of the Phase 2 audit). Suggested: a job cannot be finished with undecided extra work, and nothing is approved once it is finished or cancelled |
| Regression test | Approval by staff and by the customer is refused in both states, also when both happen at the same moment. The signature stays |

#### SA-13 Changing the company currency leaves invoices that cannot be settled

| | |
| --- | --- |
| Severity | Medium, reproduced |
| Where | [settings.service.ts:51](../apps/backend/src/modules/tenants/settings.service.ts#L51), [settlement.service.ts:196](../apps/backend/src/modules/billing/settlement.service.ts#L196), [reminders.service.ts:100](../apps/backend/src/modules/billing/reminders.service.ts#L100) |
| Reproduction | Issue an invoice of KWD 12.505. Change the company to AED with 2 decimals. Paying 12.505 is refused, 12.50 is accepted, and the remaining 0.005 can never be paid. A draft in KWD can still be issued. The reminder email cuts the amount to the new decimals (read) |
| Business impact | Wrong amounts in emails and an open balance that nobody can close |
| Remediation | Refuse a change of currency or decimals once documents exist, or store the decimals with each document and use those |
| Regression test | The change is refused, or the old invoice can be paid in full and its reminder shows 12.505 |

#### SA-14 A status can be retired while a job moves into it

| | |
| --- | --- |
| Severity | Medium, reproduced 8 of 8 times. Phase 2 audit M-01, still open |
| Where | [workflows.service.ts:60](../apps/backend/src/modules/workflows/workflows.service.ts#L60), [jobs.service.ts:305](../apps/backend/src/modules/jobs/jobs.service.ts#L305) |
| Reproduction | Send "retire status Accepted" and "move this job to Accepted" at the same moment. Both succeed |
| Business impact | The job stands in a status that no longer exists for the office. If the allowed moves were changed too, it cannot go on |
| Remediation | Let a move hold a shared lock on the workflow, which an edit already locks for itself |
| Regression test | In many parallel attempts, one of the two is always refused |

#### SA-15 Nobody is told when something breaks

| | |
| --- | --- |
| Severity | Medium, readiness gap, read |
| Where | API and worker. Required by architecture section 11.2 |
| Reproduction | There are structured logs and two health addresses. There are no figures, alerts or error collection. The worker has no health check, and `/health/ready` does not look at file storage |
| Business impact | Failed email, a dead worker, SLA checks that stopped or an attack on sign-in go unnoticed until a customer calls |
| Remediation | Publish the figures that section 11.2 lists, on a private address. Add a worker heartbeat and alerts, and keep logs outside the servers |
| Regression test | Stopping the worker or the storage raises an alert in staging |

#### SA-16 Restoring a backup brings erased customers back

| | |
| --- | --- |
| Severity | Medium, readiness gap, read |
| Where | [018_erasure_retention.sql](../infrastructure/database/migrations/018_erasure_retention.sql) |
| Reproduction | The list of erased customers exists only in the database it describes. After a restore to an earlier time, both the erasure and the record of it are missing |
| Business impact | People who were told that their data is gone are in the system again |
| Remediation | Write each completed erasure (IDs only) to a place outside the database, and add a command that repeats them after a restore. Limit how long backups are kept |
| Regression test | Erase, restore an older copy, run the command: the customer is gone again |

#### SA-17 Administrators sign in with a password only

| | |
| --- | --- |
| Severity | Medium, known gap, read. Decision PO-15 |
| Where | `POST /api/v1/auth/login` |
| Reproduction | There is no second factor and no check against known leaked passwords. Passwords have at least 12 characters |
| Business impact | One stolen administrator password opens all customers, invoices, exports and settings of that company |
| Remediation | **Needs your decision.** Suggested: a second factor (authenticator app or passkey), required for administrators, and refusal of known leaked passwords |
| Regression test | An administrator without the second factor gets no session. Recovery codes work once |

#### SA-18 The code does not pass CI, and its build parts are not fixed

| | |
| --- | --- |
| Severity | Medium, confirmed |
| Where | [ci.yml](../.github/workflows/ci.yml), [Dockerfile](../infrastructure/docker/Dockerfile) |
| Reproduction | Run 51211754431 on this commit failed at the browser tests; lint, types, build, `npm test`, `images` and `scan` passed. The failing test is unknown, because the log needs a GitHub sign-in. The original session is following this up. Separately, GitHub actions and base images are named by tag, which can change, and images are not scanned |
| Business impact | No proof that this version works outside the developer's machine. A changed upstream part would get into the product unseen |
| Remediation | Find and fix the failure. Fix actions and images by digest, scan the images, and allow deployment only from a commit that passed |
| Regression test | A green run on the commit to be released |

### Low

| ID | Finding | Where and reproduction | Impact | Remediation | Regression test |
| --- | --- | --- | --- | --- | --- |
| SA-19 | **A NUL character causes an internal error.** Reproduced; Phase 2 audit M-04 | `POST /api/v1/customers` with a NUL in the name, or `GET /api/v1/customers?q=a%00b`: 500 | Noise in logs and alerts | Refuse it in the shared text rule | Both answer 400 |
| SA-20 | **A storage failure looks like a program error.** Reproduced; M-05 | Upload while the storage is down: 500 `INTERNAL_ERROR`, and `/health/ready` still says 200 | The cause is hard to find. Phones do try again | Answer 503 `STORAGE_UNAVAILABLE`; report storage in monitoring | Upload and download give 503 |
| SA-21 | **Password reset takes longer for accounts that exist.** Reproduced | `POST /api/v1/auth/password/forgot`: median 18 ms against 14 ms on this machine | With many measurements, somebody may learn who has an account. Harder over the internet | Do the same work in both cases | Both paths write one queue entry |
| SA-22 | **Some changes are missing from the audit log.** Read | Assigning, rescheduling, editing a job and raising an exception are only in the job history ([assignments.service.ts:51](../apps/backend/src/modules/jobs/assignments.service.ts#L51)). There is also no copy of the audit log outside the database | Investigations need two places, and a database administrator could alter the only copy | Write these to the audit log. Send a copy to separate storage | Each action leaves an audit entry |
| SA-23 | **The web server lacks some protections.** Reproduced from its answers | [nginx.conf](../infrastructure/docker/nginx.conf): no HSTS and no limits; the admin app has no Permissions-Policy; the original protocol is reported as `http` behind HTTPS; the container starts as root | Weaker second line of defence | Add the headers and limits, pass the protocol on, use an unprivileged image | A header test against the real nginx image |
| SA-24 | **Files are not scanned for malware.** Known, G-24 | Size, real type and checksum are checked, and files download as attachments | A harmful PDF could be passed on to office or customer | Accept the risk in writing, or scan before release | A test virus file is refused |
| SA-25 | **Documents are out of date.** Read | README calls the customer portal empty and the product Phase 1. Acceptance and Phase 7 documents still say that step 3 is not pushed | Wrong steps during an incident | Correct them | None |

## 5. Possible risks, not confirmed

These follow from the design but were not shown to cause harm.

| ID | Risk | Why it may matter |
| --- | --- | --- |
| R-01 | One company's AI requests or imports can take all five worker places | All background work shares one queue. An AI call may take minutes |
| R-02 | Slow answers from Meta delay other companies | Messages are sent one after another, with up to 15 s each |
| R-03 | The worker slows down with many companies | It opens at least one transaction for every company every 2 s and every 5 s. Not measured with many companies |
| R-04 | Search slows down with very large lists | No index supports "contains" search. With 20,000 customers and 20,000 jobs, lists, search, dashboard and the operations report took at most 114 ms. With 100,000 it is not known: filling the tables alone took more than the two minutes allowed |
| R-05 | Erasing a customer of a very large company takes long | It searches the company's whole audit log in one transaction |
| R-06 | Log lines may hold email addresses | Mail servers repeat the recipient in their error texts |
| R-07 | `CREDENTIALS_KEY` cannot be changed gradually | After a leak, every company has to enter its WhatsApp token again |
| R-08 | An older version of the app may not work after a new migration | Migrations have no way back, and this was never tried |
| R-09 | Payments can carry any date in the past | Reports for closed periods can change |
| R-10 | The portal's second line of defence does not cover staff-only tables | Application code does protect them, and tests confirm it |
| R-11 | Two people deciding on extra work and the job at the same moment can block each other | The database ends one of them with "try again" |
| R-12 | Database functions of migration 012 leave the temporary schema out of their search path | Only useful to somebody who can already run SQL |
| R-13 | A stop of the worker has no time limit | Docker ends it after 10 s, which leads to SA-08 |

**Risks you have accepted earlier**, unchanged: no PIN in the field app, so whoever unlocks the phone sees up to seven days of
work; the file with unsent work is not encrypted; a portal link works until it expires or is revoked; removing names before AI
use cannot find names nobody recorded.

## 6. All 22 areas

| # | Area | Result | Findings |
| --- | --- | --- | --- |
| 1 | Tenant isolation, row-level security | **Sound.** Forced on every company table; without a company nothing is visible; links between tables include the company | none |
| 2 | Database grants and roles | **Sound.** Exact rights are checked by `db:check`. The app refuses a login that is too powerful | SA-10 |
| 3 | Staff sign-in, token rotation | Sound design: Argon2id, only hashes stored, one-time tokens, stolen tokens end the session | SA-02, SA-06, SA-07, SA-17, SA-21 |
| 4 | Portal boundary | **Sound.** Own key, cookie, guard and session table. Every portal route has an attack test | R-10 |
| 5 | Roles and permissions | **Sound.** Every route declares its access and is denied otherwise. All roles are tested on all routes | none |
| 6 | Access by ID, cross-company | **Sound.** Other companies' and unassigned records answer 404 | none |
| 7 | SQL injection, input checks | **Sound.** No injection found; unknown fields are refused | SA-19 |
| 8 | XSS and CSRF | **Sound.** No raw HTML in the apps, strict content policy, SameSite cookies plus header and origin check | SA-23 |
| 9 | File uploads | Checks sound: size, real type, checksum, server-made paths | SA-05, SA-11, SA-20, SA-24 |
| 10 | Offline devices | **Sound** within the accepted limits: encrypted store, removal after 7 days, blocked phones stop at once | SA-07 |
| 11 | Idempotency and retry | API sound: key and change are stored together. The worker is weaker | SA-08 |
| 12 | Workflow and job moves | Mostly sound: only configured moves, version checked under lock | SA-12, SA-14 |
| 13 | Stock and money | Mostly sound: exact arithmetic, limits enforced by the database, stock cannot go below zero, issued invoices are fixed, tax lock holds | SA-13 |
| 14 | Webhooks | **Sound.** Signature checked first over the exact bytes; repeats have no effect | SA-05 |
| 15 | AI approval | **Sound.** The AI login can only propose. Accepting checks permission, age and version again and uses the ordinary services | R-01 |
| 16 | Audit log | Append-only, also for the table owner | SA-22 |
| 17 | Secrets and settings | None in the repository or its history; errors never print values | SA-04, SA-10 |
| 18 | Logging, monitoring | Logs leave out bodies and secrets. No monitoring | SA-15 |
| 19 | Backup and restore | **Missing** | SA-03, SA-16 |
| 20 | Docker, deployment | Development only | SA-04, SA-18, SA-23 |
| 21 | Performance | Reads are fast at the tested size. Waiting is not limited | SA-01, SA-09, R-03, R-04 |
| 22 | Automated tests | Strong: 631 tests and 22 browser journeys | See below |

**What the tests do not cover:** the findings above, the real nginx image, the compiled worker as a running process, a
production configuration, restore, load, and several API or worker processes at the same time.

## 7. Not checked

- Real WhatsApp, the real AI model, real email delivery and real phones.
- A server on the internet: HTTPS, firewall, DNS, hosting account and its access rights.
- The contents of `.env`, which was not opened, and the development database.
- Load with many users or many companies, and long running times.
- Backup of file storage, encryption of backups and point-in-time recovery.
- The source code of third-party packages. Only known vulnerabilities were looked up.
- Tax rules and legal duties in any country.
- Screens of the admin app one by one. Its session handling and unsafe browser functions were checked; permissions are enforced by the API.

## 8. Remediation plan

**Approved on 2026-12-23.** Each step is done in this order, each finding with its regression test, and all tests
run again after each step. Applied migrations 001 to 018 stay as they are; any database change gets a new migration.

| Step | Goal | Findings | Needs from you |
| --- | --- | --- | --- |
| 1 | One company or stranger cannot stop the others | SA-01, SA-02, SA-05, SA-09 | Nothing. **Built, tested and pushed** |
| 2 | A safe way to run it | SA-04, SA-10, SA-18, SA-23, nginx limits of SA-05 | Hosting, domain, email provider; access to the CI log |
| 3 | Data can be recovered | SA-03, SA-16 | How much data may be lost, how long a restore may take, how long backups are kept |
| 4 | Failures are noticed and work is not lost | SA-08, SA-15, SA-20 | Who gets alerts, and how |
| 5 | Sign-in and limits | SA-06, SA-07, SA-11, SA-17, SA-21 | Second factor: for whom, and which kind |
| 6 | Correct jobs and money | SA-12, SA-13, SA-14 | The rule for extra work on finished jobs; whether the currency may ever change |
| 7 | Remaining points | SA-19, SA-22, SA-24, SA-25 and section 5 | Accept missing malware scanning, or have it added |

Steps 1 to 4 are the minimum before real customer data is entered. Step 6 can start without hosting decisions.

## 9. What was fixed

### Step 1 (2026-12-23)

| Finding | Before | After | Regression test |
| --- | --- | --- | --- |
| SA-01 | Another company waited 12.2 s during an import. A lock that was never released stopped everybody | Another company is answered within 1 s in both cases. The blocked company gets 503 `BUSY` | `tests/integration/availability.spec.ts` |
| SA-02 | 50 failed sign-ins from anywhere blocked all companies | They count for the visitor's own address, also when the visitor invents further ones | `availability.spec.ts`, `kernel.spec.ts` |
| SA-05 | 40 uploads without a session held about 400 MB | About 6 MB, and each gets its 401 | `availability.spec.ts` |
| SA-09 | Companies after a failing one were not reached | They are | `tests/integration/worker.spec.ts` |

The scenarios in `availability.spec.ts` were also run in a private copy with the fixes of SA-01, SA-02 and SA-05 taken out. They
failed there, as they should.

**What behaves differently:**

- **Imports are no longer all or nothing.** An import that is interrupted goes on after its last finished batch. If it is given up, the message says how many rows were done. Sending the file again skips those rows as duplicates.
- **503 `BUSY` is new.** The field app sends its work again later by itself. The other apps show a message, whose Arabic text still needs a native speaker's review.
- **The API and the worker need `TRUST_PROXY_HOPS` in production.**

No migration was needed, and none was changed.

| Check after step 1 | Result |
| --- | --- |
| Lint and type checks | Pass |
| Unit and screen tests | 154 of 154 pass |
| Integration tests | 366 of 366 pass |
| Security tests | 97 of 97 pass |
| Offline sync tests | 31 of 31 pass |
| Browser journeys | 22 of 22 pass |
| GitHub CI | Runs on the push of this step; the result is not recorded here yet |
