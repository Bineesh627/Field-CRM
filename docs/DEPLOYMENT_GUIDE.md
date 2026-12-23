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
| Migration job | `api` image: `node infrastructure/database/dist/cli.js migrate`, then `provision`, then `check` | `MIGRATION_DATABASE_URL`, the passwords of the runtime logins |
| API | `api` image: `node apps/backend/dist/main.js`, port 3000 | PostgreSQL, Redis, file storage |
| Worker | `api` image: `node apps/backend/dist/worker.js`, no port | The same, plus SMTP. Optional: Meta and Anthropic |
| Web | `web` image (nginx), port 80 | Reaches the API at `http://api:3000` through Docker's own name service. Elsewhere, [nginx.conf](../infrastructure/docker/nginx.conf) has to be changed |
| PostgreSQL 16 | `postgres:16-alpine` in development | Extensions `pgcrypto`, `btree_gist`, `citext` |
| Redis 7 | `redis:7-alpine` | Kept on disk (`appendonly yes`), `noeviction` |
| File storage | S3-compatible; SeaweedFS in development | A private bucket |

**Missing (SA-04):** a production configuration. [docker-compose.yml](../docker-compose.yml) is for development only: it sets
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

The full list with comments is in [.env.example](../.env.example). In production these need attention:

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
   docker build -f infrastructure/docker/Dockerfile --target api -t core-field-api:<commit> .
   ```

   ```sh
   docker build -f infrastructure/docker/Dockerfile --target web -t core-field-web:<commit> .
   ```

3. Prepare the database server. [postgres-init.sh](../infrastructure/docker/postgres-init.sh) creates the login `cf_migrator` and
   the database `core_field`, which it owns. On hosted PostgreSQL, run its two statements by hand as the administrator.
   Whether a certain provider allows them, and the three extensions, is not known yet.
4. Apply the migrations and create the runtime logins, with the settings of the migration job:

   ```sh
   node infrastructure/database/dist/cli.js migrate
   ```

   ```sh
   node infrastructure/database/dist/cli.js provision
   ```

5. Check the result. It has to say "Database checks passed":

   ```sh
   node infrastructure/database/dist/cli.js check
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
