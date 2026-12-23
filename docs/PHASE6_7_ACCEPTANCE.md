# Phase 6 and Phase 7: Acceptance Report

| | |
| --- | --- |
| Date | 2026-12-23 |
| Branch | `phase-3`, not merged into `master`, no pull request |
| Code tested by CI | `1f26e3d`. The commit after it, `901fe71`, changes only `docs/PROGRESS.md` |
| Phase 6 | **Conditionally accepted** by the product owner on 2026-12-23 |
| Phase 7 | **Not yet accepted** |

The decision and its conditions are in section 8. The work that is left for Phase 7 is planned in
[PHASE7_COMPLETION_PLAN.md](PHASE7_COMPLETION_PLAN.md). Sections 1 to 7 are the report as it was submitted, with corrections
marked "added after the decision".

## 1. Summary

Both phases do what was asked in the automated tests, and CI passes. What is missing cannot be tested from here:
the tax details for your markets, a payment provider, a real WhatsApp number, the real AI model and a native
speaker's review of the Arabic.

| Phase | Recommendation |
| --- | --- |
| 6. Commercial operations | Ready for a decision. Accept it as a tool for commercial documents, **not** as compliant tax invoicing. Real invoices should wait for section 5.1 |
| 7. WhatsApp and AI | Accept it only after the trial in section 5.2 and 5.3. Until then it has never exchanged a message with Meta or an answer with the model |

## 2. Implemented features

### Phase 6: commercial operations

| Area | What it does |
| --- | --- |
| Quotations | Drafts, fixed revisions, approval by staff or by the customer in the portal. Nobody approves their own, except an administrator, which is audited |
| Contracts | A number of visits in a period. Only a completed job uses one. Due visits are listed and created with one click |
| SLA | Response and resolution times per priority, working hours, holidays, pause on hold, one email per rule |
| Stock | Items, places, reservations, an append-only ledger. The database refuses to go below zero |
| Purchasing | Orders and goods receipts, in parts, never more than ordered |
| Invoices | Numbered when issued, then fixed. Tax parts per line. The database refuses totals that do not add up |
| Payments | Part payments, credit notes and refunds, never beyond what is owed, invoiced or paid |
| Reminders, exports, reports | Email reminders, audited CSV files, five reports. Finance and stock reports check themselves |
| Other apps | Parts used offline in the field app; quotations and contracts in the portal |

Not built: assigning customer requests to a person, and comments on them (P6-12).

**Remaining limitations of Phase 6** (added after the decision, as its fourth condition asks):

| Limitation | Effect |
| --- | --- |
| No tax compliance for the UAE, India or anywhere | Core Field supplies no rates, rounding rules or required invoice fields, and checks none |
| The lock on tax invoices relies on the administrator | Since 2026-12-23 no invoice with tax can be issued without a recorded approval by an accountant (see section 8). Core Field cannot check that the approval is genuine |
| No payment gateway or public payment webhook | Staff record payments by hand |
| Duplicate bank references are not compared | Two people entering the same transfer are stopped only by the balance |
| No batch or serial numbers; stock is not valued | Purchase costs are recorded, but no stock value or cost of sales is reported |
| Old invoices are not converted | Migration 012 stops if a database already holds invoices. They are archived by a documented procedure |
| Backdated payments change earlier reports | There is no closing of periods |
| SLA uses the server's time | Work finished offline counts when it arrives. Changed working hours do not move clocks that are running |
| Reminders and SLA warnings by email only; exports with English headings | |
| Customer requests cannot be assigned or commented on | P6-12 |


### Phase 7: WhatsApp and AI

| Area | What it does |
| --- | --- |
| Numbers | Each company connects its own. It is used only after Meta has confirmed it |
| Receiving | Signature first, each event stored once and processed once |
| Sending | A queue with limits, retries and failed messages that a person can send again |
| Templates | Loaded from Meta. Required when the customer has not written for 24 hours |
| Bot | A menu for known customers in English and Arabic: their open jobs, a service request, a person |
| Inbox | Conversations, who waits for an answer, history per customer, STOP and START |
| AI, by the model | Lead scores, lead summaries, message drafts, job summaries, service recommendations, follow-ups, insights |
| AI, by fixed rules | SLA risks and leads nobody has touched. No data leaves the server |

Every AI proposal shows its sources, confidence and end. It changes nothing until a permitted person accepts it.

## 3. Test and CI results

| Check | Result |
| --- | --- |
| Unit and app tests | 148 of 148 |
| Integration, security and sync tests | 412 of 412 |
| Browser journeys | 19 of 19; the staff and portal screens in both languages, on desktop and tablet |
| CI for Phase 6, `95e3f07` | Passed ([run 51141499945](https://github.com/Bineesh627/Field-CRM/actions/runs/51141499945)) |
| CI for Phase 7, `1f26e3d` | Passed ([run 51167478761](https://github.com/Bineesh627/Field-CRM/actions/runs/51167478761)): `verify`, `scan`, `images` |

The totals cover the whole product, not only these two phases. The first CI run for Phase 7
([51165132098](https://github.com/Bineesh627/Field-CRM/actions/runs/51165132098)) failed on one new test that
worked out a date in UTC instead of the company's time zone. The test was corrected; the product was right.

| Acceptance rule | Evidence |
| --- | --- |
| Stock, tax and invoice totals reconcile | No differences in the reports' own checks, also after simultaneous requests. A deliberately damaged invoice is reported |
| Replayed webhooks have no further effect | The same message in turn and at once: one request, one answer, nothing more |
| No AI change without approval | 21 business tables identical before and after proposals were made and rejected |
| AI cannot change protected records | Its database login was tried against every table; it can only insert proposals |
| AI proposals are auditable | Creation, approval, execution, rejection, expiry and out-of-date are recorded |
| Upgrading is safe | Migration 012 stops and changes nothing if a database already holds invoices |

## 4. Decisions still needed from you

| # | Phase | Question | Works today as |
| --- | --- | --- | --- |
| 1 | 6 | Tax rates, rounding and required invoice fields for the UAE and India (PO-01) | Each company enters its own; nothing is checked |
| 2 | 6 | Which payment provider (PO-09) | Staff record payments |
| 3 | 6 | Batch or serial numbers for parts (PO-10) | None |
| 4 | 6 | Who adjusts stock; is stock valued (PO-24) | Administrators only; not valued |
| 5 | 6 | Definitions of the key figures (PO-27) | 30 days for first-time fix, 15 minutes for arriving on time |
| 6 | 6 | Who may export data | Administrators only |
| 7 | 7 | Limits for the bot and AI | 10 messages a minute per sender; 100 AI requests a day per company |
| 8 | 7 | How long proposals stay valid | From one day for messages to fourteen days |
| 9 | 7 | When the rules speak up | SLA at 75% of the time; a lead after three quiet days |
| 10 | 7 | Should reminders, portal links and SLA warnings also go by WhatsApp | Email only |
| 11 | 7 | How customers agree to be written to, and who records it | Not recorded, see section 6 |
| 12 | Both | How long messages and customer data are kept, and how they are deleted on request (PO-29) | Message texts for 12 months unless a company chooses otherwise; customers are erased on request (D4 to D7). **Still open: for how many years the law wants the buyer kept on invoices** |

## 5. Real integration tests to do

### 5.1 Phase 6

| Test | Needs | Passes when |
| --- | --- | --- |
| Sample invoices, credit notes and rounding | An accountant for each country | They approve the layout, fields and amounts |
| Reminder and SLA emails | A real mail server | They arrive and are not marked as spam |
| Quotation approval on a phone | A real iPhone and Android phone | A customer can read and approve it |
| Upgrade of the development database | A backup; migrations 012 to 015 | `npm run db:check` passes. Not done yet |

### 5.2 WhatsApp

Needs a Meta app, a test number, an HTTPS address that Meta can reach, and the settings in `.env.example`.

| Test | Passes when |
| --- | --- |
| Meta confirms the webhook address | Meta's dashboard accepts it |
| A number is connected and confirmed | It shows as "In use" |
| Templates are loaded | Approved ones appear and can be sent |
| Messages in both directions, in both languages | They arrive once and show sent, delivered and read |
| A message after 24 hours | Free text is refused, a template works |
| STOP and START | Sending stops and starts again |
| An expired token | The number shows the problem, and messages go out once it is replaced |

**Watch these first** (corrected after the decision). This report first listed four formats that Meta's documentation had not
confirmed. Three are now confirmed and match what was built: reading a number's details, listing templates, and the answer
to a sent message. Still unconfirmed: subscribing the app to a company's events (`subscribed_apps`).

**A gap was found.** Meta requires a number to be registered with a six-digit PIN before it can send or receive, and to have
the status "connected". Core Field does neither, and would show an unregistered number as "In use".

### 5.3 AI

Needs an Anthropic API key and `AI_DB_PASSWORD`. Each request costs money.

| Test | Passes when |
| --- | --- |
| Each of the seven kinds, on a handful of records in both languages | The request is accepted and the answer passes the checks |
| Quality | Somebody who knows the business finds the proposals useful and correct |
| Privacy | A look at the notes used shows which names or details the removal misses |
| Cost | The token counts stored for each request (`ai_runs`) match what you are willing to spend |

## 6. Security and compliance limitations

**No compliance is claimed** for tax, accounting, e-invoicing or privacy law in the UAE, India or anywhere else.

| Limitation | What it means |
| --- | --- |
| Tax | Core Field supplies no rates and checks none. Invoices are plain commercial documents |
| Agreement to WhatsApp messages | The app records who opts out, **not who agreed to be written to**. Meta expects businesses to have that agreement, and local law may as well |
| Deleting personal data | There is no function to erase or anonymise a customer. Messages cannot be deleted at all |
| Data sent to Anthropic | Off until a company's administrator agrees. Recorded names and contact details are removed first, but a misspelt or unrecorded name can get through. Requests are kept there for 30 days |
| Bot | Whoever holds a customer's phone can see the number, status and time of their open jobs |
| Unknown outcomes | If Meta's answer is lost, the message is not repeated. A person who sends it again may send it twice |
| Duplicate payments | Two people entering the same bank transfer are stopped only by the balance |
| Payment provider | None, so no online payment and no payment webhook |
| Storage | Message texts are stored unencrypted in the database, like other notes. WhatsApp tokens are encrypted |
| Waiting AI requests (added after the decision) | If the queue loses a request, it stays "being prepared" and blocks new requests of that kind for the same record |
| Outside review | No independent security review has been done. The architecture asks for one before production |

Have a lawyer check the privacy points before real customer data is used.

## 7. Arabic translation review

**No Arabic text has been reviewed by a native speaker yet.** The list in [ARABIC_REVIEW.csv](ARABIC_REVIEW.csv) had 1,875
texts and no corrections.

| Added in | Staff app | Field app | Portal | Total |
| --- | --- | --- | --- | --- |
| Phase 6 | 533 | 14 | 46 | 593 |
| Phase 7 | 194 | 0 | 0 | 194 |

**Not in the list:** the bot's replies (`apps/backend/src/modules/whatsapp/bot.ts`) and the email texts
(`apps/backend/src/modules/notifications/messages.ts`). Customers read both, so review them too.

Start with what customers see: the bot, the portal and the emails. Then invoices, tax and refunds, then the text with which
an administrator agrees to AI (`ai.consent…`).

## 8. The product owner's decision (2026-12-23)

| Phase | Decision |
| --- | --- |
| 6 | **Conditionally accepted** |
| 7 | **Not yet accepted** |

### Phase 6: conditions

Accepted: the commercial operations, including inventory, quotations, contracts, SLA, invoicing, payments, credit
notes and refunds, subject to these conditions.

| # | Condition | State on 2026-12-23 |
| --- | --- | --- |
| 1 | Do not claim UAE or Indian tax compliance | Kept. No document or screen claims it, and the tax settings say that rates are not checked |
| 2 | Production tax invoicing remains disabled until the relevant accountant-approved tax configuration is completed | **Enforced by the product** since step 1 of the plan, on `phase-3`; CI passed in run 51190309811. When the decision was made it was not. No approval has been recorded: the accountant's work is still to be done |
| 3 | Preserve all existing financial integrity and reconciliation controls | In place and tested. The plan makes the same checks a condition for every later step |
| 4 | Record the remaining product limitations in this report | Done, in section 2 |

### Phase 7: to be addressed and verified before acceptance

| # | Requirement | State on 2026-12-23 |
| --- | --- | --- |
| 1 | WhatsApp opt-in recording, with source and timestamp | **Built** as step 2 of the plan; CI passed in run 51197337930. Consent to service messages and to marketing is separate, with source, time, number and history, and the database refuses what has none. Not yet tried with real messages; the wording awaits a lawyer and the Arabic review |
| 2 | Deletion of personal data, and message retention | **Built** as step 3 of the plan and tested on this machine; not yet pushed, so not yet through CI. Administrators can erase a customer after seven days; message texts are kept for 12 months unless the company chooses otherwise. Buyers on issued invoices stay until the legal period is known. Backups, offline phones, Meta and Anthropic are out of reach |
| 3 | Arabic review, including bot replies and customer emails | Not started. Those two are not in the review list |
| 4 | Real Meta integration: registration, webhook subscription, templates, delivery | Not tried. Registration is missing |
| 5 | Real Anthropic integration, and consent for customer data | Not tried. A company agrees once; a single customer's objection cannot be recorded |
| 6 | AI usage limits, approval controls and failure handling | Approval is built and tested. Limits and failure handling are partly built |

Phase 7 stays "In progress" in [PROGRESS.md](PROGRESS.md) until the product owner accepts it.
