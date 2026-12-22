# Progress

Last updated: 2026-12-22

## Current state

**Phase 1 (foundation) is implemented and its tests pass locally. It awaits your approval.** The CI workflow has not run. No Phase 2 module exists.

## Phases

| Phase | Status |
| --- | --- |
| Architecture review and planning | Done |
| 1. Foundation and security | Implemented, awaiting approval |
| 2. CRM and field operations API | Not started |
| 3. Admin dashboard, dispatch and scheduling | Not started |
| 4. Field worker app | Not started |
| 5. Customer portal | Not started |
| 6. Commercial operations | Not started |
| 7. WhatsApp and AI | Not started |

A phase is marked complete only after its exit criteria pass and you approve it.

## What Phase 1 contains

- npm workspaces monorepo, Docker Compose environment, environment validation, CI workflow.
- Migrations 001 to 006, separate migration and runtime database roles, forced row-level security, tenant-aware foreign keys, `db:check`.
- NestJS API and worker: signup, staff sign-in with rotating refresh tokens, invitations, password reset, users, roles, role labels, tenant and tax settings, audit log, idempotency, number sequences, AC/HVAC template.
- React admin app for the above.

## Verification (2026-12-22, local machine)

| Check | Result |
| --- | --- |
| Lint, typecheck, build | Pass |
| Unit, web, integration and security tests | 103 of 103 pass |
| Migrations 001 to 006 on a clean PostgreSQL 16 | Pass; database checks pass |
| `docker compose up --build` | All services start |
| Browser: signup, email confirmation, sign-in, reload, user invitation, settings, audit log | Pass |
| HTTP on the running stack: invitation is single-use, dispatcher refused settings, audit log and user creation, spoofed `X-Forwarded-Host` ignored | Pass |
| `npm audit` | No known vulnerabilities |
| CI workflow and secret scan | **Not run**: the repository has no remote |

## Acceptance criteria

| Criterion | Evidence |
| --- | --- |
| Tenant A cannot read or modify tenant B | `tests/security/database-isolation.spec.ts`, `http-isolation.spec.ts` |
| Every role matches the RBAC matrix | `apps/backend/src/architecture.spec.ts`, `tests/security/roles-and-routes.spec.ts`. Cells marked `?` are denied |
| Staff authentication works securely | `tests/security/auth.spec.ts` |
| A repeated idempotent request has one effect | `tests/integration/idempotency.spec.ts` |
| Audit events are recorded | `tests/integration/management.spec.ts`, `database-isolation.spec.ts` |
| Migrations run in order on a clean database | `tests/integration/migrations.spec.ts` |
| CI does not depend on later-phase tables | Only the Phase 1 tables exist |

## Waiting on the product owner

1. Confirm or change the defaults built for PO-02, PO-14, PO-15, PO-16, PO-17 and PO-22 ([ARCHITECTURE_DECISIONS.md](ARCHITECTURE_DECISIONS.md), end).
2. Confirm the folder names `apps/backend` and `apps/admin-web`.
3. Later technical proposals: ADR-022 to ADR-024 (Phase 4) and ADR-020 (Phase 6).
4. Housekeeping: the architecture filename (R-02) and the default branch (R-03; the checkout is on `master`).

## Known issues

- The worker invitation test timed out once in a combined run and passed in every later run. The cause was not found. The test now empties the outbox first, fails on any job error and waits longer.
- No customer portal sign-in exists yet. Staff routes reject tokens with another audience or key.
- The S3-compatible storage service runs but nothing uses it until uploads arrive in Phase 2.
- `docs/openapi.json` lists routes and request bodies but no response schemas.
- `docs/CORE_FIELD_ARCHITECTURE.md` is saved as `CORE_FIELD_ARCHITECTURE.md.md`.
- `docs/DEVELOPMENT_PLAN.md` and the table in `docs/DATABASE_SCHEMA.md` still show the earlier Phase 1 numbering (001 to 008).

## Log

| Date | Task | Result |
| --- | --- | --- |
| 2026-12-22 | Revision 4 review and planning | Eight planning documents created or filled. Foreign-key targets checked statically. No code written and no tests run |
| 2026-12-22 | Phase 1 technical decisions | ADR-011 to ADR-019 and ADR-021 approved and recorded |
| 2026-12-22 | Phase 2 implementation requested | Not started: no Phase 1 existed to build on |
| 2026-12-22 | Phase 1 implementation | Built and verified as above |
