# Phase 7 Completion Plan

| | |
| --- | --- |
| Date | 2026-12-23 |
| Status | **Approved** by the product owner on 2026-12-23, with the recommendations for D1 and D2. **D3 was approved on 2026-12-23**, with the rules under step 2. **D4 to D7 were approved on 2026-12-23** as recommended. D8 and D9 are still open. **Step 1 is built**, pushed and passed CI. **Step 2 is built**, pushed and passed CI. **Step 3 is built** and tested on this machine, not yet pushed. Steps 4 to 7 have not started |
| Purpose | Meet the six requirements for accepting Phase 7, and enforce the tax condition of Phase 6 |
| Basis | The decision in [PHASE6_7_ACCEPTANCE.md](PHASE6_7_ACCEPTANCE.md), section 8 |

## 1. Scope

**In:** the lock on tax invoicing, WhatsApp opt-in, deletion and retention, the Arabic review, real trials with Meta and
Anthropic, and AI limits and failure handling.

**Out:** new features, reminders by WhatsApp, a payment gateway, tax rules for any country, production hosting, merging into
`master`, and any further phase.

**Rules for every step**

- Applied migrations are not changed. New ones start at `016`.
- The finance and stock reports must reconcile before and after, and every existing test must pass.
- Each step ends with tests, updated documents and a passing CI run on `phase-3`.
- Secrets are entered by you, in `.env` or on the settings screen. They are never put in chat, code or documents.

## 2. Decisions needed first

| # | Question | Recommendation | Needed for |
| --- | --- | --- | --- |
| D1 | What does "tax invoicing disabled" stop | Issuing any invoice whose lines carry a tax rate. Drafts and invoices without tax stay possible | Step 1 |
| D2 | Who unlocks it | An administrator of the company, who records the accountant's name, the date and the country. Changing a rate, its parts or the rounding locks it again | Step 1 |
| D3 | Which messages need an opt-in. **Approved 2026-12-23** | Every message the company starts. Answers within 24 hours of the customer's own message do not | Step 2 |
| D4 | Erase customers or anonymise them. **Approved 2026-12-23** | Anonymise: names, contact details, texts, photos and signatures go; amounts, dates and numbers stay, so the books still add up | Step 3 |
| D5 | What about the buyer's name on issued invoices. **Approved 2026-12-23** | Keep it for as long as the law requires invoices to be kept. The period is not known yet: **ask a lawyer** for each country. Until the owner gives it, the names are never removed | Step 3 |
| D6 | How long message texts are kept. **Approved 2026-12-23** | 12 months by default, set by each company between 1 and 60 | Step 3 |
| D7 | May a customer with open jobs or unpaid invoices be erased. **Approved 2026-12-23** | No. Finish or cancel them first | Step 3 |
| D8 | Which Claude model | See below | Step 6 |
| D9 | Monthly spending cap for AI | You choose the amount; it is set at Anthropic, outside Core Field | Step 6 |

**On D8.** The model chosen so far, Claude Opus 5.6, is one of those for which Anthropic requires requests to be kept for 30
days. Its documentation says that for other models, such as Claude Opus 5.5, prompts and answers are not retained by default.
Switching is one setting (`AI_MODEL`). Recommended: compare both in the trial, and use the one without retention if the
quality is good enough. Confirm the retention terms with Anthropic in writing either way.

## 3. Steps

Size: S small, M medium, L large.

### Step 1. Lock tax invoicing (Phase 6, condition 2) — S

| | |
| --- | --- |
| Today | Accounts and administrators of any company can issue an invoice with tax |
| Build | A record of the approval per company: accountant, country, date, who entered it. Issuing an invoice with tax is refused without a valid one, in the service **and** in a database trigger. A change of tax rates or rounding ends the approval. A notice in the tax settings and on drafts |
| Also | A quotation may still show tax, marked as not being a tax invoice |
| Done when | Issuing with tax is refused without approval, also by direct SQL; works with it; is refused again after a rate is changed. Invoices already issued, credit notes and refunds are unaffected |

**Result (2026-12-23).** Built as described, in migration `016_tax_approval.sql`, and tested. Good to know:

- Every company starts locked, also those that exist when 016 is applied, and in every environment, not only production.
- The approval holds a copy of what it was given for: currency, decimals, rounding, smallest coin, prices with or without tax,
  and every active rate with its parts. The database makes that copy itself and compares it whenever an invoice is issued.
- Setting everything back to exactly what was approved opens the lock again. An approval does not run out with time.
- A draft written with other rates or rounding is refused even under a new approval, until it is saved again. This includes a
  draft from an agreed quotation: it is never issued at other amounts than agreed without somebody changing it.
- **It relies on the administrator's word.** Core Field cannot check that the named accountant exists or agreed.
- The free text for registration numbers and address is **not** part of the approval, because D2 did not name it.

### Step 2. WhatsApp opt-in (requirement 1) — M

Meta asks a business to obtain permission before messaging people. The person has to be told clearly that they agree to be
contacted, and by which company.

| | |
| --- | --- |
| Today | Only STOP and START are recorded |
| Build | An append-only consent record for each contact: given or withdrawn, **source** (portal, form, paper, phone, WhatsApp, import), **when it was obtained**, when and by whom it was entered, the wording shown and a note |
| Rules | Messages the company starts need a valid opt-in. STOP writes a withdrawal and wins over anything older; START writes an opt-in with source WhatsApp. AI drafts follow the same rule |
| Screens | Record and see consent on the conversation and the customer; a clear refusal with the reason when it is missing; an opt-in choice in the portal |
| Existing contacts | None is assumed to have agreed. Those who sent STOP are recorded as withdrawn |
| Done when | A template without an opt-in is refused everywhere: sending, sending again and accepting an AI draft, also at the same moment as a STOP. History cannot be edited or removed, not even by the application's login |

#### Decision D3 (product owner, 2026-12-23)

Every conversation that the company starts needs an explicit WhatsApp opt-in. The exception: a contextual reply to a
customer's incoming message, within WhatsApp's 24-hour customer service window, needs no separate opt-in. The owner's rules:

1. Consent to marketing is separate from consent to service messages.
2. Consent records its timestamp, source, phone number, purpose and status.
3. The history of consent can be audited.
4. An opt-out is recorded at once and enforced across campaigns, automations and messages written by hand.
5. A customer's incoming message never grants marketing consent by itself.
6. Outside the 24-hour window, only approved WhatsApp templates are used, and the consent they need is verified.
7. Nothing is sent when consent is missing, withdrawn or invalid.

How the rules are read, where they leave room. In doubt the stricter reading was taken:

| Question | Reading |
| --- | --- |
| Which consent does a message need? | The template's category at Meta decides. `UTILITY` and `AUTHENTICATION` need service consent. `MARKETING`, and any category this app does not know, needs marketing consent |
| Marketing within the 24 hours? | A marketing template is not a contextual reply. It needs marketing consent at any time |
| What does STOP do? | It withdraws both consents and stops everything, replies included, as before. Only the one confirmation still goes out |
| What does START do? | Only after a STOP, and it gives back the consent to service messages, never to marketing. The confirmation of STOP says what START means |
| Withdrawing one purpose? | Marketing alone can be withdrawn. Withdrawing service messages is an opt-out from everything |
| When is consent invalid? | When the number is linked to another customer, or its phone number changes. The person who agreed may not be the one who reads. A withdrawal never becomes invalid |
| Older paper after a STOP? | Refused. Consent has to be newer than the last withdrawal |
| When is it checked? | When a message is queued, sent again, or an AI draft is accepted, and again immediately before it leaves. The database refuses it as well, whichever part of the program asks |
| Existing contacts? | None is assumed to have agreed. Those who sent STOP are recorded as withdrawn |

Core Field has no campaigns and no automatic WhatsApp messages today. Because the database enforces the rules for every outgoing
message, they will hold for those too if they are ever built.

**Result (2026-12-23).** Built as described, in migration `017_whatsapp_consent.sql`, and tested. Good to know:

- **After 017 no template can be sent to anybody** until their consent is recorded. Templates that wait in the queue at
  that moment fail with the reason, and can be sent again once there is consent.
- Consent belongs to one number of one person. The record keeps the number, the customer, the words agreed to, when it was
  given, when and by whom it was entered, and for STOP and START the message itself.
- In the portal customers see and change their own choice. For that the portal now reaches the WhatsApp contacts of its own
  customer in the database, which were closed to it before. Messages and the company's numbers stay closed.
- A STOP now also counts when somebody sends more than ten messages a minute. Before, it was ignored.
- A reply that waits in the queue for more than 24 hours is no longer sent. Before, it was.

What it does not do:

- **It relies on what staff enter.** Core Field cannot check that somebody really agreed on paper or by phone.
- **Free text within the 24 hours is not checked for advertising.** Only templates have a category. Staff have to know that
  offers need marketing consent there too.
- WhatsApp's own setting to stop marketing from a business is not read. Meta refuses such messages itself, and they show as
  failed. To be looked at in step 5.
- Whether the wording is enough under the law of the UAE or India was not checked. It needs your lawyer, and a native
  speaker for the Arabic.

### Step 3. Deletion and retention (requirement 2) — L

The largest and riskiest step, because the same tables hold the books. Rows are kept and only personal text is blanked.

| Kept, unchanged | Blanked or removed |
| --- | --- |
| Amounts, tax, numbers, dates and states of invoices, payments, credit notes, refunds, quotations | Name, phone, email, address and notes of the customer, their contacts and locations |
| Stock movements, contracts, SLA results | WhatsApp number, profile name and message texts; portal links and sessions |
| The audit log, which holds IDs and field names of customers rather than their details; checked entry by entry in this step | Free text on jobs, requests, leads, extra work and feedback; photos and signatures in storage |
| Buyer details on issued invoices, for the period of D5 | AI proposals, reminder addresses, waiting events and stored answers of requests |

| | |
| --- | --- |
| Build | A preview of what goes and what stays; a request by one administrator with a waiting time of seven days in which it can be cancelled; then the worker carries it out. A narrow database function may blank **only** listed columns, since several of these tables refuse any change |
| Retention | The worker blanks message texts after the company's period and removes old AI requests. A hold stops both for a customer in a dispute |
| Told to the administrator | What cannot be reached: backups until they expire, up to 7 days on a phone that is offline, messages on Meta's side and in the customer's own phone, and requests kept by Anthropic |
| Done when | After erasing a customer with a full history, a search of **every** text column and the file storage finds none of their details; the finance and stock reports are identical before and after; a second run changes nothing; another company's data is untouched; a customer with open work is refused |

A test will list every text column in the database, so that a new one cannot be forgotten later.

**Result (2026-12-23).** Built as described, in migration `018_erasure_retention.sql`, and tested. Good to know:

- Only administrators can do this (`customer.erase`). The card is on the customer's page. The period for texts and the list of
  all requests are under Settings, Privacy.
- The list of every text column and what happens to it is `tests/support/erasure.ts`. A new text column fails the test until
  somebody decides about it.
- The database role that blanks texts, `cf_eraser`, can change no amount, tax, document number or due date. Nobody can sign in as it.
  States change only where something was still waiting: a queued message fails, an open lead, request or proposal is closed.
- Afterwards the customer is closed for good. The database refuses new work, messages and changes about them, also from a phone
  that comes back later. Correcting an invoice they already have stays possible.
- **Within an hour of the worker starting after 018, message texts and AI requests older than 12 months are removed** in every company that
  has not chosen another period. There is no waiting time for this.

How the decisions are read, where they leave room:

| Question | Reading |
| --- | --- |
| What counts as open work? | Any job not done or cancelled, any draft invoice, and any issued invoice whose balance is not zero, in either direction |
| What if new work arrives during the seven days? | The request is refused and has to be made again. It does not wait and then go ahead by surprise |
| What does a hold do to a waiting request? | It cancels it. After the hold is lifted, erasing has to be requested again |
| What stays on an issued invoice? | All of it: buyer, line texts, notes, and the reasons of its credit notes. It goes only once the years of D5 are set. **The product offers no way to set them**; that is done in the database after your decision |
| What else about payments? | Amounts and dates stay. Payment references, refund texts and the reason for voiding go |
| An enquiry that never became a customer? | It goes too if it has the same phone or email |
| Exports? | All finished exports of the company expire, since any may contain the customer. They can be made again |

What it does not do:

- **Out of reach**, and shown to the administrator before asking: backups until they expire; a phone that is offline, for up to
  7 days; messages at Meta and on the customer's own phone, and emails already sent; requests kept by Anthropic; files that
  somebody has downloaded.
- **Their name in somebody else's records is not found**, for example in a note about a neighbour. Other customers with the same
  phone or email are counted and shown, not erased.
- If the file storage keeps old versions of files, those have to be set to expire there. The development storage does not
  show whether your production storage will.
- A late delivery report from Meta can arrive after the erasure. It changes nothing and is deleted after 30 days.
- Whether this is enough under the law of the UAE or India was not checked. It needs your lawyer.

### Step 4. Arabic review (requirement 3) — S to build, the review is yours

| | |
| --- | --- |
| Today | 2,040 texts listed, none reviewed. The bot's replies, all emails and the words of the WhatsApp consent (`consentWording` in `packages/validation`) are missing from the list. Four of the six emails exist in English only: sign-up, invitation, password reset and SLA warning. Those go to staff, not to customers |
| Build | Add bot replies and emails to [ARABIC_REVIEW.csv](ARABIC_REVIEW.csv), sorted by who reads them, with a short list of fixed terms. A script that applies the corrections. A test that fails if a text is missing from the list |
| You | Name a native speaker who knows field service work |
| Order | 1. Bot, customer emails, portal. 2. Invoices, tax and refunds. 3. The AI agreement and the opt-in wording. 4. The rest |
| Done when | Groups 1 to 3 are signed off by name and date, corrections are applied, and the screens are checked again in Arabic |

Steps 2 and 3 add new texts, so the final sign-off comes after them.

### Step 5. Real Meta integration (requirement 4) — M

**Built first, without an account:** registering a number with its six-digit PIN, and treating a number as "In use" only when
Meta reports it as connected. Today neither happens. The PIN is sent to Meta and not stored.

**You provide**

| Needed | Note |
| --- | --- |
| A Meta developer app with WhatsApp | It comes with a test number and a test account |
| A permanent token | With the rights `whatsapp_business_messaging` and `whatsapp_business_management` |
| A public HTTPS address for a test server | Not your production server |
| Two or three phones | iPhone and Android, one set to Arabic |

**Trial**

| # | Check | Passes when |
| --- | --- | --- |
| 1 | Webhook address | Meta accepts it; a wrong token and a wrong signature are refused |
| 2 | Subscription | A real message arrives without anything being set by hand. `subscribed_apps` is the one call whose format Meta's pages did not confirm |
| 3 | Registration | The number is registered from Core Field, and a wrong PIN gives a clear message |
| 4 | Templates | English and Arabic ones are loaded, sent and shown correctly |
| 5 | Delivery | Sent, delivered and read appear in this order; a number without WhatsApp shows as failed |
| 6 | Repeats | Meta's own repeats, after the server was stopped for a while, change nothing |
| 7 | 24 hours, STOP and START | The rules hold with real messages |
| 8 | Expired token | The number shows the problem; messages go out after it is replaced |
| 9 | A person without a visible number | They can be answered |

Every answer that differs from the stand-in is copied into the tests, without personal data.

### Step 6. Real Anthropic integration and consent (requirement 5) — M

| | |
| --- | --- |
| Today | A company's administrator agrees once. What they agreed to is not stored, and a single customer cannot be left out |
| Build | Store the version of the agreement text, and ask again when it changes. A mark on each customer and lead, "do not use with AI", which is checked when asking and again before sending |
| You provide | An Anthropic account with a workspace of its own for this product, a monthly spending cap on it, and its key in `.env` |
| Also yours | Accept Anthropic's commercial terms, and have a lawyer check that your customers' agreement covers this |

**Trial, in two stages**

1. **Invented records only.** All seven kinds, in English and Arabic, with some texts that try to give the model orders. Passes
   when every request is accepted, every answer passes the checks or is discarded with a reason, and no order is followed.
2. **Real records, only after the consent questions are settled.** A set of about 30, chosen by you. Somebody who knows the
   business marks each proposal as useful, useless or wrong. What was sent is read for names that slipped through.

| Done when | |
| --- | --- |
| Quality | You set the bar before stage 2. Suggested: no wrong statement of fact in summaries, and at least 8 in 10 proposals useful |
| Privacy | Every detail that slipped through is either caught by an improved filter or accepted by you in writing |
| Cost | The measured cost per kind is written down, and fits the cap |

### Step 7. AI limits, approval and failure handling (requirement 6) — S

| Control | Today | To do |
| --- | --- | --- |
| Approval by a permitted person, once, on the current record | Built and tested | Repeat the tests against the real model |
| AI login that can only propose | Built and tested | None |
| Requests per company and day | Built, 100 by default | Add a limit per person |
| Cost | Counted for each request, **shown nowhere** | Show requests, tokens and an estimate per month to administrators |
| Switching off | By company | A switch for the whole installation |
| Answers that fail the checks | Asked for once more, then discarded | None |
| Service not reachable | Tried again, then marked as failed | After repeated failures, pause for a while instead of trying each request |
| Bad key or no credit | The request fails with a reason | Tell the operator, who is not told today |
| **A request lost by the queue** | **Stays "being prepared" and blocks new ones for the same record** | End it after 15 minutes |

Done when each row is covered by a test, including the model being slow, unreachable, out of credit and answering nonsense.

## 4. Order

```mermaid
flowchart LR
  D[Decisions D1 to D9] --> S1[1. Tax lock]
  S1 --> S2[2. Opt-in]
  S2 --> S3[3. Deletion and retention]
  S1 --> S7[7. AI limits]
  S2 --> S5[5. Meta trial]
  S7 --> S6[6. Anthropic trial]
  S3 --> S4[4. Arabic sign-off]
  S5 --> G[Final check and your decision]
  S6 --> G
  S4 --> G
```

- Step 1 comes first, because it closes a condition you have already set.
- Opt-in comes before the Meta trial, so that the trial tests the real rules.
- The first Arabic group can be reviewed at once, beside the other steps.
- The Meta and Anthropic trials do not depend on each other. Real customer data waits for steps 2, 3 and 6.

## 5. What each side does

| Core Field side, once approved | You |
| --- | --- |
| Steps 1, 2, 3 and 7 | Decisions D1 to D9 |
| The missing parts of steps 4, 5 and 6 | Meta app, number, token and test server |
| Running the trials with you, and correcting what differs | Anthropic account, cap and key |
| Test results, CI and documents | Native speaker, accountant and lawyer |

## 6. Risks

| Risk | Answer |
| --- | --- |
| Blanking damages the books | Only listed columns can be blanked; reports are compared before and after; tried on a copy first |
| Erasing the wrong customer | Preview, seven days to cancel, and a recorded name of who asked |
| Meta takes long to approve a business or template | Start that early; the test number works without it |
| Meta or the model behaves differently from the stand-ins | That is what the trials are for. Room for corrections is part of steps 5 and 6 |
| The legal answers come late | Steps 1, 2, 5 and 7 do not wait for them. Step 3 needs D5, and step 6 stage 2 needs the consent check |

## 7. Accepting Phase 7

| # | Your requirement | Met by | Evidence |
| --- | --- | --- | --- |
| 1 | Opt-in with source and timestamp | Step 2 | Tests, and a trial with a real number |
| 2 | Deletion and retention | Step 3 | Search of all columns and files; identical finance and stock reports |
| 3 | Arabic review with bot and emails | Step 4 | Signed list with name and date |
| 4 | Real Meta integration | Step 5 | Trial record with nine checks |
| 5 | Real Anthropic integration and consent | Step 6 | Trial record, marked proposals, stored agreement |
| 6 | AI limits, approval, failures | Step 7 | Tests, and the real trial |

When all six are met, the acceptance report is updated and you decide. Until then Phase 7 is not accepted.
