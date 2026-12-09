import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { ConfigService } from '../../../apps/api/src/config/config.service.js';
import { DatabaseService } from '../../../apps/api/src/database/database.service.js';
import { CompensationService } from '../../../apps/api/src/domain/commission/compensation.service.js';
import { AuditService } from '../../../apps/api/src/platform-access/audit.service.js';
import { TransactionCorrectionService } from '../../../apps/api/src/transaction/transaction-correction.service.js';

async function main() {
  const origin = new URL(process.env.DATABASE_URL ?? '');
  const number = process.argv[2] ?? '';
  if (
    process.env.NODE_ENV !== 'test' ||
    !['127.0.0.1', 'localhost'].includes(origin.hostname) ||
    !/^\/ipoint_p8s8_multicash_[a-z0-9_]+$/.test(origin.pathname) ||
    !/^[1-9][0-9]{0,29}$/.test(number)
  ) {
    throw new Error(
      'The refund fixture requires a dedicated local multi-cash test database and transaction number.',
    );
  }
  const database = new DatabaseService(new ConfigService());
  try {
    const result = await database.pool.query<{ id: string }>(
      `SELECT r.id FROM correction_requests r
         JOIN transactions t ON t.id = r.transaction_id
         JOIN merchant_branches b ON b.id = t.merchant_branch_id
        WHERE t.transaction_number = $1::bigint AND t.status = 'REFUND_REQUESTED'
          AND b.name = 'UAT Browser Coffee' AND t.transaction_note = 'MC-02'
          AND r.status = 'REQUESTED' AND r.request_type = 'REFUND'
          AND r.reason_note = 'MULTICASH-02'`,
      [number],
    );
    if (result.rows.length !== 1)
      throw new Error('Expected exactly one synthetic refund request.');
    const owner = new TransactionCorrectionService(
      database,
      new AuditService(database),
      new CompensationService(database),
    );
    const key = randomUUID();
    const first = await owner.executeCorrection(result.rows[0]!.id, key);
    const replay = await owner.executeCorrection(result.rows[0]!.id, key);
    if (first.status !== 'REFUNDED' || !isDeepStrictEqual(first, replay)) {
      throw new Error(
        'Synthetic refund execution or replay did not return the expected final status.',
      );
    }
    process.stdout.write('REFUNDED and replay matched');
  } finally {
    await database.pool.end();
  }
}

void main().catch(() => {
  console.error('Synthetic refund execution failed');
  process.exitCode = 1;
});
