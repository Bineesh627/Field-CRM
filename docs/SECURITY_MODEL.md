# Security Model

Status: **requirements and plan**. No control is implemented yet. Source: Revision 4, with Revision 3 where not superseded. Issue IDs are defined in [ARCHITECTURE_DECISIONS.md](ARCHITECTURE_DECISIONS.md).

## 1. What we protect, and from whom

| Asset | Main threats |
| --- | --- |
| Tenant data | Another tenant's staff, a missing filter, a forged tenant ID, a misconfigured database role |
| Customer data inside a tenant | Another customer through the portal (IDOR), an over-permitted staff role |
| Sessions and links | Theft, replay, a leaked magic link, CSRF, a lost phone |
| Money and stock records | Double submission, races, unauthorised refunds, edits to issued documents |
| Audit trail | Tampering, or actions attributed to the wrong person |
| Offline data on phones | Lost or shared devices, XSS, browser storage loss |
| AI and messaging | Prompt injection in customer messages, replayed or forged webhooks |

## 2. Trust boundaries

| Boundary | Control |
| --- | --- |
| Browser or phone to API | Tenant from subdomain, session match, guard, DTO validation |
| Staff to portal | Separate routes, audience, signing key and session store |
| API to database | Low-privilege login, tenant-scoped transaction, forced RLS |
| Before a tenant is known | Only `lookup_tenant`, `lookup_channel` and `signup_tenant` |
| Queue to worker | Tenant ID in the job payload, reapplied as transaction context |
| WhatsApp to API | Signature check before anything else |
| Model output to core data | Suggestions only; a permitted person applies them |
| Client to object storage | Short-lived scoped access; verified before use |

**Database roles**

| Role | Login | Access |
| --- | --- | --- |
| Migration owner | Deployment only | Owns tables; never available to the application |
| `cf_api` via `cf_api_login` | Yes | Tenant data under RLS; no update or delete on append-only tables |
| `cf_ai` via `cf_ai_login` | Yes | Reads approved tables, inserts suggestions |
| `cf_provisioner` | No (ADR-016) | Owns the four pre-tenant functions |
| Worker role | Yes (ADR-014) | As `cf_api`, plus listing tenant IDs for sweeps |
| Retention role | Separately controlled | Audit archiving under an approved policy |

## 3. Security-critical requirements

"Source" is the architecture unless marked **P** (proposed in this review). "Phase" is when it is first enforced.

### Tenant and customer isolation

| ID | Requirement | Source | Phase |
| --- | --- | --- | --- |
| SEC-01 | The tenant comes from the subdomain and matches the session; it is never read from the body | Rev 3 | 1 |
| SEC-02 | Every request sets the tenant inside its transaction, so it cannot leak through a pooled connection | Rev 3 | 1 |
| SEC-03 | RLS is forced on every tenant table; missing context returns and inserts nothing | Rev 3, §3.4 | 1 |
| SEC-04 | Foreign keys between tenant records include `tenant_id` | Rev 3 | 1 |
| SEC-05 | Runtime logins own no tables and cannot bypass RLS; secrets come from the secret manager | §3.3 | 1 |
| SEC-06 | Tests connect with real runtime logins | §3.4 | 1 |
| SEC-07 | Every portal query filters by the session's `customer_id`, because RLS separates only tenants | Rev 3 | 5 |
| SEC-08 | Cross-customer asset and contract links are rejected | §2.2 | 2, 6 |
| SEC-09 | `SECURITY DEFINER` functions have a fixed `search_path`, narrow rights and no dynamic SQL from input | §3.3 | 1 |

### Authentication and sessions

| ID | Requirement | Source | Phase |
| --- | --- | --- | --- |
| SEC-10 | Passwords use Argon2id | Rev 3 | 1 |
| SEC-11 | Refresh tokens rotate and only hashes are stored | Rev 3 | 1 |
| SEC-12 | Reuse of an old refresh token revokes the whole session family | **P** (G-03) | 1 |
| SEC-13 | Staff and portal tokens are rejected on each other's routes | Rev 3 | 1, 5 |
| SEC-14 | Magic links expire and can be revoked; revoking one ends its sessions; both are checked on each request | Rev 3 | 5 |
| SEC-15 | Portal token queries filter by `tenant_id` as well as hash | Rev 3 | 5 |
| SEC-16 | Cookies are HttpOnly, Secure, host-only and SameSite, with CSRF protection on cookie-authenticated writes | HttpOnly: Rev 3; rest **P** (G-23) | 1 |
| SEC-17 | Signup has email verification, reserved slugs and rate limits | Rev 3 | 1 |
| SEC-18 | Login and reset are rate-limited and do not reveal whether an account exists | **P** | 1 |
| SEC-19 | Deactivating a user or revoking a device stops refresh and sync | §4 | 1, 4 |

### Authorisation and audit

| ID | Requirement | Source | Phase |
| --- | --- | --- | --- |
| SEC-20 | Deny by default; a route without a declared guard fails the build | Rev 3 | 1 |
| SEC-21 | Each job transition checks its own permission, fields and reason | §2.5 | 2 |
| SEC-22 | The last tenant admin is protected under concurrency | §8 | 1 |
| SEC-23 | Self-approval is refused; the admin override is logged | Rev 3 | 2, 6 |
| SEC-24 | Audit rows cannot be updated or deleted: no grant, plus a trigger. Truncation is also blocked (**P**) | §3.2 | 1 |
| SEC-25 | Audit names the true actor: user, customer or system | §3.1 | 1 |

### Data, input and integrity

| ID | Requirement | Source | Phase |
| --- | --- | --- | --- |
| SEC-26 | Stored idempotency responses hold the minimum personal data and are purged on schedule | Purge: Rev 3; minimum **P** | 1 |
| SEC-27 | Offline writes are idempotent; a reused key with a different body gets 422 | Rev 3, §2.10 | 1 |
| SEC-28 | All input is validated; sort keys are allowlisted | §7 | 1 |
| SEC-29 | Errors never reveal internals or another tenant's records | §7.1 | 1 |
| SEC-30 | Logs exclude passwords, tokens, magic links, payment credentials and signatures | §11.2 | 1 |
| SEC-31 | Uploads are checked for size, real type, ownership and checksum before use | §4.3 | 2 |
| SEC-32 | Strict Content Security Policy; no unsafe HTML injection | §4.1 | 3 |
| SEC-33 | CSV exports neutralise formula cells; imports limit size and rows | **P** | 2, 6 |
| SEC-34 | Payments lock the invoice, reject overpayment by default and never trust client status | §2.9 | 6 |
| SEC-35 | Refunds are separately authorised, idempotent and audited | §2.9 | 6 |
| SEC-36 | Issued invoices cannot be altered | Rev 3 | 6 |

### Offline, messaging and AI

| ID | Requirement | Source | Phase |
| --- | --- | --- | --- |
| SEC-37 | No passwords, refresh tokens or raw magic links in IndexedDB | §4.1 | 4 |
| SEC-38 | Only data needed for assigned work is cached, with a documented retention period | §4.1 | 4 |
| SEC-39 | A device ID alone proves nothing; the credential is stored hashed | §4 | 4 |
| SEC-40 | Webhook signatures are checked first, and replays have no effect | Rev 3 | 7 |
| SEC-41 | Inbound text is untrusted and the model has no write tools | Rev 3 | 7 |
| SEC-42 | The AI role reads only approved tables and cannot change core records | Rev 3, §3.4 | 7 |
| SEC-43 | Accepting a suggestion rechecks permission, expiry and target version in one transaction | Rev 3 | 7 |

### Operations

| ID | Requirement | Source | Phase |
| --- | --- | --- | --- |
| SEC-44 | Encrypted automated backups, point-in-time recovery, separate credentials and restore drills | §11.1 | Before production |
| SEC-45 | Migrations run under their own identity | §11.3 | 1 |
| SEC-46 | Separate development, staging and production | §11.3 | Before production |
| SEC-47 | Dependency and secret scanning in CI | §4.1 (patching); scanning **P** | 1 |

## 4. Findings that need care

1. **A provisioner login would undermine isolation (C-05).** RLS policies written for `cf_provisioner` apply to its members. A login with that membership could read every tenant's ID and slug and insert an administrator into any tenant. The API does not need it.
2. **Portal isolation has one layer, not four.** Within a tenant, only application code separates customers. The IDOR suite must discover routes automatically, so a new endpoint cannot be missed. A second RLS setting for the customer could add depth and is worth considering in Phase 5.
3. **Silent backfills (C-06).** Forced RLS can make a migration change nothing and still succeed.
4. **Cross-tenant sweeps (G-02).** The tempting fix is a role that bypasses RLS. ADR-014 avoids that.
5. **Slug lookup reveals which companies are customers.** This is inherent in subdomains; rate limits reduce it.
6. **CSRF is not mentioned** in the architecture, although refresh and portal sessions use cookies.
7. ~~`cf_ai` can read whole customer rows.~~ Settled in Phase 7: it reads listed columns only.

## 5. Stated limitations

- Browser encryption does not protect against a compromised phone or active XSS (§4.1).
- A revoked device that stays offline keeps its data until it reconnects or local retention expires
  (7 days, `OFFLINE_WINDOW_DAYS`). Retention runs on the phone, so it is applied when the app is opened.
- If a worker dies between sending a WhatsApp message and recording it, the message is marked as unknown and is
  not sent again by itself. A person who sends it again may send a duplicate.
- No country-specific privacy, tax or e-invoicing compliance is claimed.

### Field app as built (Phase 4)

| ID | How |
| --- | --- |
| SEC-19 | The access guard checks user and device on every request; revoking also ends the device's sessions |
| SEC-32 | `/field/` has its own policy: no inline code, `img-src 'self' blob:` for the phone's own photos, camera allowed, microphone and location off |
| SEC-37 | The access token is in memory only. Refresh token and device credential are HttpOnly cookies |
| SEC-38 | Assigned jobs only, removed after 7 days offline, on revocation, on reassignment and at sign-out. The service worker caches the app's own files, never API answers |
| SEC-39 | 256-bit random device secret in a SameSite=Strict cookie; the server keeps its SHA-256 |

- Everything stored about jobs, plus photos and signatures, is encrypted with AES-GCM under a key the
  browser will not export. That protects copied storage. **It does not protect a phone somebody else can
  unlock**: the product owner chose no separate app PIN (2026-12-22), so a screen lock is required.
- Photos are drawn again before they are stored, which removes location and camera details.
- A sync first checks that the session belongs to the person whose work it is, so a shared phone never
  sends one person's work as another's.
- The file with unsent work that a blocked phone can save is **not encrypted**.

### Customer portal as built (Phase 5)

| ID | How |
| --- | --- |
| SEC-07 | Each query filters by the session's tenant and customer. Portal transactions also set `app.customer_id`, and a restrictive policy on every table with a `customer_id` or `job_id` limits it to that customer. `db:check` fails if a new such table has none |
| SEC-13 | Portal routes are marked by a decorator that attaches `PortalGuard` with the metadata, so neither can exist alone. The staff guard reads nothing on them. Separate key (start-up refuses equal keys), audience, cookie and session table |
| SEC-14 | Link and session are read on every request with the customer's archived state |
| SEC-15 | Link and session lookups filter by tenant as well as hash |
| SEC-16 | `cf_portal` is HttpOnly, Secure, SameSite=Strict, host-only, sent to `/portal/v1` only. Writes need the CSRF header and a matching Origin |

- A link's token is random, travels in the URL fragment (never sent to the server or in a referrer),
  is removed from the address bar at once, and is stored only as a SHA-256. For email the worker makes it
  when sending, so it is never in the database or queue.
- Unknown, expired and revoked links get the same answer. Exchange is limited to 30 per address in 15
  minutes; requests to 10 per customer in an hour.
- `/portal/` has its own policy: no inline code, camera, microphone and location off, no referrer.
- **Not covered:** a forwarded or stolen link works until it expires or staff revoke it, and there is no
  second factor. Uploaded files shown in a report are not scanned for malware (G-24).

### Commercial records as built (Phase 6)

- Every new table has forced row-level security and keys that include the tenant. Tables that belong to a
  customer or a job also carry the restrictive portal policy.
- Append-only and fixed records are protected by triggers and missing grants, not only by the services.
- An invoice with tax cannot be issued without a recorded approval of the tax settings in use, enforced by the
  database. It proves who recorded the approval, not that an accountant gave it.
- Voiding, crediting, refunding and adjusting stock are separate permissions held by administrators only.
  Nobody approves their own quotation, except an administrator, which is audited.
- Money and stock commands lock what they change and carry an idempotency key. A payment provider's event
  is stored under its own ID and can have only one effect.
- An export needs the permission for its data as well as `report.export`, runs under the requester's
  tenant, is audited when requested and when downloaded, and expires. Text cells that a spreadsheet
  would run as a formula are made harmless.
- The portal shows only issued invoices, sent quotations and the customer's own contracts. It never shows
  drafts, office notes or purchase costs.
- **Not covered:** there is no payment gateway, so no payment webhook exists.

### WhatsApp and AI as built (Phase 7)

| ID | How |
| --- | --- |
| SEC-40 | The HMAC over the raw bytes is compared in constant time before the body is parsed or any table is read. Events are unique per company; everything an event causes happens in the transaction that marks it processed. A replay finds the event, or later the message itself, and does nothing |
| SEC-41 | The model gets no tools. Outsiders' text is sent only as JSON data, apart from the instructions. The bot is a fixed menu and never reaches the model |
| SEC-42 | `cf_ai_login` can read 13 tables, only the listed columns, and insert proposals. It cannot update or delete anything. The worker refuses to start with a stronger login |
| SEC-43 | One transaction locks the proposal and its record, checks the end, the version and the person's right to do the same by hand, and applies the change through the ordinary service. Approval and execution are separate audit entries |

- **The company** is found from the number inside the signed payload, never from an address or header. A number
  counts only after Meta has confirmed that the company's token may use it.
- **Access tokens** are sealed with AES-256-GCM under `CREDENTIALS_KEY`, tied to company and number, and are
  never returned, logged or audited.
- **Nothing is sent twice by the system.** If Meta's answer is lost, the message is marked as unknown and only a
  person can send it again. Meta's later report settles it, because every message carries our own ID.
- **Consent** is checked by the database for every outgoing message, when it is queued and again when it is sent, whichever part
  of the program sends it. Both hold the contact's row, so a STOP at the same moment either comes first or finds the message
  already on its way. The history is append-only, also for the application's login.
- **The portal** reaches the WhatsApp contacts and consents of its own customer and no others. Messages and the company's
  numbers stay closed; `company_uses_whatsapp()` tells it yes or no and nothing else.
- **Erasing** is done by two database functions that run as `cf_eraser`. It has no login and no right to change an amount, a tax,
  a document number or a due date. Only the worker can call them, and the seven days and the order of the steps are kept by a trigger.
  Rows in the audit log about the customer lose their texts, and keep who did what and when.
- **The model's answer** has to match a strict schema, name only sources it was given, and hold no phone number,
  email or link. Otherwise it is discarded.
- **What accepting can do** is a closed list in `kinds.ts`: score a lead, add a note, plan a follow-up, create a
  lead, send a message, or nothing. Approving quotations, changing jobs, invoices, payments and stock are not on
  it, and a test keeps it so.
- **Stated limits.** Redaction finds what is on record and what looks like a number, email or link. A name nobody
  has recorded, or a misspelt one, can reach the model. Whoever holds a customer's phone can see the status and
  time of their open jobs through the bot. Message texts are stored unencrypted in the database, like other notes.

## 6. Still to be decided

PO-14 to PO-17 (sign-in, MFA, signup, permissions), PO-06 and PO-07 (offline retention, GPS), PO-28 and PO-29 (operator access, residency, and how long the law wants
invoices kept whole). Backups have to expire as well, or an erased customer lives on in them.
