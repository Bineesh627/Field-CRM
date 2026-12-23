# Deployment guide

| | |
| --- | --- |
| Date | 2026-12-23, for commit `b2e1da4` with step 1 of the remediation plan |
| Status | **Core Field must not go into production yet.** See [SECURITY_AUDIT.md](SECURITY_AUDIT.md) and [PRODUCTION_CHECKLIST.md](PRODUCTION_CHECKLIST.md) |

This guide describes what the repository contains today. Each part says how far it was tried:

- **Tested**: done during the audit or by the project's tests, on throwaway servers.
- **Not tested**: follows from the code, but nobody has done it.
- **Missing**: has to be built or chosen first.

Nothing here has been run on a real production server.

## 1. The parts

| Part | Image and command | Needs |
| --- | --- | --- |
| Migration job | `api` image: `node database/dist/cli.js migrate`, then `provision`, then `check` | `MIGRATION_DATABASE_URL`, the passwords of the runtime logins |
| API | `api` image: `node api/dist/main.js`, port 3000 | PostgreSQL, Redis, file storage |
| Worker | `api` image: `node api/dist/worker.js`, no port | The same, plus SMTP. Optional: Meta and Anthropic |
| Web | `web` image (nginx), port 80 | Reaches the API at `API_UPSTREAM`, by default `http://api:3000`. Built with `VITE_BASE_DOMAIN` |
| PostgreSQL 16 | `postgres:16-alpine` in development | Extensions `pgcrypto`, `btree_gist`, `citext` |
| Redis 7 | `redis:7-alpine` | Kept on disk (`appendonly yes`), `noeviction` |
| File storage | S3-compatible; SeaweedFS in development | A private bucket |

**Missing (SA-04):** a production configuration. [backend/docker-compose.yml](../backend/docker-compose.yml) is for development only: it sets
`NODE_ENV: development`, sends mail to a test mailbox, has a published storage key and restarts nothing. **Do not deploy it.**

## 2. What you need first

| Needed | Why | State |
| --- | --- | --- |
| A domain, with DNS for the domain itself and for `*.domain` | Each company has its own address, such as `acme.crm.example.com` | Missing |
| An HTTPS certificate for both, and a proxy that ends HTTPS | nginx in the image speaks plain HTTP only. Phones need HTTPS for offline use and the camera | Missing |
| PostgreSQL 16 with encrypted backups and point-in-time recovery | SA-03 | Missing |
| File storage with versions, in another failure zone | Photos and signatures are not in the database | Missing |
| An SMTP provider that uses encryption | Invitations, password resets, portal links | Missing (PO-22) |
| A place for secrets | Not in the repository, chat or documents | Missing |
| Staging that is set up the same way | To try every step below first | Missing |

Only the HTTPS proxy may be reachable from the internet. Keep PostgreSQL, Redis, file storage and port 3000 on a private network.

## 3. Settings

The full list with comments is in [backend/.env.example](../backend/.env.example). In production these need attention:

| Setting | Value | Checked at start |
| --- | --- | --- |
| `NODE_ENV` | `production` (the `api` image sets it) | It switches the checks on |
| `DATABASE_URL` | `cf_api_login` for the API, `cf_worker_login` for the worker. Never `cf_migrator` or `postgres` | Refuses logins that are too powerful, not weak passwords |
| `STAFF_JWT_SECRET`, `PORTAL_JWT_SECRET` | Two different random values | Yes |
| `BASE_DOMAIN`, `PUBLIC_SCHEME` | Your domain, `https` | Yes |
| `TRUST_PROXY_HOPS` | **The number of proxies in front of the API.** HTTPS proxy plus nginx is `2`. Give the worker the same value | Refuses to start without it, but cannot know whether it is right. Check it as shown in section 4, step 9 |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD` | Use `SMTP_SECURE=true` with port 465. With `false`, encryption is used only if the server offers it | **No (SA-10)** |
| `S3_*` | An `https` address and a key that opens this bucket only | Presence only |
| `CREDENTIALS_KEY` | Random. Keep a copy: without it, companies must enter their WhatsApp tokens again | Only that it is not a placeholder |
| `AI_DATABASE_URL`, `ANTHROPIC_API_KEY` | Worker only, and only if AI is used | Refuses a login that can do more than propose |

Create each secret on the server, with a different value for each. Database passwords may hold letters and digits only, since they
are part of an address:

```sh
openssl rand -hex 32
```

## 4. First deployment

Steps 3 to 5 were **tested** on throwaway servers, and CI builds the images of this commit. The rest was **not tested** as a whole.

1. Choose a commit whose CI run is green. `b2e1da4` is **not** (SA-18).
2. Build both images from it and give them the commit as their tag:

   ```sh
   docker build -f backend/docker/Dockerfile -t core-field-api:<commit> backend
   ```

   ```sh
   docker build -f frontend/docker/Dockerfile --build-arg VITE_BASE_DOMAIN=<domain> -t core-field-web:<commit> frontend
   ```

3. Prepare the database server. [postgres-init.sh](../backend/docker/postgres-init.sh) creates the login `cf_migrator` and
   the database `core_field`, which it owns. On hosted PostgreSQL, run its two statements by hand as the administrator.
   Whether a certain provider allows them, and the three extensions, is not known yet.
4. Apply the migrations and create the runtime logins, with the settings of the migration job:

   ```sh
   node database/dist/cli.js migrate
   ```

   ```sh
   node database/dist/cli.js provision
   ```

5. Check the result. It has to say "Database checks passed":

   ```sh
   node database/dist/cli.js check
   ```

6. Start Redis and the file storage, then the worker, the API and nginx.
7. Point the HTTPS proxy at nginx. It has to pass on `Host` unchanged, because the company is read from it, and to add the visitor's
   address to `X-Forwarded-For`.
8. Check that the API answers. This covers database and Redis, but not file storage or the worker:

   ```sh
   curl -fsS https://<domain>/health/ready
   ```

9. Check `TRUST_PROXY_HOPS`: sign in from two different networks and look at the addresses in the audit log. They must differ and be
   the real ones. If both show the same private address, the number is too low; the log then also warns that most requests come from one private address. If somebody can invent an address by sending their
   own `X-Forwarded-For`, it is too high.
10. Sign up a test company. Then try: the confirmation email, a job with a photo, the field app on a real phone, a portal link and a CSV export.

### Backend and frontend on separate servers

The two containers were **tested** apart on one machine, over `http` and over `https`. Two real servers were **not tested**.

The browser only ever talks to the frontend's domain. The frontend's nginx forwards API calls to the backend, so no CORS
setting is needed and sign-in works as it does on one server.

**Backend server.** PostgreSQL, Redis and file storage must be reachable from it. Keep one settings file each for the
migration job, the API and the worker (section 3), outside the repository. Lines are `NAME=value` without quotes.

```sh
docker build -f backend/docker/Dockerfile -t core-field-api backend
```

```sh
docker run --rm --env-file /etc/core-field/migrate.env core-field-api sh -c 'node database/dist/cli.js migrate && node database/dist/cli.js provision && node database/dist/cli.js check'
```

```sh
docker run -d --name core-field-api --restart unless-stopped --env-file /etc/core-field/api.env -p 127.0.0.1:3000:3000 core-field-api
```

```sh
docker run -d --name core-field-worker --restart unless-stopped --env-file /etc/core-field/worker.env core-field-api node api/dist/worker.js
```

**Frontend server.**

```sh
docker build -f frontend/docker/Dockerfile --build-arg VITE_BASE_DOMAIN=example.com -t core-field-web frontend
```

```sh
docker run -d --name core-field-web --restart unless-stopped -p 127.0.0.1:8080:80 -e API_UPSTREAM=https://backend.example.net core-field-web
```

The HTTPS proxy of the frontend server forwards `example.com` and `*.example.com` to port 8080.

| Rule | Why |
| --- | --- |
| `API_UPSTREAM` is an address without a path or closing `/` | The request's own path is kept |
| Use `http://` only over a private network | Otherwise passwords cross the internet unencrypted |
| With `https://`, the certificate must be valid for the name in `API_UPSTREAM` | nginx checks it and answers 502 if it is not |
| The backend's proxy passes `Host` unchanged and accepts any company's name in it | The company is read from `Host`. A hosting service that routes by `Host` will not work this way |
| The backend's proxy adds to `X-Forwarded-For` and does not replace it | Sign-in limits and the audit log use the visitor's address |
| Only the frontend server can reach the backend | Otherwise a visitor can invent their address |
| `TRUST_PROXY_HOPS` is `3` with an HTTPS proxy on both servers, `2` if nginx reaches the API directly | Check it with step 9 |
| `BASE_DOMAIN` (backend) equals `VITE_BASE_DOMAIN` (frontend) | Links in emails and the company screens depend on it |

### Frontend on Vercel

[frontend/vercel.json](../frontend/vercel.json) builds the three apps into one site and forwards `/api`, `/portal/v1`, `/health` and `/webhooks`
to the backend. The build and the backend's check were **tested** on one machine. **Nothing has been tried on Vercel itself.**

1. Run the backend as above, behind an HTTPS proxy, reachable from the internet. Add to the API's settings:

   | Setting | Value |
   | --- | --- |
   | `FRONTEND_PROXY_SECRET` | `openssl rand -hex 32`. With it, the API answers only `/health` to anyone but the frontend |
   | `BASE_DOMAIN` | The domain of the frontend, such as `example.com` |
   | `PUBLIC_SCHEME` | `https` |
   | `TRUST_PROXY_HOPS` | `2` with one HTTPS proxy in front of the API: that proxy and Vercel |

2. In the Vercel project, set the root directory to `frontend`, set these environment variables, then deploy:

   | Variable | Value |
   | --- | --- |
   | `VITE_BASE_DOMAIN` | The same as `BASE_DOMAIN` |
   | `BACKEND_URL` | `https://backend.example.net`, without a path or closing `/` |
   | `FRONTEND_PROXY_SECRET` | The same as on the backend |

3. Add `example.com` and `*.example.com` to the project's domains. For the wildcard, Vercel has to manage the domain's DNS, or
   the `_acme-challenge` record has to be delegated to it.

The backend's proxy must pass `X-Forwarded-Host` on unchanged and add to `X-Forwarded-For`. nginx does both with the usual
settings. Caddy replaces them unless Vercel is listed in `trusted_proxies`.

**Check on the first deployment**, because Vercel's documentation does not settle these:

| Try | If it fails |
| --- | --- |
| `https://example.com/health/ready` answers | `BACKEND_URL` is wrong or not substituted |
| Sign in on `https://<company>.example.com` | 403: the secrets differ. 404: the backend's proxy changes `X-Forwarded-Host` |
| Upload a photo near 10 MB | Vercel limits the size of forwarded requests; the upload then has to go another way |
| Addresses in the audit log are the visitors' | `TRUST_PROXY_HOPS` is wrong (step 9 above) |

Vercel ends a forwarded request after 120 seconds.

### Backend on Render

[render.yaml](../render.yaml) builds from the `backend` folder and describes the API, the worker, PostgreSQL 16 and Redis. Its settings pass the backend's own
start-up checks. **Nothing has been tried on Render itself.** The plans are paid ones: Render's free plan has no workers, blocks
mail ports and deletes its database after 30 days.

Render offers no file storage of the S3 kind, so create a private bucket elsewhere (Cloudflare R2, AWS S3) and have an SMTP
provider ready.

1. Push the repository. In Render choose **New, Blueprint** and select it. Enter the values it asks for; `BASE_DOMAIN` is the
   frontend's domain. Leave `DATABASE_URL` for step 3. The API and worker fail until then.
2. Set up the database from your own computer, in the `backend` folder. In the database's **Access Control**, add your address. Copy its **External
   Database URL**. Use two new passwords of letters and digits only, not those of your development `.env`:

   ```powershell
   $env:MIGRATION_DATABASE_URL = "<external database URL>?sslmode=verify-full"
   $env:API_DB_PASSWORD = "<new password>"
   $env:WORKER_DB_PASSWORD = "<another new password>"
   npm run db:migrate
   npm run db:provision
   npm run db:check
   ```

   All four values must be set in the same terminal, or `backend/.env` supplies your development ones. Close the terminal afterwards and
   remove your address again. Render's documentation does not say whether its database user may create roles. If `db:migrate`
   answers "permission denied to create role", nothing was changed, and the database has to be hosted elsewhere.
3. Set `DATABASE_URL` on each service, using the host of the **Internal Database URL**:
   `postgres://cf_api_login:<password>@<host>:5432/core_field` for the API and `cf_worker_login` for the worker. Deploy both.
4. Copy the generated `FRONTEND_PROXY_SECRET` of the API to Vercel. `BACKEND_URL` there is the API's `https://….onrender.com`
   address.

**Updating:** when a change adds a migration, run step 2 (without `db:provision`) **before** pushing, because Render deploys on
push.

`TRUST_PROXY_HOPS` is `5` in the file. That is safe only behind Vercel with the secret set. Check it: sign in while sending a made-up
`X-Forwarded-For`; the audit log must show your real address.

## 5. Updating to a new version

**Not tested** in production form. The upgrade of a filled database through the migrations is covered by tests.

1. Try the version in staging, with a recent copy of the database if the law and your promises to customers allow it.
2. Take a backup and note the time and the running commit.
3. Stop the worker and give it time to finish, for example `docker stop -t 120`. Docker's usual 10 seconds can cut off an import, which may then stay "queued" (SA-08).
4. Read the new migrations. If one removes or changes something the old version uses, stop the API as well.
5. Run `migrate`, `provision` and `check` with the **new** image. A failed migration changes nothing, because all pending ones run in one transaction.
6. Start the new API, then the worker, then the web image. Phones load the new field app when the worker agrees; their unsent work stays.
7. Repeat steps 8 to 10 of section 4 and watch the logs.

## 6. Going back

| Situation | What to do | State |
| --- | --- | --- |
| New version is faulty, no new migration | Start the previous images | Not tested |
| New version is faulty, with new migrations | Migrations have **no way back**. Prefer a corrected new version. The old images may work on the new database, but nobody has checked this (R-08) | Not tested |
| Data is damaged | Restore a backup (section 8). Everything entered since is lost | Restore tested, see below |

Never edit an applied migration and never undo one by hand.

## 7. Backup

**Missing (SA-03): there is no schedule, encryption, storage place or alarm.** What has to be saved:

| What | How | Note |
| --- | --- | --- |
| Database | The hosting provider's encrypted backup with point-in-time recovery, plus a daily dump kept elsewhere | See the commands below |
| Database roles | `pg_dumpall --roles-only --no-role-passwords` | A dump does not contain them, and a restore needs them |
| File storage | Versions and a copy in another place | The database only knows the names of the files |
| Secrets, above all `CREDENTIALS_KEY` | The secret store's own backup | Never in the same place as the database backup |
| Redis | Not needed. It holds waiting jobs and counters | Jobs already handed over are lost with it (SA-08) |

**The dump must not be made as `cf_migrator`.** It fails with "query would be affected by row-level security policy", because
the protection between companies also applies to the owner of the tables. Use the server's administrator, or a separate backup
login with `BYPASSRLS` that is allowed to read only. Such a login sees all companies, so protect it like the backups themselves.

```sh
pg_dump -U postgres -Fc core_field -f core_field.dump
```

```sh
pg_dumpall -U postgres --roles-only --no-role-passwords -f roles.sql
```

Database and files are not saved at the same moment. Save the database first, then the files, so that no file is missing.

## 8. Restore

**Tested** on 2026-12-23 with a small test database (0.6 MB, 2.5 s) and an empty PostgreSQL 16 server: record counts and invoice
totals were the same, and `db:check` passed. Large databases, files and point-in-time recovery were **not tested**.

1. Stop the API and the worker, so that nothing is written.
2. Prepare an **empty** server as in section 4, step 3. Keep the damaged one.
3. Create the roles. Two messages that `postgres` and `cf_migrator` already exist are expected:

   ```sh
   psql -U postgres -d postgres -f roles.sql
   ```

4. Restore, and stop at the first error:

   ```sh
   pg_restore -U postgres --exit-on-error -d core_field core_field.dump
   ```

5. Run `provision`, which sets the passwords of the runtime logins, and then `check`. Do not go on unless it passes.
6. Restore the files to the same time or a little later.
7. **Before the worker starts**, deal with what the backup does not know. None of this has a tool yet:
   - **Erased customers are back** (SA-16). Erase again everybody who was erased since the backup.
   - **Emails and WhatsApp messages** that were waiting at the time of the backup go out again, although they were sent. Review waiting rows in `outbox` and `messages` first.
   - **Numbers** of invoices and jobs given since the backup are given again. Compare with the invoices that customers already have.
   - **Access**: links, sessions and devices that were revoked since then work again. End all sessions and links.
8. Start Redis empty, then the API and the worker, and repeat steps 8 to 10 of section 4.
9. Write down how long it took and what was lost.

A backup counts only after a restore from it has worked. Repeat this at fixed times.

## 9. Running it

| Task | How | State |
| --- | --- | --- |
| Is the API alive | `/health/live`, `/health/ready` | Works; without storage and worker |
| Is the worker alive | Look for `worker running` and `job failed` in its log | No health check (SA-15) |
| Logs | JSON lines on standard output, with a request ID that the user also sees in errors | No collection or alerts |
| Somebody gets "The service is busy" (503 `BUSY`) | A lock, a statement or a connection took too long. Look for `57014` and `55P03` in the log. If it happens often, raise `DATABASE_POOL_MAX`; PostgreSQL must allow that many connections | Tested |
| Is company separation intact | `cli.js check` after every migration | Tested |
| Changing a database password | Change it and run `provision`, then restart API and worker | Not tested |
| Changing `STAFF_JWT_SECRET` or `PORTAL_JWT_SECRET` | Restart. Access tokens and portal visits end; staff sessions renew themselves | Not tested |
| Changing `CREDENTIALS_KEY` | Every company has to enter its WhatsApp token again (R-07) | Not tested |

**Suspected break-in:** take the web server offline, keep the logs and a copy of the database, change all secrets, end all sessions
and portal links, and only then look for the cause. There is no written incident plan yet.
