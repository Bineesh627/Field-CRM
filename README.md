# Core Field CRM

Multi-tenant field service management. Phase 1 (foundation) covers tenant signup, staff
authentication, users and roles, tenant settings, audit logging and the database layer
that keeps tenants apart. See `docs/` for the architecture and `docs/PROGRESS.md` for status.

## Layout

The backend and the frontend are two folders with their own `package.json`, so each can be installed, built
and hosted without the other. Run a command from the folder named above it.

| Path | Contents |
|---|---|
| `backend/api` | NestJS API and BullMQ worker |
| `backend/database` | SQL migrations, role provisioning, database checks |
| `backend/tests` | Integration, security and offline sync tests (unit tests sit beside the source) |
| `frontend/admin-web` | React admin app |
| `frontend/field-pwa` | Field worker app: installable, works offline |
| `frontend/customer-portal` | Customer portal |
| `backend/shared`, `frontend/shared` | Code used by both sides, one copy each |
| `e2e` | Browser journeys through both |

**Change shared code in both copies.** From the repository folder, `npm run check:shared` fails if they differ, and CI runs it.

Requires Node 22 or later, and Docker with Compose.

## Backend

In the `backend` folder. Copy `.env.example` to `.env`, replace every `change-me` value and fill in the
commented "outside Docker" variables. `PORTAL_JWT_SECRET` must differ from `STAFF_JWT_SECRET`.

```powershell
cd backend
```

```powershell
npm install
```

```powershell
docker compose up -d postgres redis mailpit storage
```

```powershell
npm run db:migrate
```

```powershell
npm run db:provision
```

Then the API and the worker, each in its own terminal. The worker needs its own database login, which a
variable set in the shell supplies (it takes precedence over `.env`).

```powershell
npm run dev:api
```

```powershell
$env:DATABASE_URL = "postgres://cf_worker_login:<WORKER_DB_PASSWORD>@127.0.0.1:55432/core_field"; npm run dev:worker
```

`npm run build`, `npm run start:api` and `npm run start:worker` do the same in two steps, as a server does.

PostgreSQL creates its users only when its data volume is empty. If you change `POSTGRES_PASSWORD` or
`MIGRATOR_PASSWORD` later, change them in the database too, or delete the development volume (this deletes
all local data).

## Frontend

In the `frontend` folder.

```powershell
cd frontend
```

```powershell
npm install
```

Each app in its own terminal. They forward API calls to `http://127.0.0.1:3000`; for a backend elsewhere,
set `$env:API_PROXY_TARGET` first.

```powershell
npm run dev:web
```

```powershell
npm run dev:field
```

```powershell
npm run dev:portal
```

| App | Address | With a company |
|---|---|---|
| Admin | http://localhost:5173 | `http://<your-slug>.localhost:5173` |
| Field | http://localhost:5174/field/ | `http://<your-slug>.localhost:5174/field/` |
| Portal | http://localhost:5175/portal/ | `http://<your-slug>.localhost:5175/portal/` |

For hosting, set the domain and build. The result is static files in each app's `dist` folder.

```powershell
$env:VITE_BASE_DOMAIN = "example.com"; npm run build
```

The server that serves them must also forward `/api`, `/portal/v1`, `/health` and `/webhooks` to the backend,
so plain static hosting is not enough. [frontend/vercel.json](frontend/vercel.json) does this on Vercel, with
the backend on Render ([render.yaml](render.yaml)); [frontend/docker](frontend/docker) does it with nginx. See
[docs/DEPLOYMENT_GUIDE.md](docs/DEPLOYMENT_GUIDE.md#backend-and-frontend-on-separate-servers).

## Everything with Docker

The backend, in the `backend` folder:

```powershell
docker compose up --build -d
```

Then the frontend, in the `frontend` folder:

```powershell
docker compose up --build -d
```

Open http://localhost:8080 and sign up. The confirmation email appears in Mailpit at http://localhost:8025.
Sign in at `http://<your-slug>.localhost:8080`; field staff add `/field/` and customers `/portal/`. Installing
the field app, working offline and the camera need HTTPS on any address other than `localhost`.

## WhatsApp and AI

Both are optional and off until they are set up. The variables are explained in `backend/.env.example`.

**WhatsApp** needs one Meta app for the whole installation. Set `WHATSAPP_APP_SECRET`,
`WHATSAPP_VERIFY_TOKEN` and `CREDENTIALS_KEY`, then enter `https://<your domain>/webhooks/whatsapp` and the
verify token in the app's WhatsApp settings and subscribe to `messages`. Meta has to reach that address over
HTTPS, so it cannot be tried on localhost without a tunnel. Each company then adds its number under
**Settings, WhatsApp**.

**AI** needs `ANTHROPIC_API_KEY` for the worker and `AI_DB_PASSWORD` for its restricted database login. Run
`npm run db:provision` after adding the password. Outside Docker, set `AI_DATABASE_URL` for the worker as well.
Each company's administrator then agrees under **Settings, AI**.

## Test

The integration and security suites need a disposable PostgreSQL 16 server, Redis and S3-compatible storage.
Each run drops and recreates its test database. The storage takes about half a minute to start. In `backend`:

```powershell
docker compose --profile test up -d postgres-test storage-test redis
```

```powershell
npm test
```

The frontend's tests need no server. In `frontend`:

```powershell
npm test
```

Two parts need both folders installed. The first, in `backend`, drives the field app's sync engine against the
real API while the network fails on purpose:

```powershell
npm run test:sync
```

The second, in the repository folder, runs the apps in a browser:

```powershell
npm run install:all
```

```powershell
npm run test:e2e
```

`npm run lint` and `npm run typecheck` work in each of the three folders. In `backend`, `npm run db:check`
verifies forced row-level security, tenant-aware foreign keys and the grants held by each database role.

After an intended API change, refresh the OpenAPI snapshot in `backend` and review the diff:

```powershell
$env:UPDATE_OPENAPI = "1"; npx vitest run --project integration openapi; Remove-Item Env:UPDATE_OPENAPI
```

## Rules for new modules

- Every tenant-owned table needs `tenant_id`, forced row-level security, explicit grants and
  composite `(tenant_id, x)` foreign keys. `npm run db:check` and the tests enforce this.
- All tenant data access goes through `Database.withTenant`.
- Every route declares its access with `@Public`, `@Authenticated` or `@Requires`.
- Add a new migration; never edit one that has been applied outside your machine.
