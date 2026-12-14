import type { Database } from '@ipoint/database';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import {
  ADVISORY_LOCK_NAMESPACE,
  JOB_TYPE_DAILY_REWARD_ACCRUAL,
  type ProcessDailyAccrualsParams,
} from './job.types.js';

// One physical session owns both the market lock and every batch transaction.
// Losing it rolls back the open batch and prevents a stale worker from writing.
export async function withSettlementSession<T>(
  pool: Pool,
  { marketId, localBusinessDate }: ProcessDailyAccrualsParams,
  run: (transaction: Database['transaction']) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  // A checked-out client no longer has the pool's idle error listener.
  let disconnected: Error | undefined;
  const onDisconnect = (error: Error) => {
    disconnected = error;
  };
  client.on('error', onDisconnect);
  try {
    await client.query(
      'SELECT pg_advisory_lock(hashtextextended($1::uuid::text, $2::bigint))',
      [marketId, ADVISORY_LOCK_NAMESPACE],
    );
    // Legacy purchases can still have a null day pointer. Do not let a
    // later job bind them to tomorrow while today's worker is recovering.
    const older = await client.query(
      `SELECT 1 FROM daily_job_runs WHERE market_id=$1 AND job_type=$2
         AND status='RUNNING' AND local_business_date<$3::date LIMIT 1`,
      [marketId, JOB_TYPE_DAILY_REWARD_ACCRUAL, localBusinessDate],
    );
    if (older.rowCount)
      throw new Error('An earlier daily settlement must resume first.');
    const db = drizzle<Database['_']['fullSchema'], typeof client>(client);
    const result = await run(db.transaction.bind(db));
    if (disconnected) throw disconnected;
    return result;
  } finally {
    // Never return a session-level advisory lock to the shared pool, even
    // after a failed statement or a lost commit acknowledgement.
    client.release(true);
    client.off('error', onDisconnect);
  }
}
