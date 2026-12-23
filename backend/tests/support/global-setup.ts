import { migrate, provisionLogins } from '@core-field/database';
import pg from 'pg';
import type { TestProject } from 'vitest/node';

export interface TestDatabase {
  migratorUrl: string;
  apiUrl: string;
  workerUrl: string;
  aiUrl: string;
  adminUrl: string;
}

declare module 'vitest' {
  export interface ProvidedContext {
    database: TestDatabase;
    redisUrl: string;
  }
}

/** Throwaway credentials for a throwaway server. */
const PASSWORDS = {
  migrator: 'test-migrator-password',
  api: 'test-api-password',
  worker: 'test-worker-password',
  ai: 'test-ai-login-password',
};

export default async function setup(project: TestProject) {
  const adminUrl =
    process.env['TEST_ADMIN_DATABASE_URL'] ?? 'postgres://postgres:postgres@127.0.0.1:55433/postgres';
  const redisUrl = process.env['TEST_REDIS_URL'] ?? 'redis://127.0.0.1:56379/15';
  const name = `cf_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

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
    await admin.query(
      `CREATE ROLE cf_migrator LOGIN CREATEROLE NOSUPERUSER NOBYPASSRLS PASSWORD '${PASSWORDS.migrator}'`,
    );
  }
  await admin.query(`CREATE DATABASE ${name} OWNER cf_migrator`);

  const migratorUrl = urlFor('cf_migrator', PASSWORDS.migrator);
  await migrate(migratorUrl);
  const migrator = new pg.Client({ connectionString: migratorUrl });
  await migrator.connect();
  await provisionLogins(migrator, { apiPassword: PASSWORDS.api, workerPassword: PASSWORDS.worker, aiPassword: PASSWORDS.ai });
  await migrator.end();

  const superuser = new URL(adminUrl);
  superuser.pathname = `/${name}`;
  project.provide('database', {
    migratorUrl,
    apiUrl: urlFor('cf_api_login', PASSWORDS.api),
    workerUrl: urlFor('cf_worker_login', PASSWORDS.worker),
    aiUrl: urlFor('cf_ai_login', PASSWORDS.ai),
    adminUrl: superuser.toString(),
  });
  project.provide('redisUrl', redisUrl);

  return async () => {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
  };
}
