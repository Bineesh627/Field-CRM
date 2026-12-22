# Offline Sync Design

Status: **built in Phase 4** (2026-12-22). The items marked **P** were proposed here and are built as described; section 10 says where the code differs from this design. Issue IDs are defined in [ARCHITECTURE_DECISIONS.md](ARCHITECTURE_DECISIONS.md).

## 1. Required behaviour

1. A job can be finished in flight mode and syncs exactly once, even after forced retries.
2. Work survives app closure and session expiry.
3. Captured work is never silently discarded.
4. The user always sees whether work is local, queued, uploading, synchronised or in conflict.
5. Logout is blocked while items are waiting.
6. A revoked user or device cannot upload new changes.

## 2. What the device stores

| Store | Content | Rule |
| --- | --- | --- |
| Jobs | Own assigned jobs: overdue, the next 7 days, and those finished in the last 24 hours without customer details | Minimum fields; removed after reassignment and once nothing is waiting |
| Forms | Form versions those jobs use | |
| Assets | Assets on those jobs | Needed for offline scanning |
| Outbox | Pending actions | Kept until acknowledged or resolved |
| Blobs | Photos and signatures | Kept until the server reports `stored` |
| Meta | Sync cursor, device label, last sync | No tokens, passwords or magic links |

Each store is keyed by tenant and user (**P**), so a shared phone never sends one person's work as another. The app requests persistent storage. Local retention is 7 days (PO-06, `OFFLINE_WINDOW_DAYS`): after
that, job and customer details are removed and nothing new can be started until the phone connects.
Unsent work stays. Turning the phone's clock back does not extend the period.

## 3. Outbox

**Action record (P):** action ID, idempotency key, tenant, user, device, job ID, sequence within the job, type, payload, base version, device time, state, attempts, last error.

| State | Meaning |
| --- | --- |
| `local` | Captured, not ready to send |
| `queued` | Waiting its turn |
| `uploading` | Request in progress |
| `synced` | Acknowledged by the server |
| `conflict` | Needs a choice from the worker, or review |
| `blocked` | Session, user or device not authorised |

**Sending**

- Actions for one job go in order. Different jobs are independent.
- Network errors, `429` and `5xx` retry with backoff and jitter, using the same key.
- `401` pauses all syncing and asks for sign-in. It never deletes work.
- Any other error stops that job's queue and shows the worker what happened.

**Base versions (ADR-022, P).** A worker may accept, start and complete a job offline. Each step raises the server version, so later steps cannot know their base version when captured. The app fills it in when the action is first sent, using the previous response, then freezes it. Retries therefore send an identical body. After a merge, a new key is used, as Rev 3 requires.

## 4. Server handling

1. Authenticate, then check the user is active and the device is not revoked.
2. Insert the idempotency row in the same transaction as the change.
3. For a repeated key, return the stored response, or 422 if the body differs.
4. Check assignment, transition rules and version.
5. Apply the change, append the event and audit row, store the response, commit.

Keys are kept for at least 30 days and longer than the maximum offline period plus a margin.

**Device time and server time (PO-33).** §2.4 sets actual start and finish when the server accepts the transition. For offline work that would be the sync time, which would distort on-time and duration reports. Proposed: store both, and flag large clock differences.

## 5. Conflicts

| Item | Retry | Conflict |
| --- | --- | --- |
| Status change | Same key; already at that status counts as success | Job cancelled or reassigned: keep local work, send to supervisor |
| Checklist | Same key; new key after a merge | Merge fields changed on one side; worker chooses where both changed |
| Photo | Same attachment ID; `stored` only when the checksum matches | Photos only add, never overwrite |
| Signature | Same attachment ID and checksum | If price or scope changed since signing, hold for supervisor |
| Extra work | Same key | Customer approval applies only to the version shown |
| Stock use | Same key and same use ID | Would go negative: hold for the storekeeper |

**Not covered by the architecture**

- *Harmless version changes.* If a dispatcher edits a description while the worker is offline, the worker's status change gets 409. Built: if the job is still assigned to them and the transition is still valid, the app retries on the new version with a new key.
- *Where held work lives.* Built: one queue, `sync_reviews`, holding the original payload, reason, submitter and resolution (ADR-023).
- *Reassigned jobs.* The worker may lose permission before their finished work arrives. The server must accept it into review rather than answer 404.
- *Signature comparison.* Job version alone cannot show whether price or scope changed (C-08). Built: a snapshot of what the customer saw is stored with the signature.

## 6. Attachments

1. The device creates the attachment ID and SHA-256.
2. It registers the attachment, which stays `pending`.
3. It uploads, using multipart or resumable upload for large files where the storage provider supports it.
4. The server checks size, declared and detected type, ownership, tenant, job access and checksum.
5. The attachment becomes `stored`; the device may then delete its copy.

A mismatch keeps the local file and retries. Size and type limits are undefined (G-24). A pending signature must not block a new attempt (C-07).

## 7. Sessions and devices

| Situation | Behaviour |
| --- | --- |
| Session expired | Keep the outbox, pause, ask for sign-in, resume after the server confirms user and device |
| Different user signs in | The first user's outbox stays separate and is not sent (**P**) |
| User or device revoked | No new uploads. Mark work blocked. Offer supervisor recovery or export where policy allows |
| Logout | Blocked while work waits; otherwise local tenant data is cleared |
| Device lost while offline | Cannot be wiped remotely; retention limits exposure |

Revocation needs a link between `sessions` and `user_devices`, which the schema lacks (G-03).

## 8. Platform risks

- iOS may evict browser storage and does not support background sync, so syncing must work while the app is open. Test installed and non-installed behaviour on real devices.
- Barcode scanning support varies by browser and may need a library.
- Storage quota can run out on photo-heavy days. Show remaining space and warn early.
- App updates must not strand an old outbox. Version the local database and test upgrades with waiting items.

## 9. Tests

| Test | Expected |
| --- | --- |
| Finish a job in flight mode, then reconnect | One completed job, one of each event |
| Drop the response after the server commits, then retry | Same response, no second effect |
| Send the same key twice in parallel | One effect |
| Same key, different body | 422 |
| Close the app mid-upload and reopen | Upload resumes |
| Session expires with waiting work | Work kept, syncs after sign-in |
| Device revoked with waiting work | Refused, work marked blocked, nothing lost |
| Job cancelled or reassigned while offline | Work reaches the review queue |
| Both sides edit the checklist | One-sided changes merge; the rest ask |
| Corrupted upload | Never marked `stored` |
| Price changes after signing offline | Held for supervisor |
| Phone clock wrong by hours | Flagged; server time also kept |
| Two users share a phone | No cross-user upload |

## 10. As built

| Part | Where |
| --- | --- |
| Local database, capture rules, sync engine | `apps/field-pwa/src/engine` |
| Service worker: the app's own files, Background Sync | `apps/field-pwa/src/sw.ts` |
| Snapshot and review queue | `apps/backend/src/modules/sync` |
| Device registry | `apps/backend/src/modules/devices`, `kernel/auth/devices.ts` |

- **`synced` and `blocked` are not stored.** A confirmed action is deleted in the same transaction that
  updates the job. "Blocked" is a property of the session, shown on every waiting item.
- **Status shown to the worker.** A status the server has not confirmed always reads "not confirmed", and a
  job finished only on the phone stays among the open jobs.
- **One sync at a time**, also between tabs and the service worker (Web Locks). Each run starts by
  checking the device; a connection belongs to one person and stops if the browser's session is someone else's.
- **Retry delay** starts at 2 seconds, doubles to at most 5 minutes with a random part, and honours
  `Retry-After`. "Sync now" and a restored connection skip the wait.
- **Lost answers.** The request body and key are stored before sending, so a retry after a crash is the
  same request. An answer that is not the API's own JSON (a hotel login page) counts as no answer.
- **Uploads are not resumable in parts.** A photo is at most 1920 pixels and well under 1 MB, so an
  interrupted one is sent again whole under the same ID. The same picture is refused twice per kind by
  its SHA-256.
- **Damaged uploads** are repeated up to five times, then the worker is asked.
- **Work for a supervisor.** When a job was cancelled, finished or reassigned, all its waiting work goes to
  the queue as one parcel with its files. The worker sees the decision and the note.
- **Used parts** are not part of that parcel. The server still takes them for a finished or reassigned
  job. If the van's books show too few, or the job was cancelled, the use is held for the storekeeper,
  who takes it from stock or rejects it. The phone warns about a shortage but never refuses to record it.
- **Background Sync** works in Chromium browsers. Elsewhere, including iOS, work is sent while the app is open.

### Test coverage

| Section 9 test | Where |
| --- | --- |
| The full scenario in a browser: offline, closed, reopened, answers lost, repeated syncs, one of each event | `e2e/field-offline.spec.ts` |
| Section 9 against the real API, with lost requests, lost answers, damaged bytes, login pages and outages on every write | `tests/sync/offline.spec.ts` |
| Used parts: lost answers, missing stock, a cancelled job | `tests/sync/parts.spec.ts` |
| Repeated writes, device rules, permissions, review decisions | `tests/integration/field-sync.spec.ts` |
| Database upgrade with waiting work; one person's connection | `apps/field-pwa/src/engine/*.test.ts` |
