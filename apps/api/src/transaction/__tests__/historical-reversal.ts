/**
 * Records a reversal request as merchants could before reversals were closed
 * (D-094), so tests can still execute, read and reconcile that history.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseService } from '../../database/database.service.js';

export async function recordHistoricalReversal(
  pool: DatabaseService['pool'],
  transactionNumber: string,
): Promise<string> {
  const hash = createHash('sha256').update(randomUUID()).digest('hex');
  const { rows } = await pool.query<{ id: string }>(
    `WITH sale AS (
       UPDATE transactions SET status = 'REVERSAL_REQUESTED'
        WHERE transaction_number = $1::bigint RETURNING *
     )
     INSERT INTO correction_requests (transaction_id, merchant_branch_id, market_id,
       request_type, reason_code, requested_by_account_id, key_hash, payload_hash, response)
     SELECT sale.id, sale.merchant_branch_id, sale.market_id, 'REVERSAL',
            'CUSTOMER_REQUEST', merchant.account_id, $2, $2, '{}'
       FROM sale
       JOIN merchant_branches branch ON branch.id = sale.merchant_branch_id
       JOIN merchant_groups merchant ON merchant.id = branch.merchant_group_id
     RETURNING id`,
    [transactionNumber, hash],
  );
  if (!rows[0]) throw new Error('The reversal request was not recorded.');
  return rows[0].id;
}
