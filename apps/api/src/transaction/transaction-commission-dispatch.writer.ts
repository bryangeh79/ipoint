/**
 * Transaction Commission Dispatch Writer
 *
 * Writes dispatch events to the outbox table inside the same database
 * transaction as the CONFIRMED transaction commit. The outbox worker
 * picks up PENDING events and processes them through the commission engine.
 *
 * @packageDocumentation
 */

import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { DatabaseTransaction } from '../database/database.service.js';

const DISPATCH_EVENT_TYPES = [
  'MEMBER_CONSUMPTION',
  'MERCHANT_RECRUITMENT',
] as const;

export type DispatchEventType = (typeof DISPATCH_EVENT_TYPES)[number];

/**
 * Accepts any Drizzle DB or transaction object that supports execute().
 */
type Queryable = Pick<DatabaseTransaction, 'execute'>;

@Injectable()
export class TransactionCommissionDispatchWriter {
  /**
   * Write dispatch events for a confirmed transaction.
   * Call this inside the same database transaction as the CONFIRMED commit.
   * ON CONFLICT DO NOTHING ensures idempotency for replays.
   */
  async writeDispatches(
    db: Queryable,
    transactionId: string,
    eventTypes?: DispatchEventType[],
  ): Promise<void> {
    const types = eventTypes ?? DISPATCH_EVENT_TYPES;

    if (!types.length) return;
    const rows = types.map(
      (eventType) =>
        sql`(${transactionId}::uuid, ${eventType}, 'PENDING', now())`,
    );
    await db.execute(sql`
      INSERT INTO transaction_commission_dispatch
        (transaction_id, event_type, status, available_at)
      VALUES ${sql.join(rows, sql`, `)}
      ON CONFLICT (transaction_id, event_type) DO NOTHING
    `);
  }
}
