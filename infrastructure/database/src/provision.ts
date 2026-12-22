import type { Client } from 'pg';

export interface LoginPasswords {
  apiPassword: string;
  workerPassword: string;
  /** Left out where the AI worker is not used. Its login is then not created. */
  aiPassword?: string | undefined;
}

/**
 * Creates the runtime LOGIN roles (section 3.3). Passwords come from the environment or a
 * secret manager and are never part of a migration. There is deliberately no login for
 * cf_provisioner (ADR-016).
 */
export async function provisionLogins(client: Client, passwords: LoginPasswords): Promise<void> {
  const logins = [
    { login: 'cf_api_login', group: 'cf_api', password: passwords.apiPassword },
    { login: 'cf_worker_login', group: 'cf_worker', password: passwords.workerPassword },
    ...(passwords.aiPassword ? [{ login: 'cf_ai_login', group: 'cf_ai', password: passwords.aiPassword }] : []),
  ];

  for (const { login, group, password } of logins) {
    if (password.length < 8) throw new Error(`password for ${login} is too short`);
    const { rowCount } = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [login]);
    const secret = client.escapeLiteral(password);
    if (rowCount === 0) {
      await client.query(
        `CREATE ROLE ${login} LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD ${secret}`,
      );
    } else {
      await client.query(`ALTER ROLE ${login} PASSWORD ${secret}`);
    }
    const member = await client.query<{ member: boolean }>(
      `SELECT pg_has_role($1, $2, 'MEMBER') AS member`,
      [login, group],
    );
    if (!member.rows[0]?.member) await client.query(`GRANT ${group} TO ${login}`);
  }

  const { rows } = await client.query<{ name: string }>('SELECT current_database() AS name');
  const database = client.escapeIdentifier(rows[0]!.name);
  await client.query(`REVOKE ALL ON DATABASE ${database} FROM PUBLIC`);
  await client.query(`GRANT CONNECT ON DATABASE ${database} TO cf_api, cf_ai, cf_worker`);
}
