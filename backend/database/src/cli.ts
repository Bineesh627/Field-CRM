import { Client } from 'pg';
import { runAllChecks } from './checks.js';
import { migrate } from './migrate.js';
import { provisionLogins } from './provision.js';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

async function withClient<T>(url: string, work: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

async function main(command: string | undefined): Promise<void> {
  const url = required('MIGRATION_DATABASE_URL');
  if (command === 'migrate') {
    const applied = await migrate(url, (message) => console.log(message));
    console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'No pending migrations');
  } else if (command === 'provision') {
    await withClient(url, (client) =>
      provisionLogins(client, {
        apiPassword: required('API_DB_PASSWORD'),
        workerPassword: required('WORKER_DB_PASSWORD'),
        aiPassword: process.env['AI_DB_PASSWORD'] || undefined,
      }),
    );
    console.log('Runtime logins provisioned');
  } else if (command === 'check') {
    const violations = await withClient(url, runAllChecks);
    if (violations.length) throw new Error(`Database checks failed:\n- ${violations.join('\n- ')}`);
    console.log('Database checks passed');
  } else {
    throw new Error('Usage: cli.js migrate | provision | check');
  }
}

main(process.argv[2]).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
