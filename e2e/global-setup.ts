/**
 * Starts the whole product for one run: a throwaway database, the built API and worker, a mail
 * sink and the built web apps. It needs the test PostgreSQL, Redis and object storage:
 *   docker compose --profile test up -d postgres-test storage-test redis
 * It never touches the development database.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { migrate, provisionLogins } from '../backend/database/dist/index.js';
import pg from 'pg';
import { API_PORT, MAIL_DIR, SMTP_PORT, WEB_PORT } from './support/env.js';
import { OUTSIDE_ENV, startOutside } from './support/outside.js';
import { startMailSink } from './support/smtp.js';

/** Throwaway credentials for a throwaway server, the same as the integration tests use. */
const PASSWORDS = { migrator: 'test-migrator-password', api: 'test-api-password', worker: 'test-worker-password', ai: 'test-ai-login-password' };

async function reachable(url: string, child: ChildProcess): Promise<void> {
  for (let attempt = 0; attempt < 120; attempt++) {
    if (child.exitCode !== null) throw new Error(`the process serving ${url} stopped`);
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`nothing answered at ${url}`);
}

export default async function setup() {
  const adminUrl = process.env['TEST_ADMIN_DATABASE_URL'] ?? 'postgres://postgres:postgres@127.0.0.1:55433/postgres';
  const name = `cf_e2e_${Date.now()}`;
  const urlFor = (user: string, password: string) => {
    const url = new URL(adminUrl);
    url.username = user;
    url.password = password;
    url.pathname = `/${name}`;
    return url.toString();
  };

  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  const exists = await admin.query(`SELECT 1 FROM pg_roles WHERE rolname = 'cf_migrator'`);
  if (!exists.rowCount) {
    await admin.query(`CREATE ROLE cf_migrator LOGIN CREATEROLE NOSUPERUSER NOBYPASSRLS PASSWORD '${PASSWORDS.migrator}'`);
  }
  await admin.query(`CREATE DATABASE ${name} OWNER cf_migrator`);
  const migratorUrl = urlFor('cf_migrator', PASSWORDS.migrator);
  await migrate(migratorUrl);
  const migrator = new pg.Client({ connectionString: migratorUrl });
  await migrator.connect();
  await provisionLogins(migrator, { apiPassword: PASSWORDS.api, workerPassword: PASSWORDS.worker, aiPassword: PASSWORDS.ai });
  await migrator.end();

  rmSync(MAIL_DIR, { recursive: true, force: true });
  mkdirSync(MAIL_DIR, { recursive: true });
  const sink = await startMailSink(SMTP_PORT, MAIL_DIR);
  const outside = await startOutside();

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'test',
    PORT: String(API_PORT),
    REDIS_URL: process.env['TEST_REDIS_URL'] ?? 'redis://127.0.0.1:56379/15',
    QUEUE_PREFIX: name,
    BASE_DOMAIN: 'localhost',
    PUBLIC_SCHEME: 'http',
    PUBLIC_PORT: String(WEB_PORT),
    COOKIE_SECURE: 'false',
    STAFF_JWT_SECRET: 'test-only-staff-signing-secret-0123456789',
    PORTAL_JWT_SECRET: 'test-only-portal-signing-secret-987654321',
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: String(SMTP_PORT),
    MAIL_FROM: 'no-reply@cf.test',
    OUTBOX_POLL_MS: '200',
    S3_ENDPOINT: process.env['TEST_S3_ENDPOINT'] ?? 'http://127.0.0.1:58333',
    S3_BUCKET: 'core-field-test',
    S3_ACCESS_KEY: 'core-field-test',
    S3_SECRET_KEY: 'test-only-storage-secret',
    ...OUTSIDE_ENV,
  };
  // For e2e/support/erasure.ts, which moves time on. The tests run in processes that inherit these.
  Object.assign(process.env, { E2E_ADMIN_URL: Object.assign(new URL(adminUrl), { pathname: `/${name}` }).toString(), E2E_REDIS_URL: env['REDIS_URL'], E2E_QUEUE_PREFIX: name });
  const node = (script: string, args: string[], cwd: string, extra: NodeJS.ProcessEnv) =>
    spawn(process.execPath, [script, ...args], { cwd, env: { ...env, ...extra }, stdio: ['ignore', 'ignore', 'inherit'] });

  const root = process.cwd();
  const children = [
    node('backend/api/dist/main.js', [], root, { DATABASE_URL: urlFor('cf_api_login', PASSWORDS.api) }),
    node('backend/api/dist/worker.js', [], root, {
      DATABASE_URL: urlFor('cf_worker_login', PASSWORDS.worker), AI_DATABASE_URL: urlFor('cf_ai_login', PASSWORDS.ai),
    }),
    node(path.join(root, 'frontend/node_modules/vite/bin/vite.js'), ['preview', '--config', path.join(root, 'frontend/vite.preview.config.ts'), '--port', String(WEB_PORT), '--strictPort'],
      path.join(root, 'frontend/admin-web'), { API_PROXY_TARGET: `http://127.0.0.1:${API_PORT}` }),
  ];

  const stop = async () => {
    await Promise.all(children.map((child) => new Promise<void>((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', () => resolve());
      child.kill();
    })));
    await new Promise((resolve) => sink.close(resolve));
    outside.closeAllConnections();
    await new Promise((resolve) => outside.close(resolve));
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
  };

  try {
    await reachable(`http://127.0.0.1:${API_PORT}/health/ready`, children[0]!);
    await reachable(`http://localhost:${WEB_PORT}/`, children[2]!);
  } catch (error) {
    await stop();
    throw error;
  }
  return stop;
}
