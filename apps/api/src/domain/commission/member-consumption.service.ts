/**
 * Member Consumption Commission Calculation Service
 *
 * Implements the Member Consumption commission logic as specified in
 * P5-S0 Sections 7, 8, 9.2, 14, and 16.
 *
 * ## Key Rules
 * - G1 and G2 use the recognized fee and their source-time rate versions

 * - Fee snapshot from Phase 4 Transaction at CONFIRMED time
 * - Each generation independently evaluated for ACTIVE status
 * - No compression (G1 inactive doesn't block G2)
 * - No beneficiary substitution
 * - Decimal-only arithmetic (no float)
 * - HALF_UP rounding at posting scale (2dp)
 * - Independent line rounding per entry
 * - Zero-rounded → skip (no ledger entry)
 * - Per-market isolation
 *
 * @packageDocumentation
 */

import { activeAgentAt, referralChainAt } from './commission-source.js';
import {
  findSourceRate,
  calculateCommission,
  type SourceRate,
} from './commission-rate.js';
import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { Inject, Injectable } from '@nestjs/common';
import {
  DatabaseService,
  type DatabaseTransaction,
} from '../../database/database.service.js';
import {
  commissionProcessing,
  commissionLedger,
  commissionStatusEvents,
  commissionProcessingResults,
  transactions,
  transactionServiceFees,
  markets,
} from '@ipoint/database';

/* ------------------------------------------------------------------ */
/*  Constants                                                         */
/* ------------------------------------------------------------------ */

/** The posting scale (2dp for MYR/SGD). */
const POSTING_SCALE = 2;

/** The calculation scale (10dp). */
const CALCULATION_SCALE = 10;

/** Rounding mode per D-24 frozen. */
const ROUNDING_MODE = 'HALF_UP';

/* ------------------------------------------------------------------ */
/*  Database Type                                                     */
/* ------------------------------------------------------------------ */

/**
 * Queryable database handle — works for both the non-transactional
 * NodePgDatabase and PgTransaction callback types since they share
 * the same query builder interface.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Queryable = any;

/* ------------------------------------------------------------------ */
/*  Commission Result Type                                            */
/* ------------------------------------------------------------------ */

/**
 * Result for a single generation (G1 or G2) of member consumption.
 */
export interface MemberConsumptionGenerationResult {
  generation: number;
  beneficiaryId: string | null;
  beneficiaryActiveAtSource: boolean;
  amount: string | null;
  entryType: 'MEMBER_CONSUMPTION_G1_EARN' | 'MEMBER_CONSUMPTION_G2_EARN' | null;
  outcome:
    | 'CREATED'
    | 'SKIPPED_INELIGIBLE'
    | 'SKIPPED_NO_BENEFICIARY'
    | 'SKIPPED_ZERO_AMOUNT';
  ledgerEntryId: string | null;
  reason: string | null;
}

/**
 * Overall result of processing member consumption commission.
 */
export interface MemberConsumptionCommissionResult {
  transactionId: string;
  memberId: string;
  market: string;
  confirmedAt: string;
  recognizedServiceFee: string;
  processingId: string;
  completionOutcome: 'CREATED' | 'SKIPPED_INELIGIBLE' | 'FAILED';
  generations: MemberConsumptionGenerationResult[];
}

/* ------------------------------------------------------------------ */
/*  Service                                                           */
/* ------------------------------------------------------------------ */

@Injectable()
export class MemberConsumptionCommissionService {
  /** Test-only injection: throw after G1 processing to verify transaction rollback (B-14). */
  static testInjectRollbackAfterG1 = false;

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
  ) {}

  /* ================================================================ */
  /*  PUBLIC API                                                      */
  /* ================================================================ */

  /**
   * Process Member Consumption commission for a confirmed transaction.
   *
   * Called when a transaction reaches CONFIRMED status in the
   * Phase 4 Transaction Engine. Calculates and records commissions
   * for G1 and G2 referrers independently using the recognised
   * service fee snapshot at Confirm time.
   *
   * @param transactionId - The Phase 4 transaction ID
   * @returns Commission processing result
   * @throws Error on precondition failures (transaction not found, etc.)
   */
  async processMemberConsumption(
    transactionId: string,
  ): Promise<MemberConsumptionCommissionResult> {
    return this.database.runTransaction((tx) =>
      this.processWithinTransaction(tx, transactionId),
    );
  }

  async processWithinTransaction(
    db: DatabaseTransaction,
    transactionId: string,
  ): Promise<MemberConsumptionCommissionResult> {
    // ---------------------------------------------------------------
    // 1. Look up transaction and its confirmed service fee
    // ---------------------------------------------------------------
    const txnRows = await db
      .select({
        id: transactions.id,
        memberId: transactions.memberId,
        marketCode: markets.code,
        currency: transactions.currency,
        status: transactions.status,
        confirmedAt: transactions.confirmedAt,
      })
      .from(transactions)
      .innerJoin(markets, eq(markets.id, transactions.marketId))
      .where(eq(transactions.id, transactionId))
      .limit(1)
      .for('update', { of: transactions });

    if (txnRows.length === 0) {
      throw new Error(`Transaction not found: ${transactionId}`);
    }

    const txn = txnRows[0]!;

    if (txn.status !== 'CONFIRMED') {
      throw new Error(
        `Transaction ${transactionId} is not CONFIRMED (current status: ${txn.status}). Commission can only be processed for CONFIRMED transactions.`,
      );
    }

    if (!txn.confirmedAt) {
      throw new Error(
        `Transaction ${transactionId} has no confirmedAt timestamp.`,
      );
    }

    // ---------------------------------------------------------------
    // 2. Look up the recognized service fee
    // ---------------------------------------------------------------
    const feeRows = await db
      .select({
        amount: transactionServiceFees.amount,
      })
      .from(transactionServiceFees)
      .where(eq(transactionServiceFees.transactionId, transactionId))
      .limit(1);

    if (feeRows.length === 0) {
      throw new Error(
        `Service fee not found for transaction: ${transactionId}`,
      );
    }

    const recognizedServiceFee = feeRows[0]!.amount;

    const memberId = txn.memberId;
    const effectiveTime = txn.confirmedAt;
    const effectiveTimeIso = effectiveTime.toISOString();
    const marketCode = txn.marketCode;
    const currency = txn.currency;
    const sourceType = 'MEMBER_CONSUMPTION';
    const sourceReference = transactionId;

    // ---------------------------------------------------------------

    // 5. Build canonical processing key and check idempotency
    // ---------------------------------------------------------------
    const canonicalProcessingKey = `${marketCode}:${sourceType}:${sourceReference}`;

    const existingProcessing = await db
      .select({
        id: commissionProcessing.id,
        status: commissionProcessing.status,
      })
      .from(commissionProcessing)
      .where(
        eq(commissionProcessing.canonicalProcessingKey, canonicalProcessingKey),
      )
      .limit(1);

    if (existingProcessing.length > 0) {
      if (existingProcessing[0]!.status === 'COMPLETED') {
        return this.loadExistingResult(db, transactionId, marketCode);
      }
      if (existingProcessing[0]!.status === 'IN_FLIGHT') {
        throw new Error(
          `Member consumption commission for transaction ${transactionId} is already in progress.`,
        );
      }
    }

    const { g1BeneficiaryId, g2BeneficiaryId } = await referralChainAt(
      db,
      memberId,
      effectiveTime,
    );
    // 6. Look up commission rate versions
    // ---------------------------------------------------------------
    const g1RateVersion = await findSourceRate(
      db,
      'MEMBER_CONSUMPTION',
      1,
      marketCode,
      effectiveTime,
    );
    const g2RateVersion = await findSourceRate(
      db,
      'MEMBER_CONSUMPTION',
      2,
      marketCode,
      effectiveTime,
    );

    // ---------------------------------------------------------------
    // 7. Compute and record commissions (within a transaction)
    // ---------------------------------------------------------------
    const now = new Date();
    const processingId = randomUUID();
    const requestHash = sql<string>`encode(sha256(${canonicalProcessingKey}::bytea), 'hex')`;

    const generations: MemberConsumptionGenerationResult[] = [];

    await db.transaction(async (tx: Queryable) => {
      // 7a. Create commission_processing record
      await tx.insert(commissionProcessing).values({
        id: processingId,
        canonicalProcessingKey,
        sourceType: 'MEMBER_CONSUMPTION',
        sourceReference: transactionId,
        requestHash,
        status: 'IN_FLIGHT',
        completionOutcome: null,
        createdAt: now,
        completedAt: null,
      });

      // 7b. Process G1
      const g1Result = await this.processGeneration(tx, {
        generation: 1,
        beneficiaryId: g1BeneficiaryId,
        market: marketCode,
        currency,
        effectiveTime: effectiveTime,
        recognizedServiceFee,
        rateVersion: g1RateVersion,
        processingId,
        sourceReference: transactionId,
        sourceType,
        memberId,
        now,
        entryType: 'MEMBER_CONSUMPTION_G1_EARN' as const,
      });
      generations.push(g1Result);

      // Test injection: rollback after G1 (B-14)
      if (MemberConsumptionCommissionService.testInjectRollbackAfterG1) {
        throw new Error(
          'TEST_ROLLBACK_INJECTION: Simulated failure after G1 processing to verify transaction rollback.',
        );
      }

      // 7c. Process G2
      const g2Result = await this.processGeneration(tx, {
        generation: 2,
        beneficiaryId: g2BeneficiaryId,
        market: marketCode,
        currency,
        effectiveTime: effectiveTime,
        recognizedServiceFee,
        rateVersion: g2RateVersion,
        processingId,
        sourceReference: transactionId,
        sourceType,
        memberId,
        now,
        entryType: 'MEMBER_CONSUMPTION_G2_EARN' as const,
      });
      generations.push(g2Result);

      // 7d. Determine overall outcome with accurate aggregation
      // Priority: CREATED > SKIPPED_ZERO_AMOUNT > SKIPPED_NO_BENEFICIARY > SKIPPED_INELIGIBLE
      const outcomes = generations.map((g) => g.outcome);
      let completionOutcome: string;
      if (outcomes.includes('CREATED')) {
        completionOutcome = 'CREATED';
      } else if (outcomes.some((o) => o === 'SKIPPED_ZERO_AMOUNT')) {
        completionOutcome = 'SKIPPED_ZERO_AMOUNT';
      } else if (outcomes.some((o) => o === 'SKIPPED_NO_BENEFICIARY')) {
        completionOutcome = 'SKIPPED_NO_BENEFICIARY';
      } else {
        completionOutcome = 'SKIPPED_INELIGIBLE';
      }

      await tx
        .update(commissionProcessing)
        .set({
          status: 'COMPLETED',
          // Drizzle type inference limitation: schema check constraint allows
          // SKIPPED_NO_BENEFICIARY and SKIPPED_ZERO_AMOUNT but TS type doesn't reflect it
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          completionOutcome: completionOutcome as any,
          completedAt: now,
        })
        .where(eq(commissionProcessing.id, processingId));
    });

    return {
      transactionId,
      memberId,
      market: marketCode,
      confirmedAt: effectiveTimeIso,
      recognizedServiceFee,
      processingId,
      completionOutcome: (generations.some((g) => g.outcome === 'CREATED')
        ? 'CREATED'
        : generations.some((g) => g.outcome === 'SKIPPED_ZERO_AMOUNT')
          ? 'SKIPPED_ZERO_AMOUNT'
          : generations.some((g) => g.outcome === 'SKIPPED_NO_BENEFICIARY')
            ? 'SKIPPED_NO_BENEFICIARY'
            : // eslint-disable-next-line @typescript-eslint/no-explicit-any
              'SKIPPED_INELIGIBLE') as any,
      generations,
    };
  }

  /* ================================================================ */
  /*  PRIVATE METHODS                                                  */
  /* ================================================================ */

  /**
   * Process commission for a single generation.
   *
   * Handles eligibility checks, amount calculation with decimal
   * arithmetic, HALF_UP rounding at posting scale, and ledger writing.
   */
  private async processGeneration(
    tx: Queryable,
    params: ProcessGenerationParams,
  ): Promise<MemberConsumptionGenerationResult> {
    const {
      generation,
      beneficiaryId,
      market,
      currency,
      effectiveTime,
      recognizedServiceFee,
      rateVersion,
      processingId,
      sourceReference,
      now,
      entryType,
    } = params;

    // ---------------------------------------------------------------
    // Check: no beneficiary
    // ---------------------------------------------------------------
    if (!beneficiaryId) {
      await tx.insert(commissionProcessingResults).values({
        id: randomUUID(),
        processingId,
        beneficiaryId: null,
        generation,
        entryType: null,
        unroundedAmount: null,
        postedAmount: null,
        residualAmount: null,
        roundingMode: ROUNDING_MODE,
        calculationScale: CALCULATION_SCALE,
        postingScale: POSTING_SCALE,
        outcome: 'SKIPPED_NO_BENEFICIARY',
        reason: `No referrer found for generation ${generation}.`,
        createdAt: now,
      });
      return {
        generation,
        beneficiaryId: null,
        beneficiaryActiveAtSource: false,
        amount: null,
        entryType: null,
        outcome: 'SKIPPED_NO_BENEFICIARY',
        ledgerEntryId: null,
        reason: `No referrer found for generation ${generation}.`,
      };
    }

    // ---------------------------------------------------------------
    // Check: rate version must exist
    // ---------------------------------------------------------------
    if (!rateVersion) {
      const reason = `No rate version found for MEMBER_CONSUMPTION generation ${generation} in market ${market} at ${effectiveTime.toISOString()}.`;
      await tx.insert(commissionProcessingResults).values({
        id: randomUUID(),
        processingId,
        beneficiaryId,
        generation,
        entryType: null,
        unroundedAmount: null,
        postedAmount: null,
        residualAmount: null,
        roundingMode: ROUNDING_MODE,
        calculationScale: CALCULATION_SCALE,
        postingScale: POSTING_SCALE,
        outcome: 'SKIPPED_INELIGIBLE',
        reason,
        createdAt: now,
      });
      return {
        generation,
        beneficiaryId,
        beneficiaryActiveAtSource: true,
        amount: null,
        entryType: null,
        outcome: 'SKIPPED_INELIGIBLE',
        ledgerEntryId: null,
        reason,
      };
    }

    // ---------------------------------------------------------------
    // Check: referrer was ACTIVE at source event time
    // ---------------------------------------------------------------
    const agentStatusSnapshot = await activeAgentAt(
      tx,
      beneficiaryId,
      market,
      effectiveTime,
      true,
    );
    if (!agentStatusSnapshot) {
      const reason = `Beneficiary was not ACTIVE at source event time (${effectiveTime.toISOString()}).`;
      await tx.insert(commissionProcessingResults).values({
        id: randomUUID(),
        processingId,
        beneficiaryId,
        generation,
        entryType: null,
        unroundedAmount: null,
        postedAmount: null,
        residualAmount: null,
        roundingMode: ROUNDING_MODE,
        calculationScale: CALCULATION_SCALE,
        postingScale: POSTING_SCALE,
        outcome: 'SKIPPED_INELIGIBLE',
        reason,
        createdAt: now,
      });
      return {
        generation,
        beneficiaryId,
        beneficiaryActiveAtSource: false,
        amount: null,
        entryType: null,
        outcome: 'SKIPPED_INELIGIBLE',
        ledgerEntryId: null,
        reason,
      };
    }

    // ---------------------------------------------------------------

    // Check idempotency: canonical entry key
    // ---------------------------------------------------------------
    const canonicalEntryKey = `${market}:${sourceReference}:${beneficiaryId}:${generation}:${entryType}`;

    const existingEntry = await tx
      .select({ id: commissionLedger.id, amount: commissionLedger.amount })
      .from(commissionLedger)
      .where(eq(commissionLedger.canonicalEntryKey, canonicalEntryKey))
      .limit(1);

    if (existingEntry.length > 0) {
      return {
        generation,
        beneficiaryId,
        beneficiaryActiveAtSource: true,
        amount: existingEntry[0]!.amount,
        entryType,
        outcome: 'CREATED',
        ledgerEntryId: existingEntry[0]!.id,
        reason: 'Entry already exists (idempotent replay).',
      };
    }

    // ---------------------------------------------------------------
    const {
      unroundedAmount: unroundedVal,
      postedAmount: postedVal,
      residualAmount: residualVal,
      appliedFactor,
      rateUnit,
    } = calculateCommission(recognizedServiceFee, rateVersion);
    // D-26: retain a processing result, never post a zero line.
    if (postedVal === '0.00') {
      const reason = `Commission ${postedVal} rounded to zero at posting scale (${POSTING_SCALE}dp).`;
      await tx.insert(commissionProcessingResults).values({
        id: randomUUID(),
        processingId,
        beneficiaryId,
        generation,
        entryType: null,
        unroundedAmount: unroundedVal,
        postedAmount: postedVal,
        residualAmount: residualVal,
        roundingMode: ROUNDING_MODE,
        calculationScale: CALCULATION_SCALE,
        postingScale: POSTING_SCALE,
        outcome: 'SKIPPED_ZERO_AMOUNT',
        reason,
        createdAt: now,
      });
      return {
        generation,
        beneficiaryId,
        beneficiaryActiveAtSource: true,
        amount: null,
        entryType: null,
        outcome: 'SKIPPED_ZERO_AMOUNT',
        ledgerEntryId: null,
        reason,
      };
    }

    // ---------------------------------------------------------------
    // Create the ledger entry
    // ---------------------------------------------------------------
    const ledgerId = randomUUID();
    const publicReference = await this.generatePublicReference(tx, generation);

    const rateSnapshot = {
      rateVersionId: rateVersion.id,
      rateValue: rateVersion.rateValue,
      rateType: rateVersion.rateType,
      rateUnit,
      appliedFactor,
      calculationScale: CALCULATION_SCALE,
      postingScale: POSTING_SCALE,
      roundingMode: ROUNDING_MODE,
      unroundedAmount: unroundedVal,
      postedAmount: postedVal,
      residualAmount: residualVal,
      market,
      currency,
      recognizedServiceFee,
      calculationBasis: recognizedServiceFee,
      agentStatusAtSource: agentStatusSnapshot.status,
      activationId: agentStatusSnapshot.activationId,
      revokedAt: agentStatusSnapshot.revokedAt,
      reactivatedAt: agentStatusSnapshot.reactivatedAt,
      eligibilityResult: true,
      eligibilityReason: 'ACTIVE at source time, not revoked.',
    };

    await tx.insert(commissionLedger).values({
      id: ledgerId,
      publicReference,
      beneficiaryId,
      sourceType: 'MEMBER_CONSUMPTION',
      sourceReference,
      market,
      currency,
      amount: postedVal,
      rateVersionId: rateVersion.id,
      rateSnapshot,
      calculationBasis: recognizedServiceFee,
      generation,
      entryType,
      postingStatus: 'EARNED',
      canonicalEntryKey,
      processingId,
      effectiveTime: new Date(effectiveTime),
      createdAt: now,
      reversalLinkage: null,
      auditLinkage: null,
      notes: `Member consumption commission G${generation} for transaction ${sourceReference}`,
    });

    // ---------------------------------------------------------------
    // Create commission_status_event (D-01 frozen: Direct EARNED)
    // ---------------------------------------------------------------
    await tx.insert(commissionStatusEvents).values({
      eventId: randomUUID(),
      entryId: ledgerId,
      fromStatus: null,
      toStatus: 'EARNED',
      changedBy: null,
      changedByType: 'SYSTEM',
      reason:
        'Member consumption commission created (D-01 frozen: Direct EARNED).',
      changedAt: now,
      eventSequence: 1n,
    });

    // ---------------------------------------------------------------
    // Create commission_processing_result
    // ---------------------------------------------------------------
    await tx.insert(commissionProcessingResults).values({
      id: randomUUID(),
      processingId,
      beneficiaryId,
      generation,
      entryType,
      unroundedAmount: unroundedVal,
      postedAmount: postedVal,
      residualAmount: residualVal,
      roundingMode: ROUNDING_MODE,
      calculationScale: CALCULATION_SCALE,
      postingScale: POSTING_SCALE,
      outcome: 'CREATED',
      reason: null,
      createdAt: now,
    });

    return {
      generation,
      beneficiaryId,
      beneficiaryActiveAtSource: true,
      amount: postedVal,
      entryType,
      outcome: 'CREATED',
      ledgerEntryId: ledgerId,
      reason: null,
    };
  }

  /**
   * Load the existing processing result for a transaction.
   * Used for idempotent retrieval after COMPLETED status.
   */
  private async loadExistingResult(
    db: DatabaseTransaction,
    transactionId: string,
    marketCode: string,
  ): Promise<MemberConsumptionCommissionResult> {
    const txnRows = await db
      .select({
        id: transactions.id,
        memberId: transactions.memberId,
        confirmedAt: transactions.confirmedAt,
      })
      .from(transactions)
      .where(eq(transactions.id, transactionId))
      .limit(1);

    if (txnRows.length === 0) {
      throw new Error(`Transaction not found: ${transactionId}`);
    }

    const txn = txnRows[0]!;
    const canonicalProcessingKey = `${marketCode}:MEMBER_CONSUMPTION:${transactionId}`;

    const processingRows = await db
      .select({
        id: commissionProcessing.id,
        completionOutcome: commissionProcessing.completionOutcome,
      })
      .from(commissionProcessing)
      .where(
        eq(commissionProcessing.canonicalProcessingKey, canonicalProcessingKey),
      )
      .limit(1);

    const processing = processingRows[0];
    if (!processing) {
      return {
        transactionId,
        memberId: txn.memberId,
        market: marketCode,
        confirmedAt: txn.confirmedAt?.toISOString() ?? '',
        recognizedServiceFee: '0',
        processingId: '',
        completionOutcome: 'SKIPPED_INELIGIBLE',
        generations: [],
      };
    }

    // Load service fee
    const feeRows = await db
      .select({ amount: transactionServiceFees.amount })
      .from(transactionServiceFees)
      .where(and(eq(transactionServiceFees.transactionId, transactionId)))
      .limit(1);

    const recognizedServiceFee = feeRows[0]?.amount ?? '0';

    // Load processing results
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const resultRows: any[] = await db
      .select()
      .from(commissionProcessingResults)
      .where(eq(commissionProcessingResults.processingId, processing.id))
      .orderBy(commissionProcessingResults.generation);

    const generations: MemberConsumptionGenerationResult[] = resultRows.map(
      (r) => ({
        generation: r.generation,
        beneficiaryId: r.beneficiaryId,
        beneficiaryActiveAtSource: r.outcome === 'CREATED',
        amount: r.postedAmount,
        entryType:
          (r.entryType as MemberConsumptionGenerationResult['entryType']) ??
          null,
        outcome: r.outcome as MemberConsumptionGenerationResult['outcome'],
        ledgerEntryId: null,
        reason: r.reason,
      }),
    );

    return {
      transactionId,
      memberId: txn.memberId,
      market: marketCode,
      confirmedAt: txn.confirmedAt?.toISOString() ?? '',
      recognizedServiceFee,
      processingId: processing.id,
      completionOutcome: (processing.completionOutcome ??
        'SKIPPED_INELIGIBLE') as 'CREATED' | 'SKIPPED_INELIGIBLE' | 'FAILED',
      generations,
    };
  }

  /**
   * Generate a public reference for a ledger entry.
   *
   * Format: COM-YYMMDD-XXXXX-GN where XXXXX is a random hex suffix.
   */
  private async generatePublicReference(
    _tx: Queryable,
    generation: number,
  ): Promise<string> {
    const datePart = new Date().toISOString().slice(2, 10).replace(/-/g, '');
    const suffix = Math.floor(Math.random() * 0xfffff)
      .toString(16)
      .toUpperCase()
      .padStart(5, '0');
    return `COM-${datePart}-${suffix}-G${generation}`;
  }
}

/* ------------------------------------------------------------------ */
/*  Internal Types                                                    */
/* ------------------------------------------------------------------ */

interface ProcessGenerationParams {
  generation: number;
  beneficiaryId: string | null;
  market: string;
  currency: string;
  effectiveTime: Date;
  recognizedServiceFee: string;
  rateVersion: SourceRate | null;
  processingId: string;
  sourceReference: string;
  sourceType: string;
  memberId: string;
  now: Date;
  entryType: 'MEMBER_CONSUMPTION_G1_EARN' | 'MEMBER_CONSUMPTION_G2_EARN';
}
