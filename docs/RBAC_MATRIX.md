# RBAC Matrix

Status: **draft for product-owner approval (PO-17)**. Nothing is seeded or enforced yet.

- Section 2 is copied from the architecture and is approved content.
- Sections 3 and 4 translate it into permissions. Anything marked **P** is a proposal the architecture does not state.
- Issue IDs are defined in [ARCHITECTURE_DECISIONS.md](ARCHITECTURE_DECISIONS.md).

## 1. Enforcement rules

| Rule | Source |
| --- | --- |
| Code checks role keys and permissions, never labels | Rev 3 |
| Deny by default; every route declares `StaffGuard`, `PortalGuard` or `@Public`, or the route test fails the build | Rev 3 |
| Role permissions are platform-wide, seeded from code and read-only to the API | Rev 3 |
| `customer` can never be granted to a staff user or hold a staff permission | Rev 3 |
| A user may hold several staff roles | Rev 3 |
| View access never allows a state-changing command | §8 |
| `job.edit` does not imply every transition; each transition checks its own permission | §2.5 |
| Nobody approves their own extra-work request or quotation, except a `tenant_admin`, and that override is logged | Rev 3 |
| The last active `tenant_admin` cannot be removed, demoted or deactivated, even concurrently | Rev 3, §8 |
| Reopening a completed or cancelled job needs an explicit permission and an audit event | §2.4 |
| An AI suggestion's reviewer needs the permission for the underlying action | Rev 3 |

**P: several roles.** The architecture does not say how scopes combine. Proposed: a user has the union of permissions and, for the same permission, the widest scope (`all`, then `assigned`, then `own`).

## 2. Approved matrix (Revision 3, retained by Revision 4)

**F** full control · **E** view, create, edit · **V** view · **A** approve or reject · **O** own or assigned records only · **-** no access

TA tenant_admin, SV supervisor, DP dispatcher, SS sales_support, FW field_worker, SR surveyor, AC accounts, SK storekeeper.

| Area | TA | SV | DP | SS | FW | SR | AC | SK |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Settings, templates, role labels | F | - | - | - | - | - | - | - |
| Users and roles | F | V | V | - | - | - | - | - |
| Leads | F | V | V | E | - | - | - | - |
| Customers and assets | F | V | E | E | O view | O edit | V | - |
| Jobs | F | E | E | V, create | O view | O view | V | V |
| Assignment and dispatch | F | E | E | - | - | - | - | - |
| Job execution | F | V | V | - | O edit | O edit | V | - |
| Extra work | F | A | V | V | O request | O request | V | - |
| Exceptions | F | A | E | - | O raise | O raise | - | - |
| Quotations | F | A | V | E | - | O draft | V | - |
| Contracts | F | V | V | E | - | - | V | - |
| Invoices and payments | F | V | - | - | - | - | E | - |
| Inventory and procurement | F | V | V | - | O van kit | - | V | E |
| Messages | F | V | E | E | - | - | E, billing only | - |
| AI suggestions | F | A | A, dispatch | A, leads | - | - | - | - |
| Reports | F | V | V, operations | V, sales | O view | O view | V, finance | V, stock |
| Audit log | V | V | - | - | - | - | - | - |

| Customer portal (own records only) | Allowed |
| --- | --- |
| Job status, report, bill | View |
| Quotes and extra work | Approve or reject |
| Contract | View, request renewal |
| Tickets | Submit (Revision 4, Phase 5) |

## 3. Permission catalogue

Cells: `all`, `asg` (assigned records), `own` (own records), `-`. A **●** marks permission names taken from Revision 4 §8, and `job.assign` from the Rev 3 code sample. Other names are proposed. A **?** needs a decision, listed in section 5.

### Administration

| Permission | TA | SV | DP | SS | FW | SR | AC | SK |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `settings.manage` | all | - | - | - | - | - | - | - |
| `template.manage` | all | - | - | - | - | - | - | - |
| `role_label.manage` | all | - | - | - | - | - | - | - |
| `user.view` | all | all | all | - | - | - | - | - |
| `user.manage` | all | - | - | - | - | - | - | - |
| `device.revoke` ● | all | ? | - | - | - | - | - | - |
| `audit.view` | all | all | - | - | - | - | - | - |

### CRM and jobs

| Permission | TA | SV | DP | SS | FW | SR | AC | SK |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `lead.view` | all | all | all | all | - | - | - | - |
| `lead.edit` | all | - | - | all | - | - | - | - |
| `lead.convert` | all | - | - | all | - | - | - | - |
| `customer.view`, `asset.view` | all | all | all | all | asg | asg | all | - |
| `customer.edit`, `asset.edit` | all | - | all | all | - | asg | - | - |
| `customer.archive`, `asset.archive` | all | - | - | - | - | - | - | - |
| `customer.erase` | all | - | - | - | - | - | - | - |
| `job.view` | all | all | all | all | asg | asg | all | all |
| `job.create` | all | all | all | all | - | - | - | - |
| `job.edit` | all | all | all | - | - | - | - | - |
| `job.assign` ● | all | all | all | - | - | - | - | - |
| `job.transition` ● | all | ? | ? | - | asg | asg | - | - |
| `job.reopen` | all | ? | - | - | - | - | - | - |
| `schedule.manage` ● | all | all | all | - | - | - | - | - |
| `schedule.view` ● | all | all | all | - | own | own | - | - |
| `staff.leave.request` | all | own | own | own | own | own | own | own |
| `staff.leave.approve` ● | all | all | - | - | - | - | - | - |
| `staff.attendance.record` | all | own | own | own | own | own | own | own |
| `staff.attendance.manage` ● | all | all | - | - | - | - | - | - |
| `execution.view` | all | all | all | - | asg | asg | all | - |
| `execution.edit` | all | - | - | - | asg | asg | - | - |
| `extra_work.view` | all | all | all | all | asg | asg | all | - |
| `extra_work.request` | all | - | - | - | asg | asg | - | - |
| `extra_work.approve` | all | all | - | - | - | - | - | - |
| `exception.view` | all | all | all | - | asg | asg | - | - |
| `exception.raise` | all | - | all | - | asg | asg | - | - |
| `exception.approve` | all | all | - | - | - | - | - | - |
| `sync.review` | all | all | - | - | - | - | - | - |
| `portal.manage` | all | all | - | - | - | - | - | - |

### Commercial, messaging and AI

| Permission | TA | SV | DP | SS | FW | SR | AC | SK |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `quotation.view` | all | all | all | all | - | own | all | - |
| `quotation.edit` | all | - | - | all | - | - | - | - |
| `quotation.draft` | all | - | - | all | - | own | - | - |
| `quotation.approve` | all | all | - | - | - | - | - | - |
| `contract.view` | all | all | all | all | - | - | all | - |
| `contract.edit` | all | - | - | all | - | - | - | - |
| `invoice.view` | all | all | - | - | - | - | all | - |
| `invoice.edit` | all | - | - | - | - | - | all | - |
| `invoice.issue` ● | all | - | - | - | - | - | all | - |
| `invoice.void` ● | all | - | - | - | - | - | - | - |
| `payment.record` ● | all | - | - | - | - | - | all | - |
| `payment.refund` ● | all | - | - | - | - | - | - | - |
| `sla.manage` ● | all | - | - | - | - | - | - | - |
| `sla.view` ● | all | all | all | - | - | - | - | - |
| `inventory.view` | all | all | all | - | own | - | all | all |
| `inventory.edit`, `purchase_order.manage` | all | - | - | - | - | - | - | all |
| `inventory.use`, `inventory.return` | all | - | - | - | own | - | - | all |
| `inventory.reserve` ● | all | - | ? | - | - | - | - | all |
| `inventory.adjust` ● | all | - | - | - | - | - | - | ? |
| `message.view` | all | all | all | all | - | - | - | - |
| `message.send` | all | - | all | all | - | - | - | - |
| `message.billing` | all | - | - | - | - | - | all | - |
| `ai.review` | all | all | - | - | - | - | - | - |
| `ai.review.dispatch` | all | all | all | - | - | - | - | - |
| `ai.review.leads` | all | all | - | all | - | - | - | - |
| `report.view.operations` | all | all | all | - | - | - | - | - |
| `report.view.sales` | all | all | - | all | - | - | - | - |
| `report.view.finance` | all | all | - | - | - | - | all | - |
| `report.view.stock` | all | all | - | - | - | - | - | all |
| `report.view.personal` | all | all | - | - | own | own | - | - |
| `report.export` ● | all | ? | ? | ? | - | - | ? | ? |

**AI suggestions as built (Phase 7).** Seeing and rejecting needs the kind's review right. Accepting also needs
the right to do the same by hand, so a supervisor can reject a lead score but not accept it.

| Kind | Review with | Accept also needs |
| --- | --- | --- |
| Lead score, lead summary, follow-up | ai.review.leads | lead.edit |
| Service recommendation | ai.review.leads | lead.edit, customer.view |
| Message draft | any ai.review right | message.send, customer.view |
| Job summary, SLA risk | ai.review.dispatch | job.view |
| Operational insight | ai.review | report.view.operations |

WhatsApp numbers, templates, failed events, the AI agreement and the approval of the tax settings belong to `settings.manage`. Consent to
WhatsApp messages is seen with `message.view` and recorded with `message.send`. The `message.billing` right is not used yet.

### Areas added by Revision 4, all proposed

Revision 4 names these permissions but maps no roles to them. Every cell here needs approval.
The `schedule` and `staff` rows were approved on 2026-12-22 and moved to the catalogue above.

| Permission | TA | SV | DP | SS | FW | SR | AC | SK |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `ticket.view` | all | all | all | all | - | - | - | - |
| `ticket.create` | all | all | all | all | - | - | - | - |
| `ticket.manage` ● | all | all | ? | - | - | - | - | - |
| `ticket.resolve` ● | all | all | ? | - | - | - | - | - |

## 4. Portal actions

`PortalPrincipal` carries no roles. `PortalGuard` allows a fixed list, and each query filters by the session's `customer_id`: `job.view`, `job_report.view`, `invoice.view`, `quotation.view`, `quotation.decide`, `extra_work.view`, `extra_work.decide`, `contract.view`, `contract.request_renewal`, `ticket.create`, `ticket.view`.

Built in Phase 5: `session.view`, `session.end`, `job.view`, `job_report.view`, `extra_work.view`, `extra_work.decide`, `invoice.view`, `asset.view`, `ticket.view`, `ticket.create` (which covers renewals) and `feedback.create`. Built in Phase 6: `quotation.view`, `quotation.decide` and `contract.view`. Built for the WhatsApp opt-in: `whatsapp_consent.view` and `whatsapp_consent.decide`. A renewal is still a kind of request.

`ticket.view` is a proposal; Revision 4 states only submission, although §5.2 mentions customer-visible updates.

## 5. Questions for PO-17

1. **F versus E.** Proposed: F adds archiving, configuration and privileged overrides. It never means hard-deleting financial, stock, audit or job history, which §2.11 protects.
2. **A includes view?** Proposed: yes.
3. **O: own or assigned?** Proposed: job-linked records use *assigned*; van kit, quotation drafts, schedules and personal reports use *own*.
4. **Supervisor and dispatcher transitions.** They have E on Jobs but only V on Job execution. Proposed: they may cancel and move jobs before work starts, not record field progress.
5. **Does a surveyor's or worker's customer access end** when the job is finished or reassigned? Not stated.
6. **Accounts.** *Decided 2026-12-22: they create and issue invoices and record payments. Only administrators void, credit and refund.* May they issue and void invoices, and process refunds? §2.9 requires refunds to be separately authorised, so recording and refunding should perhaps not sit with one role.
7. **Stock adjustments.** *Built as administrators only; to be confirmed (PO-24).* §8 says "post approved stock adjustments". Who approves: the storekeeper, or someone else?
8. **Who else may** export reports, revoke devices (built: administrators only), reopen jobs, reserve stock and manage tickets?
9. **Self-approval** needs a recorded requester. `extra_work` and `quotations` have none (G-05).
10. **`tenant_admin` self-approval.** The override is logged; must it also need a reason?

## 6. Verification

- A generated test calls every staff route as every role, plus an anonymous caller and a portal token, and compares the result with this file's seed data.
- A route-metadata test fails on any endpoint without a declared guard and permission.
- Scope tests use two workers in one tenant, so `asg` and `own` are proven, not just `all`.
- Portal tests use two customers in one tenant against every `/portal/v1/*` route.
- The seed in the database is compared with the code catalogue in CI (gate item 7).
