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
import {
  advancePauses,
  DispatchPaused,
} from '../domain/commission/dispatch-control.js';

import {
  type DispatchRow,
  type Failure,
  recordInterruption,
  recordContestedSource,
  completeDispatch,
  dispatchFailure,
  failDispatch,
  verifyCommission,
} from '../domain/commission/dispatch-recovery.js';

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

    // Skip in-flight rows held by healthy workers. A stale lease consumes the
    // original claim and cannot mint a second UTC recovery window.
    await this.database.runTransaction(async (tx) => {
      await advancePauses(tx);
      const stale = await tx.execute<DispatchRow>(sql`
        SELECT d.* FROM transaction_commission_dispatch d
        JOIN transactions t ON t.id=d.transaction_id WHERE d.status='PROCESSING'
          AND (NOT d.claim_unstarted OR NOT EXISTS (SELECT FROM commission_dispatch_control c WHERE c.market_id=t.market_id
            AND c.event_type=d.event_type AND c.phase<>'RUNNING'))
          AND locked_at < now() - interval '${sql.raw(String(STALE_LOCK_MINUTES))} minutes'
        ORDER BY locked_at,d.id LIMIT ${BATCH_SIZE} FOR UPDATE OF d SKIP LOCKED
      `);
      for (const row of stale.rows)
        await this.recordFailure(tx, row, {
          reason: 'DISPATCH_LEASE_EXPIRED',
          transient: true,
          expired: true,
        });
    });

    // Claim next batch using UPDATE … RETURNING with FOR UPDATE SKIP LOCKED
    const result = await db.execute<DispatchRow>(sql`
      UPDATE transaction_commission_dispatch
      SET status = 'PROCESSING',
          claim_unstarted = true,
          locked_at = now(),
          locked_by = ${lease},
          attempts = attempts + 1
      WHERE id IN (
        SELECT d.id FROM transaction_commission_dispatch d
        JOIN transactions t ON t.id = d.transaction_id
        WHERE d.status = 'PENDING' AND d.attempts < d.max_attempts
          AND t.status NOT IN ('REFUND_REQUESTED', 'REVERSAL_REQUESTED')
          AND d.available_at <= now()
          AND commission_dispatch_admit(t.market_id,d.event_type)
        ORDER BY d.available_at, d.id
        LIMIT ${BATCH_SIZE}
        FOR UPDATE OF d SKIP LOCKED
      )
      RETURNING id, transaction_id, event_type, status, attempts, max_attempts, last_error, recovery_at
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
    // A timeout while waiting for the source lock leaves its status unknown.
    // Recheck under lock unless we already observed a terminal correction.
    let interruptedPosting = true;
    try {
      // Durable boundary: only a lease which has never started can be returned
      // by the drain. An interrupted attempt still follows A2 lease recovery.
      const started = await this.database.db.execute(sql`
        UPDATE transaction_commission_dispatch d SET claim_unstarted=false FROM transactions t
        WHERE d.id=${row.id} AND d.status='PROCESSING' AND d.locked_by=${lease}
          AND t.id=d.transaction_id AND commission_dispatch_admit(t.market_id,d.event_type)
      `);
      if (!started.rowCount) return false;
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
        interruptedPosting = status === 'CONFIRMED';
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
        let outcome: string;
        if (status === 'REFUNDED' || status === 'REVERSED') {
          outcome = await this.correctionOutcome(tx, row, member, status);
        } else {
          const owner = member
            ? this.memberConsumption
            : this.merchantRecruitment;
          const result = await owner.processWithinTransaction(
            tx,
            row.transaction_id,
          );
          outcome = await verifyCommission(
            tx,
            row.transaction_id,
            member,
            result.processingId,
          );
        }
        await completeDispatch(tx, row, outcome);
        return true;
      });
    } catch (error) {
      if (error instanceof DispatchPaused) {
        await this.database.db.execute(sql`
          UPDATE transaction_commission_dispatch SET status='PENDING',attempts=attempts-1,
            locked_at=NULL, locked_by=NULL WHERE id=${row.id} AND status='PROCESSING' AND locked_by=${lease}
        `);
        return false;
      }
      const failure = dispatchFailure(error);
      this.logger.error(`Dispatch ${row.id} failed: ${failure.reason}`);
      await this.database.runTransaction(async (tx) => {
        const locked = await tx.execute<DispatchRow>(sql`
          SELECT * FROM transaction_commission_dispatch
          WHERE id=${row.id} AND status='PROCESSING' AND locked_by=${lease} FOR UPDATE
        `);
        if (locked.rows[0])
          await this.recordFailure(
            tx,
            locked.rows[0],
            failure,
            interruptedPosting,
          );
      });
      return false;
    }
  }

  // Lock the source after the event on both lease loss and failure. A
  // correction or a legacy posting may have committed during the interruption.
  private async recordFailure(
    tx: DatabaseTransaction,
    row: DispatchRow,
    failure: Failure,
    interruptedPosting = false,
  ) {
    if (!failure.expired && !interruptedPosting)
      return failDispatch(tx, row, failure);
    const lockInterrupted = ['SQLSTATE_55P03', 'SQLSTATE_57014'].includes(
      failure.reason,
    );
    const source = await tx.execute<{ status: string }>(sql`
      SELECT status FROM transactions WHERE id=${row.transaction_id}
      FOR UPDATE ${failure.expired || lockInterrupted ? sql`SKIP LOCKED` : sql``}
    `);
    const status = source.rows[0]?.status;
    if (!status && failure.expired) return;
    if (!status && lockInterrupted)
      return recordContestedSource(tx, row, failure.reason);
    if (status === 'REFUND_REQUESTED' || status === 'REVERSAL_REQUESTED') {
      return recordInterruption(tx, row, failure.reason, true);
    }
    const member = row.event_type === 'MEMBER_CONSUMPTION';
    if (!member && row.event_type !== 'MERCHANT_RECRUITMENT')
      return failDispatch(tx, row, failure);
    let outcome: string | undefined;
    try {
      if (status === 'REFUNDED' || status === 'REVERSED') {
        outcome = await this.correctionOutcome(tx, row, member, status);
      } else if (status === 'CONFIRMED' && failure.expired) {
        const processing = await this.priorProcessing(tx, row, member);
        if (processing)
          outcome = await verifyCommission(
            tx,
            row.transaction_id,
            member,
            processing,
          );
      }
    } catch (error) {
      if (
        !(error instanceof Error) ||
        ![
          'COMMISSION_LEDGER_MISMATCH',
          'COMMISSION_CORRECTION_MISMATCH',
        ].includes(error.message)
      )
        throw error;
      return failDispatch(tx, row, { reason: error.message, transient: false });
    }
    if (!outcome) return failDispatch(tx, row, failure);
    await recordInterruption(tx, row, failure.reason, false);
    await completeDispatch(tx, { ...row, last_error: failure.reason }, outcome);
  }

  private async priorProcessing(
    tx: DatabaseTransaction,
    row: DispatchRow,
    member: boolean,
  ) {
    const processing = await tx.execute<{ id: string }>(sql`
      SELECT id FROM commission_processing WHERE source_reference=${row.transaction_id}
        AND source_type=${member ? 'MEMBER_CONSUMPTION' : 'MERCHANT_TRANSACTION'}
    `);
    if (processing.rows.length > 1)
      throw new Error('COMMISSION_LEDGER_MISMATCH');
    return processing.rows[0]?.id;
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
      SELECT count(*)::int AS originals, bool_and((
        SELECT count(*)=1 AND bool_and((
          r.entry_type=${status === 'REFUNDED' ? 'REFUND_COMPENSATION' : 'REVERSAL_COMPENSATION'}
          AND r.source_reference=original.source_reference AND r.source_type=original.source_type
          AND r.beneficiary_id=original.beneficiary_id AND r.generation=original.generation
          AND r.currency=original.currency AND r.market=original.market
          AND r.posting_status='EARNED' AND original.posting_status='EARNED'
          AND r.amount=-original.amount AND r.rate_version_id IS NOT DISTINCT FROM original.rate_version_id
          AND r.rate_snapshot IS NOT DISTINCT FROM original.rate_snapshot
          AND r.calculation_basis IS NOT DISTINCT FROM original.calculation_basis
          AND EXISTS (SELECT FROM correction_executions e WHERE e.transaction_id=${row.transaction_id}
            AND e.id::text=r.audit_linkage)) IS TRUE)
        FROM commission_ledger r WHERE r.reversal_linkage=original.id
      )) AS balanced
      FROM commission_ledger original
      WHERE original.source_reference = ${row.transaction_id} AND original.entry_type IN ${entryTypes}
    `);
    const totals = result.rows[0]!;
    const processing = await this.priorProcessing(tx, row, member);
    if (processing) {
      await verifyCommission(tx, row.transaction_id, member, processing, true);
    } else if (totals.originals) {
      throw new Error('COMMISSION_CORRECTION_MISMATCH');
    }
    if (totals.originals === 0) return 'SKIPPED_NO_ORIGINAL_COMMISSION';
    if (totals.balanced) return 'ORIGINAL_COMMISSION_COMPENSATED';
    throw new Error('COMMISSION_CORRECTION_MISMATCH');
  }
}
