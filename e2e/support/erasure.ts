/** Lets the seven days of an erasure pass, and has the running worker carry it out. */
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import pg from 'pg';

export async function sevenDaysLater(customerId: string): Promise<void> {
  const db = new pg.Client({ connectionString: process.env['E2E_ADMIN_URL'] });
  await db.connect();
  await db.query('BEGIN');
  await db.query('SET LOCAL session_replication_role = replica');
  const moved = await db.query(`UPDATE erasure_requests SET erase_after = now() WHERE customer_id = $1 AND status = 'waiting'`, [customerId]);
  await db.query('COMMIT');
  await db.end();
  if (moved.rowCount !== 1) throw new Error('no erasure is waiting for this customer');
  const connection = new Redis(process.env['E2E_REDIS_URL']!, { maxRetriesPerRequest: null });
  const queue = new Queue('background', { connection, prefix: process.env['E2E_QUEUE_PREFIX']! });
  await queue.add('erasures', {});
  await queue.close();
  await connection.quit();
}
