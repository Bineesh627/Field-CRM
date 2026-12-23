# Production checklist

| | |
| --- | --- |
| Date | 2026-12-23, for commit `b2e1da4` with step 1 of the remediation plan |
| Result | **Not ready.** Do not enter real customer data yet |

Every item in sections 1 to 6 has to be **Done** before going live, or be accepted in writing by the product owner. Finding numbers
(SA) are explained in [SECURITY_AUDIT.md](SECURITY_AUDIT.md), steps in [DEPLOYMENT_GUIDE.md](DEPLOYMENT_GUIDE.md).

**States:** Done = checked in this audit. Open = known and not fixed. Missing = does not exist. Decide = needs the product owner.
Not checked = nobody has tried it.

## 1. Security of the application

| Item | State | Basis |
| --- | --- | --- |
| Companies are separated in the database and the API | Done | 97 security tests, `db:check` |
| Customers of one company are separated in the portal | Done | Every portal route is attacked in a test |
| Every route declares its access, and every role is tested on it | Done | `roles-and-routes.spec.ts` |
| No SQL injection, no raw HTML, protection against foreign sites | Done | Code review and tests |
| AI can only propose; a permitted person decides | Done | `ai-role.spec.ts`, `ai.spec.ts` |
| Forged and repeated WhatsApp calls have no effect | Done | `whatsapp.spec.ts`; not tried with Meta |
| No critical or high finding is open | **Open** | SA-03, SA-04. SA-01 and SA-02 are fixed |
| One company or stranger cannot stop the service for others | Done | `availability.spec.ts`; not under real load |
| Sign-in cannot be blocked for others | **Open** | SA-06. SA-02 is fixed |
| Uploads need a session before they are read | Done | `availability.spec.ts`. Limits in nginx are open (SA-05) |
| Limits for signed-in users and storage | **Open** | SA-11 |
| Second factor for administrators | Decide | SA-17, PO-15 |
| Malware scanning, or acceptance of the risk | Decide | SA-24, G-24 |

## 2. Correct work and money

| Item | State | Basis |
| --- | --- | --- |
| Stock, payments, credits and refunds cannot exceed their limits | Done | Integration tests; enforced by the database |
| Invoices with tax are locked until an accountant's approval is recorded | Done | `tax-lock.spec.ts`. **No approval exists** |
| Old invoices can always be settled | **Open** | SA-13 |
| Nothing is approved on finished or cancelled jobs | Decide | SA-12 |
| A job cannot get stuck in a retired status | **Open** | SA-14 |
| One company's failure does not stop background work for others | Done | `worker.spec.ts` |
| Background work survives an outage | **Open** | SA-08 |

## 3. Servers and settings

| Item | State | Basis |
| --- | --- | --- |
| Production configuration | Missing | SA-04 |
| Staging, set up the same way | Missing | SEC-46 |
| Domain, wildcard DNS and HTTPS | Missing | Guide, section 2 |
| Database, Redis and storage on a private network | Missing | No hosting chosen |
| `NODE_ENV=production` and all secrets newly created | Missing | Checks exist but have gaps: SA-10 |
| `TRUST_PROXY_HOPS` set and verified on the real server | Missing | The app refuses to start without it. Whether the number is right: guide, section 4, step 9 |
| Encrypted SMTP with a real provider | Missing | SA-10, PO-22 |
| Runtime logins cannot get around the separation of companies | Done | The app refuses to start otherwise |
| Restart, memory limits and health checks for every part | Missing | SA-04, SA-15 |
| Web server headers and limits | **Open** | SA-23 |

## 4. Data protection and recovery

| Item | State | Basis |
| --- | --- | --- |
| Automatic encrypted database backups, kept elsewhere | Missing | SA-03 |
| Point-in-time recovery | Missing | SA-03 |
| Versions or copies of the file storage | Missing | SA-03 |
| Agreed limits for data loss (RPO) and restore time (RTO) | Decide | Architecture 11.1 |
| Restore tried | Partly | A small test database only; not files and not real size |
| Restore drill at fixed times | Missing | |
| Erased customers stay erased after a restore | Missing | SA-16 |
| Erasing on request and removal of old texts | Done | `erasure.spec.ts`; 24 tests |
| Legal keeping periods for invoices, for each country | Decide | Ask a lawyer (D5) |

## 5. Operation

| Item | State | Basis |
| --- | --- | --- |
| Logs without passwords, tokens or message contents | Done, one doubt | R-06: mail errors may hold addresses |
| Log collection outside the servers | Missing | SA-15 |
| Figures and alerts for API, database, queue, worker and storage | Missing | SA-15 |
| Somebody receives alerts and knows what to do | Decide | No incident plan |
| Audit log copied outside the database | Missing | SA-22 |
| Way back after a faulty version | Not checked | R-08 |
| Load test with the expected number of companies and users | Not checked | SA-01, R-01 to R-04 |

## 6. Release

| Item | State | Basis |
| --- | --- | --- |
| CI is green on the exact commit | **Open** | Run 51211754431 failed at the browser tests (SA-18) |
| All tests pass locally | Done | 648 tests; 22 of 22 pass |
| No known vulnerable packages, no secrets in the history | Done | `npm audit`, gitleaks, 2026-12-23. Repeat for the release |
| Images scanned and fixed by digest | Missing | SA-18 |
| Independent review by a person | Missing | |
| Merged into `master` | **Open** | Not merged, as instructed |

## 7. Product acceptance

These are decisions of the product owner. This audit does not change them.

| Item | State |
| --- | --- |
| Phase 4: real phones, Android and iOS | Not checked |
| Phase 6 | **Conditionally accepted.** Tax approval by an accountant and a payment gateway are open |
| Phase 7: WhatsApp and AI | **Not accepted.** Steps 4 to 7 of [PHASE7_COMPLETION_PLAN.md](PHASE7_COMPLETION_PLAN.md) have not started |
| Trials with a real Meta number, the real AI model and real email | Not checked |
| Arabic wording reviewed by a native speaker | **Open** |
| Terms, privacy notice and processing agreements | Decide; legal advice needed |

WhatsApp and AI are off until they are set up, so Phase 7 does not have to be finished for a start without them. Its database
changes and screens are part of this version either way.
