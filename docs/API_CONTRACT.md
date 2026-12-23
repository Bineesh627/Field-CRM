# API Contract

Status: **planning draft**. The conventions come from Revision 4 §7. Endpoint paths are proposals, apart from `POST /jobs/:id/assign` and `POST /extra-work/:id/approve`, which appear in the architecture. Once code exists, the OpenAPI document generated from DTOs is the authority and CI tests it against the implementation.

Permissions are defined in [RBAC_MATRIX.md](RBAC_MATRIX.md). Issue IDs are defined in [ARCHITECTURE_DECISIONS.md](ARCHITECTURE_DECISIONS.md).

## 1. Surfaces

| Surface | Base path | Principal | Guard |
| --- | --- | --- | --- |
| Staff API | `/api/v1` | Staff user | `StaffGuard` and a declared permission |
| Portal API | `/portal/v1` | Customer | `PortalGuard` and a fixed action |
| Public | Explicit `@Public` routes only | None | Rate limits |
| Provider webhooks | `/api/v1/webhooks/*` (proposed) | Provider signature | Signature check, then `lookup_channel` |

A token for one surface is rejected on the other. The tenant comes from the subdomain and must match the session; it is never read from the body. PO-02 may change how the tenant is found.

## 2. Conventions

### Requests

- DTO validation covers path, query, body and upload metadata. Unknown fields are rejected on security-sensitive commands; proposed for all commands.
- `Idempotency-Key: <uuid>` is sent on every offline-capable write and every create or money/stock command. The architecture requires it for offline writes, lead conversion and refunds; the wider use is proposed.
- Updates to versioned records carry the `version` they were based on.
- Times are ISO 8601 with offset. Money is a decimal string, never a JSON float (proposed, follows the no-floating-point rule).

### Errors

```json
{
  "error": {
    "code": "JOB_VERSION_CONFLICT",
    "message": "The job has changed since it was loaded.",
    "request_id": "request-correlation-id",
    "details": { "current_version": 4 }
  }
}
```

| Condition | HTTP |
| --- | --- |
| Invalid request | 400 |
| Unauthenticated | 401 |
| Authenticated but forbidden | 403 |
| Not found, or not visible to this caller | 404 |
| Version or state conflict | 409 |
| Idempotency key reused with a different body | 422 |
| Rate limited | 429 |
| Unexpected failure | 500 |

Responses never include stack traces, SQL errors, secrets, storage paths or hints that another tenant's record exists. Another tenant's or another customer's record returns 404, not 403.

Rev 3 says a 409 returns the current record; the Revision 4 example returns only `current_version`. Proposed: both, with the record in `details.current`, filtered to what the caller may see.

Proposed error codes beyond the example: `VALIDATION_FAILED`, `UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`, `IDEMPOTENCY_KEY_MISMATCH`, `RATE_LIMITED`, `BUSY` (503: nothing was changed, send the same request again), `ASSIGNMENT_OVERLAP`, `STAFF_UNAVAILABLE`, `TRANSITION_NOT_ALLOWED`, `TRANSITION_REQUIREMENTS_MISSING`, `LEAD_ALREADY_CONVERTED`, `JOB_REASSIGNED`, `JOB_CANCELLED`, `STOCK_INSUFFICIENT`, `PAYMENT_EXCEEDS_BALANCE`, `LAST_ADMIN_PROTECTED`, `SELF_APPROVAL_FORBIDDEN`, `DEVICE_REVOKED`, `SUGGESTION_STALE`.

### Lists

Pagination is bounded with a stable sort; long timelines and message histories use cursors. Tenant and permission scope apply before user filters. Sort keys come from an allowlist. Archived records are hidden by default. The maximum page size is not specified; proposed default 25, maximum 100.

### Idempotency

1. Insert the key, principal and normalised request hash in the same transaction as the change.
2. A completed identical request returns the stored status and body.
3. The same key with a different hash returns 422.
4. A concurrent duplicate waits on the unique key, then gets the stored response.

Rolled-back requests store nothing, so a corrected retry is possible. Stored bodies may contain personal data for 30 days or more, so store the minimum (SEC-26).

## 3. Endpoints by phase

**I** idempotency key · **Ver** version required. Reads are omitted where they are plain list and detail routes under the area's `view` permission.

### Phase 1: foundation

| Method and path | Permission | Flags |
| --- | --- | --- |
| `POST /api/v1/signup` | Public, rate-limited | See PO-16; no tenant exists yet, so the idempotency table cannot be used |
| `POST /api/v1/signup/verify` | Public, rate-limited | G-01 |
| `POST /api/v1/auth/login` | Public, rate-limited | PO-14 |
| `POST /api/v1/auth/refresh` | Refresh cookie | CSRF protection (G-23) |
| `POST /api/v1/auth/logout` | Staff | |
| `POST /api/v1/auth/password/forgot`, `/reset` | Public, rate-limited | Same response whether or not the account exists |
| `POST /api/v1/auth/invitation/accept` | Public, rate-limited | Single-use token |
| `GET /api/v1/me` | Staff | Permissions and labels for the UI |
| `GET, PATCH /api/v1/settings` | `settings.manage` | |
| `GET, POST, PATCH /api/v1/tax-rates` | `settings.manage` | I on create |
| `GET, PUT /api/v1/role-labels` | `role_label.manage` | |
| `GET, POST, PATCH /api/v1/users` | `user.view`, `user.manage` | I on create |
| `PUT /api/v1/users/:id/roles` | `user.manage` | Last-admin rule |
| `POST /api/v1/users/:id/deactivate` | `user.manage` | Last-admin rule; revokes sessions |
| `POST /api/v1/users/:id/activate` | `user.manage` | |
| `GET /api/v1/audit-log` | `audit.view` | Cursor |
| `GET /health/live`, `/health/ready` | Public | No detail in the body |

### Phase 2: CRM and field operations

All paths start with `/api/v1`. Reads use the area's `view` permission; job configuration can
be read with `job.view`.

| Method and path | Permission | Flags |
| --- | --- | --- |
| `POST /customers`, `PATCH /customers/:id`, contacts and locations | `customer.edit` | I on create, Ver on update |
| `POST /customers/:id/archive`, `/restore` | `customer.archive` | Ver |
| `POST /assets`, `PATCH /assets/:id` | `asset.edit` | I on create, Ver on update |
| `POST /assets/:id/archive`, `/restore` | `asset.archive` | Ver |
| `POST /imports/customers`, `GET /imports/customers/:id` | `customer.edit` (not assigned scope to import) | I; `text/csv`; 202, runs in the worker in batches of 50 rows; an interrupted import goes on after the last batch |
| `POST /imports/leads`, `GET /imports/leads/:id` | `lead.edit` | I; `text/csv`; 202 |
| `POST /leads`, `PATCH /leads/:id` | `lead.edit` | I on create, Ver on update |
| `PUT /leads/:id/assignee`, `/follow-up` | `lead.edit` | Ver |
| `POST /leads/:id/activities` | `lead.edit` | I |
| `POST /leads/:id/convert` | `lead.convert`, plus `job.create` when it creates a job | I, Ver; one transaction |
| `POST, PUT /workflows`; `POST /form-templates`, `/form-templates/:id/versions`; `POST, PATCH /job-types` | `template.manage` | I on create, Ver on update |
| `POST /industry-templates/apply` | `template.manage` | 409 if already applied |
| `POST /jobs`, `PATCH /jobs/:id` | `job.create`, `job.edit` | I, Ver |
| `POST /jobs/:id/transitions` | `job.transition` and the transition's permission | I, Ver; audited |
| `POST /jobs/:id/reopen` | `job.reopen` | I, Ver; audited |
| `POST /jobs/:id/assign`, `/unassign` | `job.assign` | I, Ver |
| `POST /jobs/:id/exceptions`, `/exceptions/resolve` | `exception.raise`, `exception.approve` | I, Ver |
| `GET, PUT /jobs/:id/form-response` | `execution.view`, `execution.edit` | I, Ver |
| `GET, POST /jobs/:id/attachments` | `execution.view`, `execution.edit` | I; the device generates the ID |
| `PUT, GET /attachments/:id/content` | `execution.edit`, `execution.view` | Safe to repeat |
| `GET, POST /jobs/:id/extra-work` | `extra_work.view`, `extra_work.request` | I on create |
| `POST /extra-work/:id/approve`, `/reject` | `extra_work.approve` | I, Ver |
| `GET /jobs/:id/events` | `job.view` | Cursor; extra work events need `extra_work.view`, exception events `exception.view` |

A job shows `exception` and `exceptionReason` only to callers with `exception.view`. For others the
fields are left out. Imports refuse any body that is not `text/csv` with 415.

Conflict codes added in Phase 2: `DUPLICATE_CUSTOMER`, `LEAD_ALREADY_CONVERTED`, `LEAD_LOST`,
`VERSION_CONFLICT`, `JOB_VERSION_CONFLICT`, `TRANSITION_NOT_ALLOWED`,
`TRANSITION_REQUIREMENTS_MISSING`, `JOB_FINISHED`, `JOB_CANCELLED`, `JOB_ON_EXCEPTION`,
`ASSIGNMENT_OVERLAP`, `ASSIGNMENT_NEEDS_TIME` (400), `ASSET_CUSTOMER_MISMATCH`,
`STATUS_IN_USE`, `STATUS_CATEGORY_FIXED`, `ATTACHMENT_ID_REUSED`, `SIGNATURE_EXISTS`,
`SIGNATURE_SUPERSEDED`, `UPLOAD_REJECTED` (400), `ALREADY_DECIDED`, `SELF_APPROVAL_FORBIDDEN` (403).

### Phase 3: reads built for the admin app

| Method and path | Permission | Notes |
| --- | --- | --- |
| `GET /dashboard` | Signed in | A section appears only if the caller sees all of that record type |
| `GET /jobs` | `job.view` | `q`, `priority`, `open`, `unassigned`, `sort`, `order`; items carry `assignments`, and `customerName` and `site` with `customer.view` on all |
| `GET /customers`, `/leads`, `/assets` | as before | `sort`, `order` from a fixed list per type |
| `GET /audit-log` | `audit.view` | `entity`, `action` (prefix), `userId` |
| `GET /me` | Signed in | `tenant` adds `timezone`, `locale`, `currency`, `currencyDecimals` |

The dispatch board, calendar and map use `GET /jobs` with a date range; the `/dispatch` routes
below are not built.

### Phase 3: scheduling and workforce

| Method and path | Permission | Flags |
| --- | --- | --- |
| `GET /availability?from&to` | `schedule.view` | Up to 62 days; own only for field roles |
| `POST /shifts`, `PATCH /shifts/:id` (cancel with `cancelled`) | `schedule.manage` | I |
| `GET /leave`, `POST /leave`, `/leave/:id/cancel` | `staff.leave.request` | I; own unless approver |
| `POST /leave/:id/approve`, `/leave/:id/reject` | `staff.leave.approve` | I; 409 `LEAVE_HAS_BOOKINGS` |
| `GET /attendance`, `POST /attendance/check-in`, `/check-out` | `staff.attendance.record` | I |
| `PATCH /attendance/:id` | `staff.attendance.manage` | I; audited |

Assigning and rescheduling answer 409 `ASSIGNEE_ON_LEAVE`, `ASSIGNEE_ON_BREAK` or
`ASSIGNEE_OFF_SHIFT`. The dispatch board, calendar and map read the job list and
`/availability`; no separate `/dispatch/*` routes exist.

### Phase 4: field app and sync (as built)

| Method and path | Permission | Notes |
| --- | --- | --- |
| `POST /devices` | `execution.edit` | Registers the calling phone, or renews it. Sets an HttpOnly cookie; only its hash is stored. Safe to repeat, so no key |
| `GET /devices`, `POST /devices/:id/revoke` | `device.revoke` | Cursor; revoking ends the phone's sessions. I, audited |
| `GET /sync/bootstrap` | `execution.edit` | The caller's assigned jobs with everything needed offline. At most 200, then `truncated` |
| `GET, POST /jobs/:id/readings` | `execution.view`, `execution.edit` | I; the device generates the ID. Readings are never changed |
| `GET, POST /jobs/:id/survey` | `execution.view`, `execution.edit` | I; one answer per job, also after completion. GET returns `{ "survey": null }` without one |
| `POST /sync/reviews` | `execution.edit` | I; work that no longer fits its job. The device generates the ID |
| `PUT /sync/reviews/:id/files/:fileId` | `execution.edit` | The submitter only; safe to repeat |
| `GET /sync/reviews`, `/sync/reviews/:id`, `/sync/reviews/:id/files/:fileId` | `sync.review` | Cursor, `status`, `jobId` |
| `POST /sync/reviews/:id/resolve` | `sync.review` | I, Ver; `decision` `accept` or `reject`; rejecting needs a `note`. Audited |

**Offline writes use the ordinary job routes**, one at a time, each with its own key. There is no
batch endpoint. There is also no `/sync/changes` feed: the full snapshot is small, always
complete, and a job missing from it is no longer the caller's.

The `/sync` routes the phone uses need a registered device, otherwise 409 `DEVICE_NOT_REGISTERED`.
A revoked phone gets 401 `DEVICE_REVOKED` on every route, including sign-in and refresh; a closed
account gets 401 `ACCOUNT_DISABLED`.

Changes to existing routes: a signature may carry `signedScope` and `signerName`. With a scope it is
refused (409 `SIGNATURE_OUTDATED`) only if the description, equipment, job type or approved extra
work changed; without one the older, stricter job version rule applies. A time from a phone whose
clock is ahead is kept and flagged `clockAhead` on the history event.

Accepting a review adds what the job still lacks, item by item. It never replaces an answer and never
changes the status. Conflict codes added: `DEVICE_NOT_REGISTERED`, `READING_ID_REUSED`,
`SURVEY_EXISTS`, `SIGNATURE_OUTDATED`, `REVIEW_ID_REUSED`, `REVIEW_INCOMPLETE`. Inside a review's
`outcome` also `STATUS_NOT_CHANGED`, `ALREADY_ANSWERED` and `ALREADY_RECORDED`.

### Phase 5: customer portal (`/portal/v1`, as built)

Cookie `cf_portal`. Every write needs the CSRF header; flag I needs an `Idempotency-Key`. No request
takes a customer or company ID. A record of another customer answers 404.

| Method and path | Action | Flags |
| --- | --- | --- |
| `POST /session` | Exchange a magic link | Public, rate-limited; token in the body |
| `GET /session`, `DELETE /session` | Who am I, sign out | |
| `GET /jobs?state=active\|past`, `/jobs/:id` | Own jobs, status and timeline | |
| `GET /jobs/:id/report`, `/jobs/:id/files/:fileId` | Work report of a finished job | |
| `POST /jobs/:id/feedback` | Rate a finished job, once | I |
| `GET /extra-work`, `POST /extra-work/:id/approve`, `/reject` | Decide own | I, Ver |
| `GET /invoices`, `/invoices/:id` | Issued invoices | |
| `GET /quotations`, `/quotations/:id` | Sent quotations, the current revision only | |
| `POST /quotations/:id/approve`, `/reject` | Decide own | I, Ver |
| `GET /contracts` | Own contracts and visits used | |
| `GET /assets` | Own equipment | |
| `GET /requests`, `POST /requests` | Service and renewal requests | I |

Staff routes (`/api/v1`, staff guard):

| Method and path | Permission |
| --- | --- |
| `GET`, `POST /customers/:id/portal-links`; `POST /portal-links/:id/revoke` | `portal.manage` |
| `GET /service-requests`, `PATCH /service-requests/:id` | `job.create` |
| `GET /jobs/:id/feedback` | `execution.view` |

Issuing a link takes no idempotency key: replaying would mean storing the link's token.

### Phase 6: commercial (as built)

Amounts and quantities are strings with up to three decimals, never floating-point numbers. All writes
need an `Idempotency-Key`, except the two `PUT`s. Flag Ver needs the version that was read.

| Method and path (`/api/v1`) | Permission | Flags |
| --- | --- | --- |
| `GET /quotations`, `/:id`; `POST /quotations`; `PATCH /:id`; `POST /:id/send`, `/revise` | `quotation.view`; writing drafts `quotation.draft`; sending and revising `quotation.edit` | Ver |
| `POST /quotations/:id/approve`, `/reject` | `quotation.approve`; never one's own, except an administrator | Ver |
| `GET /invoices`, `/:id`; `POST /invoices`; `PATCH /:id`; `POST /:id/discard` | `invoice.view`, `invoice.edit` | Ver; drafts only |
| `POST /invoices/:id/issue`, `/void` | `invoice.issue`, `invoice.void` | Ver; the number is given at issue |
| `POST /invoices/:id/payments`, `/reminders` | `payment.record` | The invoice is locked |
| `POST /invoices/:id/credit-notes`, `/refunds` | `payment.refund` | The invoice is locked |
| `GET`, `PUT /payment-reminder-rules` | `settings.manage` | |
| `GET /tax-approval`; `POST`; `POST /withdraw` | `invoice.view`; `settings.manage` | `configurationId` names the settings that were read |
| `GET /contracts`, `/:id`; `POST`, `PATCH`, `POST /:id/cancel` | `contract.view`, `contract.edit` | Ver. `?dueBy=` lists visits to plan; `?usable=true` those a job can use |
| `GET /items`, `/:id`; `POST`, `PATCH`, `/archive`, `/restore` | `inventory.view`, `inventory.edit` | Ver |
| `GET`, `POST`, `PATCH /stock-locations` | `inventory.view`, `inventory.edit` | Ver |
| `GET /stock/levels`, `/stock/movements` | `inventory.view` | |
| `POST /stock/issue`, `/use`, `/return`, `/adjust` | `inventory.edit`, `.use`, `.return`, `.adjust` | The balance is locked |
| `GET`, `POST /stock/reservations`; `POST /:id/release` | `inventory.reserve` | The balance is locked |
| `GET /stock/holds`; `POST /:id/resolve` | `inventory.edit` | Offline use the books could not cover |
| `GET /purchase-orders`, `/:id`; `POST`; `/cancel`, `/receipts` | `purchase_order.manage` | |
| `GET /sla/jobs`, `/sla/jobs/:id`, `/sla/policies`, `/sla/calendar` | `sla.view` | |
| `POST`, `PATCH /sla/policies`; `PUT /sla/calendar` | `sla.manage` | |
| `GET /reports/operations`, `/personal`, `/sales`, `/finance`, `/stock` | `report.view.*` | `?from=&to=` in the company's days |
| `GET`, `POST /exports`; `GET /exports/:id/file` | `report.export`, and the permission for the data itself | Written by the worker; audited |

- `POST /stock/use` from a phone carries `offlineId`. That ID becomes the movement's, so a repeat has no
  second effect. If the stock is missing or the job was cancelled, the answer is `{ "held": true }`.
- Every metric in a report has a `key`. What each key means is on the report screens (`metricHelp.*` in
  the admin app's messages). Finance and stock reports carry `reconciliation`: each check, how many
  records it compared and how many differ.
- Error codes (409 unless said): `INSUFFICIENT_STOCK`, `STOCK_REMAINS`, `MORE_THAN_ORDERED`,
  `PURCHASE_ORDER_CLOSED`, `RESERVATION_ENDED`, `ITEM_ARCHIVED`, `LOCATION_ARCHIVED`,
  `CONTRACT_NOT_USABLE`, `VISITS_ALREADY_USED`, `QUOTATION_NOT_DRAFT`, `QUOTATION_NOT_SENT`,
  `QUOTATION_NOT_REVISABLE`, `QUOTATION_NOT_APPROVED`, `QUOTATION_EXPIRED`, `QUOTATION_INVOICED`,
  `INVOICE_NOT_DRAFT`, `INVOICE_NOT_ISSUED`, `INVOICE_SETTLED`, `DOCUMENT_FIXED`, `TOTALS_DO_NOT_ADD_UP`,
  `PAYMENT_EXCEEDS_BALANCE`, `CREDIT_EXCEEDS_INVOICE`, `REFUND_EXCEEDS_PAYMENT`, `NOTHING_OWED`,
  `TAX_RATE_NOT_ACTIVE`, `TAX_RATE_HAS_PARTS`, `TAX_INVOICING_LOCKED`, `TAX_LINES_OUTDATED`,
  `TAX_CONFIGURATION_CHANGED`, `NO_TAX_RATES`, `NOT_APPROVED`, `POLICY_EXISTS`, `WORKING_HOURS_NEEDED`,
  `EXPORT_NOT_READY`, `EXPORT_EXPIRED` (410).
- Not built: a payment gateway and its webhook, and ticket assignment and comments (P6-12).

### Phase 7: WhatsApp and AI (as built)

| Method and path | Permission | Flags |
| --- | --- | --- |
| `GET /webhooks/whatsapp` | Verify token | Public; answers Meta's challenge |
| `POST /webhooks/whatsapp` | `X-Hub-Signature-256` over the exact bytes | Public; stored once per event, then 200. Processing happens in the worker |
| `GET`, `POST /api/v1/whatsapp/channels`; `PATCH /:id`; `POST /:id/verify`, `/disable`, `/templates/sync` | `settings.manage` | Ver. The access token is write-only |
| `GET /api/v1/whatsapp/templates` | `message.view` | |
| `GET /api/v1/whatsapp/consents?contactId=` or `?customerId=` | `message.view` | What they agree to now, and the history, newest first |
| `POST /api/v1/whatsapp/consents` | `message.send` | I. `purpose`, `status`, `source`, `obtainedAt`, and `wording` when granted. The number is never taken from the request |
| `GET /portal/v1/whatsapp-consent`; `POST` | Portal session | I. The customer's own choice: `purpose`, `agreed`, `language` |
| `GET /api/v1/whatsapp/events`; `POST /:id/retry` | `settings.manage` | I. Events put aside after three rounds of five attempts |
| `GET /api/v1/conversations`, `/:id` | `message.view` | `?waiting=true` for those who wait for a person |
| `PUT /api/v1/conversations/:id/customer`; `POST /:id/done` | `message.send` | |
| `GET /api/v1/messages?contactId=` or `?customerId=` | `message.view` | A customer's history over all their numbers |
| `POST /api/v1/messages`; `POST /:id/retry` | `message.send` | I. Puts it in the queue; the worker sends |
| `GET /api/v1/customers/:id/erasure` | `customer.erase` | What goes, what stays, what is still open, the newest request and the hold |
| `POST /api/v1/customers/:id/erasure`; `POST …/erasure/cancel` | `customer.erase` | I. The worker carries it out seven days later |
| `POST /api/v1/customers/:id/hold` with `reason`; `POST …/hold/lift` | `customer.erase` | I. Placing a hold cancels a waiting request |
| `GET /api/v1/erasures` | `customer.erase` | Every request of the company, newest first |
| `GET /api/v1/ai/settings`; `PUT` | Signed in; `settings.manage` | |
| `POST /api/v1/ai/requests`; `GET` | Depends on the kind, see RBAC_MATRIX.md | I. Answers 202; the worker asks the model |
| `GET /api/v1/ai/suggestions` | Depends on the kind | `?status=&kind=&targetId=` |
| `POST /api/v1/ai/suggestions/:id/accept`, `/reject` | The kind's review right, and for accepting the right to do the same by hand | I. Checks end and version of the record |

- Error codes (409 unless said): `NOT_CONFIGURED` (503), `CHANNEL_TAKEN`, `WHATSAPP_REFUSED` (502), `NO_CHANNEL`,
  `TEMPLATE_NEEDED`, `TEMPLATE_NOT_USABLE`, `CONTACT_OPTED_OUT`, `PHONE_NOT_INTERNATIONAL`,
  `NUMBER_OF_ANOTHER_CUSTOMER`, `NOT_FAILED`, `ALREADY_RETRIED`, `AI_DISABLED`, `AI_LIMIT_REACHED` (429),
  `CONSENT_MISSING`, `CONSENT_WITHDRAWN`, `CONSENT_INVALID`, `CONSENT_OUTDATED`, `NUMBER_NOT_YOURS`,
  `CUSTOMER_ERASED`, `CUSTOMER_HAS_OPEN_WORK`, `CUSTOMER_ON_HOLD`, `ERASURE_REQUESTED`, `NO_ERASURE_WAITING`,
  `ALREADY_ON_HOLD`, `NOT_ON_HOLD`, `ALREADY_ASKED`, `LEAD_CLOSED`, `SUGGESTION_STALE`, `SUGGESTION_EXPIRED`, `ALREADY_DECIDED`.
- A failed message has an `errorCode`: Meta's own as `META_<code>`, or `OUTCOME_UNKNOWN`, `CONTACT_OPTED_OUT`,
  `CHANNEL_DISABLED`, `NOT_REACHED`, or the reason why it was no longer allowed when its turn came: `TEMPLATE_NEEDED`,
  `TEMPLATE_NOT_USABLE`, `CONSENT_MISSING`, `CONSENT_WITHDRAWN`, `CONSENT_INVALID`, `CUSTOMER_ERASED`.
- `PATCH /api/v1/settings` takes `messageRetentionMonths` (1 to 60). `invoiceBuyerYears` is shown and cannot be set.

## 4. Uploads

1. `POST /jobs/:id/attachments` declares the ID, kind, MIME type, size and SHA-256. A
   signature also names the job version the customer saw.
2. `PUT /attachments/:id/content` sends the bytes. The server checks job access, size, the
   type read from the bytes and the checksum before writing to storage, then marks the
   attachment `stored`.

Approving extra work, or changing the job's description, asset or job type, ends the current
signature and raises the job version, so the customer has to sign again. A signature announced
before such a change is refused on upload with 409 `SIGNATURE_SUPERSEDED`.

JPEG, PNG, WebP and PDF, at most 10 MB (§4.3 leaves limits open; G-24). Storage keys are built
by the server and never returned. Files are not scanned for malware.

## 5. Contract tests

- Generated OpenAPI must match the committed snapshot; changes need review.
- Every operation declares its guard, permission, idempotency need, conflict responses and rate limit.
- Every documented error response is produced by at least one test.
