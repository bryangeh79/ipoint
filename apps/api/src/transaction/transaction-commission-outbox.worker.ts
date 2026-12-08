/**
 * Durable Transaction Commission Outbox Worker
 *
 * Claims PENDING dispatch events and processes them through the
 * commission engine. Multi-worker safe via FOR UPDATE SKIP LOCKED
 * without session-level advisory locks. Bounded retry with stale
 * lock recovery.
 *
 * Exposes `processBatchOnce()` for deterministic test invocation.
 *
 * @packageDocumentation
 */

import { randomUUID } from 'node:crypto';
import { Injectable, Inject, Logger, OnModuleInit } from '@nestjs/common';
import {
  DatabaseService,
  type DatabaseTransaction,
} from '../database/database.service.js';
import { ConfigService } from '../config/config.service.js';
import { MemberConsumptionCommissionService } from '../domain/commission/member-consumption.service.js';
import { MerchantRecruitmentCommissionService } from '../domain/commission/merchant-recruitment.service.js';
import { sql } from 'drizzle-orm';

interface DispatchRow extends Record<string, unknown> {
  id: string;
  transaction_id: string;
  event_type: string;
  status: string;
  attempts: number;
  max_attempts: number;
  last_error: string | null;
}

const BATCH_SIZE = 10;
const STALE_LOCK_MINUTES = 5;

@Injectable()
export class TransactionCommissionOutboxWorker implements OnModuleInit {
  private readonly logger = new Logger(TransactionCommissionOutboxWorker.name);
  private running = false;

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(MemberConsumptionCommissionService)
    private readonly memberConsumption: MemberConsumptionCommissionService,
    @Inject(MerchantRecruitmentCommissionService)
    private readonly merchantRecruitment: MerchantRecruitmentCommissionService,
  ) {}

  /** Automatically start the worker on module init. */
  onModuleInit(): void {
    this.start();
  }

  /** Start the worker loop (non-blocking). */
  start(): void {
    if (this.running) return;
    this.running = true;
    setImmediate(() => this.tick());
  }

  stop(): void {
    this.running = false;
  }

  // ─────────────────────────────────────────────────────────────────
  //  Deterministic entry point for integration tests / admin ops
  // ─────────────────────────────────────────────────────────────────

  /**
   * Run exactly one batch cycle and return.
   * Designed for integration tests and manual reprocessing.
   */
  async processBatchOnce(): Promise<{ claimed: number; completed: number }> {
    return this.processBatch();
  }

  // ─────────────────────────────────────────────────────────────────
  //  Internal loop
  // ─────────────────────────────────────────────────────────────────

  private async tick(): Promise<void> {
    if (!this.running) return;
    try {
      await this.processBatch();
    } catch (err) {
      this.logger.error(`Outbox worker tick failed: ${(err as Error).message}`);
    }
    if (this.running) {
      const delay = 1000 + Math.random() * 2000;
      setTimeout(() => this.tick(), delay);
    }
  }

  /**
   * Claim and process up to BATCH_SIZE pending dispatch events.
   * Lock-free multi-worker safety via UPDATE … FOR UPDATE SKIP LOCKED.
   * Returns counts for deterministic assertions.
   */
  private async processBatch(): Promise<{
    claimed: number;
    completed: number;
  }> {
    const db = this.database.db;
    const lease = randomUUID();

    // The claim already counted the attempt. A crashed final attempt is visible
    // to operations instead of remaining PROCESSING indefinitely.
    await db.execute(sql`
      UPDATE transaction_commission_dispatch
      SET status = CASE WHEN attempts >= max_attempts THEN 'FAILED' ELSE 'PENDING' END,
          last_error = 'Dispatch worker lease expired',
          locked_at = NULL, locked_by = NULL
      WHERE status = 'PROCESSING'
        AND locked_at < now() - interval '${sql.raw(String(STALE_LOCK_MINUTES))} minutes'
    `);

    // Claim next batch using UPDATE … RETURNING with FOR UPDATE SKIP LOCKED
    const result = await db.execute<DispatchRow>(sql`
      UPDATE transaction_commission_dispatch
      SET status = 'PROCESSING',
          locked_at = now(),
          locked_by = ${lease},
          attempts = attempts + 1,
          last_error = NULL
      WHERE id IN (
        SELECT d.id FROM transaction_commission_dispatch d
        JOIN transactions t ON t.id = d.transaction_id
        WHERE d.status = 'PENDING' AND d.attempts < d.max_attempts
          AND t.status NOT IN ('REFUND_REQUESTED', 'REVERSAL_REQUESTED')
          AND d.available_at <= now()
        ORDER BY d.available_at, d.id
        LIMIT ${BATCH_SIZE}
        FOR UPDATE OF d SKIP LOCKED
      )
      RETURNING id, transaction_id, event_type, status, attempts, max_attempts, last_error
    `);

    const rows: DispatchRow[] = result.rows ?? [];
    let completed = 0;

    for (const row of rows) {
      const ok = await this.processEvent(row, lease);
      if (ok) completed++;
    }

    return { claimed: rows.length, completed };
  }

  /**
   * Process a single dispatch event and update its status.
   * Returns true if the event reached COMPLETED, false otherwise.
   */
  private async processEvent(
    row: DispatchRow,
    lease: string,
  ): Promise<boolean> {
    try {
      return await this.database.runTransaction(async (tx) => {
        const owned = await tx.execute(sql`
          SELECT id FROM transaction_commission_dispatch
          WHERE id = ${row.id} AND status = 'PROCESSING' AND locked_by = ${lease}
          FOR UPDATE
        `);
        if (!owned.rowCount) return false;

        // Correction requests and execution lock this same transaction row.
        const source = await tx.execute<{ status: string }>(sql`
          SELECT status FROM transactions WHERE id = ${row.transaction_id} FOR UPDATE
        `);
        const status = source.rows[0]?.status;
        if (status === 'REFUND_REQUESTED' || status === 'REVERSAL_REQUESTED') {
          await tx.execute(sql`
            UPDATE transaction_commission_dispatch SET status = 'PENDING',
              attempts = attempts - 1, locked_at = NULL, locked_by = NULL
            WHERE id = ${row.id}
          `);
          return false;
        }

        const member = row.event_type === 'MEMBER_CONSUMPTION';
        if (!member && row.event_type !== 'MERCHANT_RECRUITMENT') {
          throw new Error('Unknown event type: ' + row.event_type);
        }
        let completionReason: string | null = null;
        if (status === 'REFUNDED' || status === 'REVERSED') {
          completionReason = await this.correctionOutcome(
            tx,
            row,
            member,
            status,
          );
        } else if (member) {
          await this.memberConsumption.processWithinTransaction(
            tx,
            row.transaction_id,
          );
        } else {
          await this.merchantRecruitment.processWithinTransaction(
            tx,
            row.transaction_id,
          );
        }
        await tx.execute(sql`
          UPDATE transaction_commission_dispatch SET status = 'COMPLETED', completed_at = now(),
            completion_reason = ${completionReason}, locked_at = NULL, locked_by = NULL
          WHERE id = ${row.id}
        `);
        return true;
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Commission dispatch failed';
      this.logger.error(`Dispatch ${row.id} failed: ${message}`);
      await this.database.db.execute(sql`
        UPDATE transaction_commission_dispatch
        SET status = CASE WHEN attempts >= max_attempts THEN 'FAILED' ELSE 'PENDING' END,
            last_error = ${message}, locked_at = NULL, locked_by = NULL,
            available_at = now() + interval '1 minute' * attempts
        WHERE id = ${row.id} AND status = 'PROCESSING' AND locked_by = ${lease}
      `);
      return false;
    }
  }

  private async correctionOutcome(
    tx: DatabaseTransaction,
    row: DispatchRow,
    member: boolean,
    status: string,
  ): Promise<string> {
    const entryTypes = member
      ? sql`('MEMBER_CONSUMPTION_G1_EARN', 'MEMBER_CONSUMPTION_G2_EARN')`
      : sql`('MERCHANT_RECRUITMENT_EARN')`;
    const result = await tx.execute<{
      originals: number;
      balanced: boolean | null;
    }>(sql`
      SELECT count(*)::int AS originals, bool_and(original.amount + coalesce((
        SELECT sum(offset_entry.amount) FROM commission_ledger offset_entry
        WHERE offset_entry.reversal_linkage = original.id
          AND offset_entry.entry_type = ${status === 'REFUNDED' ? 'REFUND_COMPENSATION' : 'REVERSAL_COMPENSATION'}
      ), 0) = 0) AS balanced
      FROM commission_ledger original
      WHERE original.source_reference = ${row.transaction_id} AND original.entry_type IN ${entryTypes}
    `);
    const totals = result.rows[0]!;
    if (totals.originals === 0) return 'SKIPPED_NO_ORIGINAL_COMMISSION';
    if (totals.balanced) return 'ORIGINAL_COMMISSION_COMPENSATED';
    throw new Error(
      'Corrected transaction has an uncompensated commission entry',
    );
  }
}
