# Phase 1 implementation plan

Date: 2026-12-22. Scope: the 22 items of the Phase 1 request. No Phase 2 module is built.

## 1. Reconciliations

| Topic | Conflict | Taken |
| --- | --- | --- |
| Migration numbers | The request fixes 001 to 006 (Revision 4). ADR-011 had split Phase 1 into 001 to 008 | Request wins: 001 to 006. Auth tokens and permission seed go in 003, outbox in 004, tenant enumeration in 005 |
| Folder names | ADR-013 names `apps/api`, `apps/web`; the checkout already has `apps/backend`, `apps/admin-web` | Keep the existing folders |
| PO-02 tenant entry | Open | Subdomain (the request requires verified subdomain context) |
| PO-14 sign-in | Open | Email and password |
| PO-15 sessions | Open | Access 15 min, refresh 14 days sliding, 60 days absolute, password 12 to 128 characters, rate limits, no MFA yet |
| PO-16 signup | Open | Self-service; the tenant is created only after email verification |
| PO-17 matrix | Section 3 has unapproved cells | Seed the permissions derived from the approved grid; every `?` is denied; Revision 4 proposed areas are not seeded |
| PO-22 email | Open | Generic SMTP adapter; Mailpit in development |

## 2. Migrations (`infrastructure/database/migrations`)

| File | Contents |
| --- | --- |
| 001 | Extensions, `role_key`, group roles, `set_updated_at()`, additive `apply_tenant_rls()` |
| 002 | `tenants`, `tax_rates` |
| 003 | `users`, `user_roles`, `tenant_role_labels`, `role_permissions` and seed, `sessions`, `auth_tokens` |
| 004 | `audit_log` (append-only), `idempotency_keys`, `number_sequences`, `outbox` |
| 005 | `lookup_tenant`, `signup_tenant`, `list_tenant_ids`, provisioner policies |
| 006 | `workflows`, `workflow_statuses`, `form_templates`, `job_types`, `seed_industry_template()` for AC/HVAC |

Login roles are created by a separate provisioning script with passwords from the environment, never by a migration.

## 3. Files

| Path | Contents |
| --- | --- |
| Root: `package.json`, `tsconfig.base.json`, `eslint.config.mjs`, `.gitignore`, `.env.example`, `docker-compose.yml`, `README.md` | Workspace, tooling, environment |
| `.github/workflows/ci.yml` | Lint, typecheck, build, tests with PostgreSQL and Redis, dependency and secret scan |
| `packages/shared-types`, `packages/validation` | Role keys, permission catalogue, shared input rules |
| `infrastructure/database` | Migrations, runner, login provisioning, RLS and grant checks |
| `infrastructure/docker` | Dockerfile and nginx configuration |
| `apps/backend/src/kernel` | Config, tenant transactions, tenant resolution, guard, errors, logging, idempotency, rate limits, number sequences |
| `apps/backend/src/modules` | auth, tenants, users, audit, notifications, health |
| `apps/backend/src/worker.ts` | Outbox relay, email jobs, cleanup sweep |
| `apps/admin-web` | Signup, sign-in, users and roles, settings, tax rates, role labels, audit log |
| `tests/integration`, `tests/security` | Real PostgreSQL and Redis, runtime logins |
| `docs/PROGRESS.md`, `docs/ARCHITECTURE_DECISIONS.md` | Status and the reconciliations above |

`apps/customer-portal`, `apps/field-pwa` and `packages/ui` stay empty.

## 4. Security design

- Tenant comes from the `Host` subdomain through `lookup_tenant`; the token's tenant must match it. DTOs reject unknown fields, including `tenant_id`.
- Every tenant query runs in a transaction that sets `app.tenant_id` locally.
- The API refuses to start if its database login is a superuser, has `BYPASSRLS` or owns tables.
- Access token: HS256, audience `staff`. Refresh token: random, stored hashed, rotated, reuse revokes the family. Cookie: HttpOnly, Secure, SameSite=Strict, host-only, with an Origin and custom-header CSRF check.
- One global guard denies any route that declares neither `@Public`, `@Authenticated` nor `@Requires`.
- Emails that carry tokens are built by the worker from an outbox event, so raw tokens are never stored.

## 5. Acceptance tests

| Criterion | Test |
| --- | --- |
| Tenant A cannot read or modify tenant B | Every tenant table at the database level and every route over HTTP |
| Roles match the matrix | Database seed, code catalogue and `RBAC_MATRIX.md` compared; every route called as every role |
| Authentication | Rotation, reuse, logout, deactivation, wrong audience and key, cross-tenant token, CSRF, rate limits |
| Idempotency | Repeat, parallel repeat, changed body, rollback |
| Audit | Events recorded; update, delete and truncate refused |
| Migrations | 001 to 006 on a clean database, and a second database on the same server |
