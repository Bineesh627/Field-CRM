# Core Field CRM

Multi-tenant field service management. Phase 1 (foundation) covers tenant signup, staff
authentication, users and roles, tenant settings, audit logging and the database layer
that keeps tenants apart. See `docs/` for the architecture and `docs/PROGRESS.md` for status.

## Layout

| Path | Contents |
|---|---|
| `apps/backend` | NestJS API and BullMQ worker |
| `apps/admin-web` | React admin app |
| `apps/field-pwa` | Field worker app: installable, works offline |
| `apps/customer-portal` | Empty until Phase 5 |
| `packages/shared-types`, `packages/validation` | Code shared by the API and the apps |
| `infrastructure/database` | SQL migrations, role provisioning, database checks |
| `infrastructure/docker` | Container images and nginx configuration |
| `tests` | Integration, security and offline sync tests (unit tests sit beside the source) |
| `e2e` | Browser journeys |

## Run it with Docker

Requires Docker with Compose.

1. Copy `.env.example` to `.env` and replace every `change-me` value. `PORTAL_JWT_SECRET` must differ
   from `STAFF_JWT_SECRET`; an existing `.env` needs it added.
2. Start the stack:

```powershell
docker compose up --build -d
```

3. Open http://localhost:8080 and sign up. The confirmation email appears in Mailpit at
   http://localhost:8025.
4. Sign in at `http://<your-slug>.localhost:8080`.
5. Field staff use `http://<your-slug>.localhost:8080/field/`. Installing the app, working offline and the
   camera need HTTPS on any address other than `localhost`, so real phones need a TLS address.
6. Customers use `http://<your-slug>.localhost:8080/portal/`. Open a customer, choose **Portal access**
   and copy or email a link. No password is involved.

The `migrate` service applies migrations and creates the runtime database logins before
the API and worker start.

PostgreSQL creates its users only when its data volume is empty. If you change
`POSTGRES_PASSWORD` or `MIGRATOR_PASSWORD` later, change them in the database too, or
delete the development volume (this deletes all local data).

## Develop

Requires Node 22 or later.

```powershell
npm install
```

Start the services the code depends on, then apply migrations. Fill in the commented
"outside Docker" variables in `.env` first.

```powershell
docker compose up -d postgres redis mailpit storage
```

```powershell
npm run db:migrate
```

```powershell
npm run db:provision
```

Then run each of these in its own terminal. The worker needs its own database login, which
a variable set in the shell supplies (it takes precedence over `.env`).

```powershell
npm run dev:api
```

```powershell
$env:DATABASE_URL = "postgres://cf_worker_login:<WORKER_DB_PASSWORD>@127.0.0.1:55432/core_field"; npm run dev:worker
```

```powershell
npm run dev:web
```

The field app has its own server at http://localhost:5174/field/. It has no service worker there; run
`npm run build` and the Docker stack to try it offline.

```powershell
npm run dev:field
```

The admin app is then at http://localhost:5173. In development the API describes itself at
`/api/v1/openapi.json`; a reviewed copy is in `docs/openapi.json`.

## WhatsApp and AI

Both are optional and off until they are set up. The variables are explained in `.env.example`.

**WhatsApp** needs one Meta app for the whole installation. Set `WHATSAPP_APP_SECRET`,
`WHATSAPP_VERIFY_TOKEN` and `CREDENTIALS_KEY`, then enter `https://<your domain>/webhooks/whatsapp` and the
verify token in the app's WhatsApp settings and subscribe to `messages`. Meta has to reach that address over
HTTPS, so it cannot be tried on localhost without a tunnel. Each company then adds its number under
**Settings, WhatsApp**.

**AI** needs `ANTHROPIC_API_KEY` for the worker and `AI_DB_PASSWORD` for its restricted database login. Run
`npm run db:provision` after adding the password. Outside Docker, set `AI_DATABASE_URL` for the worker as well.
Each company's administrator then agrees under **Settings, AI**.

## Test

The integration and security suites need a disposable PostgreSQL 16 server, Redis and
S3-compatible storage. Each run drops and recreates its test database. The storage takes
about half a minute to start.

```powershell
docker compose --profile test up -d postgres-test storage-test redis
```

```powershell
npm test
```

Two parts can be run by themselves. The first drives the field app's sync engine against the real API
while the network fails on purpose; the second runs both apps in a browser.

```powershell
npm run test:sync
```

```powershell
npm run test:e2e
```

Other checks:

```powershell
npm run lint
```

```powershell
npm run typecheck
```

```powershell
npm run db:check
```

`db:check` verifies forced row-level security, tenant-aware foreign keys and the grants held
by each database role.

After an intended API change, refresh the OpenAPI snapshot and review the diff:

```powershell
$env:UPDATE_OPENAPI = "1"; npx vitest run --project integration openapi; Remove-Item Env:UPDATE_OPENAPI
```

## Rules for new modules

- Every tenant-owned table needs `tenant_id`, forced row-level security, explicit grants and
  composite `(tenant_id, x)` foreign keys. `npm run db:check` and the tests enforce this.
- All tenant data access goes through `Database.withTenant`.
- Every route declares its access with `@Public`, `@Authenticated` or `@Requires`.
- Add a new migration; never edit one that has been applied outside your machine.
