import { sql } from 'drizzle-orm';
import type { DatabaseTransaction } from '../../database/database.service.js';

export interface DispatchRow extends Record<string, unknown> {
  id: string;
  transaction_id: string;
  event_type: string;
  status: string;
  attempts: number;
  max_attempts: number;
  recovery_at: Date | null;
  last_error: string | null;
}

export interface Failure {
  reason: string;
  transient: boolean;
  exhaustedDay?: string;
  expired?: boolean;
}

// Only explicit PostgreSQL errors qualify for an extra UTC window. Drizzle
// keeps the server error in cause. Never persist its query text or parameters.
export function dispatchFailure(error: unknown): Failure {
  let cause = error;
  for (let depth = 0; depth < 5 && cause instanceof Error; depth++) {
    const code = 'code' in cause ? cause.code : undefined;
    if (code === 'P0001') {
      const match =
        /^COMMISSION_REFERENCE_EXHAUSTED: COM (\d{4})(\d{2})(\d{2})$/.exec(
          cause.message,
        );
      if (match) {
        const day = match.slice(1).join('-');
        const date = new Date(day + 'T00:00:00Z');
        if (
          Number.isFinite(date.getTime()) &&
          date.toISOString().startsWith(day)
        ) {
          return { reason: cause.message, transient: true, exhaustedDay: day };
        }
      }
    }
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) {
      return {
        reason: 'SQLSTATE_' + code,
        transient: ['40001', '40P01', '55P03', '57014'].includes(code),
      };
    }
    cause = cause.cause;
  }
  const reason =
    error instanceof Error
      ? /^([A-Z][A-Z0-9_]+)(?=:|$)/.exec(error.message)?.[1]
      : null;
  return { reason: reason ?? 'COMMISSION_DISPATCH_FAILED', transient: false };
}

async function audit(
  tx: DatabaseTransaction,
  row: DispatchRow,
  action: string,
  reason: string,
  adminId?: string,
) {
  await tx.execute(sql`
    INSERT INTO audit_logs (actor_type,actor_id,market_id,action,entity_type,entity_id,
      before,after,reason,result)
    SELECT ${adminId ? 'ADMIN_USER' : 'SYSTEM'}::actor_type, ${adminId ?? null}::uuid,
      t.market_id, ${action}, 'transaction_commission_dispatch', d.id::text,
      jsonb_build_object('status',${row.status}::text,'attempts',${row.attempts}::int,
        'maxAttempts',${row.max_attempts}::int),
      jsonb_build_object('status',d.status,'transactionId',d.transaction_id,'eventType',d.event_type,
        'attempts',d.attempts,'maxAttempts',d.max_attempts,'recoveryAt',d.recovery_at,
        'availableAt',d.available_at,'completedAt',d.completed_at),
      ${reason}, CASE WHEN d.status='COMPLETED' THEN 'SUCCESS' ELSE 'FAILURE' END::event_result
    FROM transaction_commission_dispatch d JOIN transactions t ON t.id=d.transaction_id
    WHERE d.id=${row.id}
  `);
}

// Do not compete with a queued correction after a source lock timeout.
// Retain the same lease and budget for the normal stale scan.
export async function recordContestedSource(
  tx: DatabaseTransaction,
  row: DispatchRow,
  reason: string,
) {
  await tx.execute(
    sql`UPDATE transaction_commission_dispatch SET last_error=${reason} WHERE id=${row.id}`,
  );
  await audit(tx, row, 'COMMISSION_DISPATCH_SOURCE_BUSY', reason);
}

// Preserve why the claim was interrupted even when the evidence already
// permits reconciliation. An open correction gets its claim back (D-084).
export async function recordInterruption(
  tx: DatabaseTransaction,
  row: DispatchRow,
  reason: string,
  waiting: boolean,
) {
  await tx.execute(sql`
    UPDATE transaction_commission_dispatch SET last_error=${reason},claim_unstarted=false,
      status=CASE WHEN ${waiting} THEN 'PENDING' ELSE status END,
      attempts=greatest(0,attempts-${waiting ? 1 : 0}),locked_at=NULL,locked_by=NULL
    WHERE id=${row.id}
  `);
  await audit(
    tx,
    row,
    waiting
      ? 'COMMISSION_DISPATCH_CORRECTION_WAIT'
      : 'COMMISSION_DISPATCH_INTERRUPTED',
    reason,
  );
}

// The caller holds the event lock. A claim consumes one attempt. There is
// at most one deferred claim, even if it crashes or encounters exhaustion again.
export async function failDispatch(
  tx: DatabaseTransaction,
  row: DispatchRow,
  failure: Failure,
) {
  const final = row.attempts >= row.max_attempts;
  const defer =
    !row.recovery_at && failure.transient && (!!failure.exhaustedDay || final);
  const terminal = !defer && (final || !!row.recovery_at);
  const target = defer
    ? sql`GREATEST(now(), (COALESCE(${failure.exhaustedDay ?? null}::date,
        (now() AT TIME ZONE 'UTC')::date) + 1)::timestamp AT TIME ZONE 'UTC')`
    : failure.expired || terminal
      ? sql`now()`
      : sql`now()+interval '1 minute' * attempts`;
  await tx.execute(sql`
    UPDATE transaction_commission_dispatch SET status=${terminal ? 'FAILED' : 'PENDING'},claim_unstarted=false,
      available_at=${target}, recovery_at=${defer ? target : sql`recovery_at`},
      max_attempts=max_attempts+${defer && final ? 1 : 0},
      last_error=${failure.reason}, locked_at=NULL, locked_by=NULL
    WHERE id=${row.id}
  `);
  await audit(
    tx,
    row,
    defer
      ? 'COMMISSION_DISPATCH_DEFERRED'
      : terminal
        ? 'COMMISSION_DISPATCH_FAILED'
        : 'COMMISSION_DISPATCH_RETRY',
    failure.reason,
  );
}

// A replay can return a processing ID without returning ledger IDs. Require
// exactly one persisted result per generation and the exact set of earnings.
// Legitimate skips carry no earning. Never infer success from a row count alone.
export async function verifyCommission(
  tx: DatabaseTransaction,
  transactionId: string,
  member: boolean,
  processingId: string,
  corrected = false,
) {
  if (!processingId) throw new Error('COMMISSION_PROCESSING_MISSING');
  const sourceType = member ? 'MEMBER_CONSUMPTION' : 'MERCHANT_TRANSACTION';
  const result = await tx.execute<{ outcome: string }>(sql`
    WITH source AS (
      SELECT p.id,p.completion_outcome,t.id AS sale,m.code AS market,t.currency
      FROM transactions t JOIN markets m ON m.id=t.market_id
      JOIN commission_processing p ON p.id=${processingId}::uuid
        AND p.source_reference=t.id::text AND p.source_type=${sourceType}
        AND p.canonical_processing_key=m.code||':'||p.source_type||':'||t.id::text
      WHERE t.id=${transactionId} AND p.status='COMPLETED'
        AND ${corrected ? sql`t.status IN ('REFUNDED','REVERSED')` : sql`t.status='CONFIRMED'`}
    ), earnings AS (
      SELECT * FROM commission_ledger
      WHERE source_reference=${transactionId} AND source_type=${sourceType}
        AND entry_type IN ('MEMBER_CONSUMPTION_G1_EARN','MEMBER_CONSUMPTION_G2_EARN','MERCHANT_RECRUITMENT_EARN')
    )
    SELECT s.completion_outcome AS outcome FROM source s
    JOIN commission_processing_result r ON r.processing_id=s.id
    LEFT JOIN earnings l ON l.generation=r.generation
    GROUP BY s.completion_outcome
    HAVING array_agg(r.generation ORDER BY r.generation)=${member ? sql`ARRAY[1,2]` : sql`ARRAY[0]`}
      AND count(*) FILTER (WHERE r.outcome='CREATED')=(SELECT count(*) FROM earnings)
      AND s.completion_outcome=CASE
        WHEN bool_or(r.outcome='CREATED') THEN 'CREATED'
        WHEN bool_or(r.outcome='SKIPPED_ZERO_AMOUNT') THEN 'SKIPPED_ZERO_AMOUNT'
        WHEN bool_or(r.outcome='SKIPPED_NO_BENEFICIARY') THEN 'SKIPPED_NO_BENEFICIARY'
        ELSE 'SKIPPED_INELIGIBLE' END
      AND bool_and((CASE WHEN r.outcome='CREATED' THEN
        l.processing_id=s.id AND l.market=s.market AND l.currency=s.currency
        AND l.amount=r.posted_amount AND l.amount>0 AND l.beneficiary_id=r.beneficiary_id
        AND l.posting_status='EARNED' AND l.reversal_linkage IS NULL AND l.entry_type=r.entry_type
        AND (${corrected} OR NOT EXISTS (SELECT FROM commission_ledger x WHERE x.reversal_linkage=l.id))
        AND l.entry_type=CASE r.generation WHEN 0 THEN 'MERCHANT_RECRUITMENT_EARN'
          WHEN 1 THEN 'MEMBER_CONSUMPTION_G1_EARN' ELSE 'MEMBER_CONSUMPTION_G2_EARN' END
        AND l.canonical_entry_key=concat_ws(':',s.market,s.sale,l.beneficiary_id,l.generation,l.entry_type)
        ELSE r.outcome IN ('SKIPPED_ZERO_AMOUNT','SKIPPED_NO_BENEFICIARY','SKIPPED_INELIGIBLE')
          AND l.id IS NULL AND coalesce(r.posted_amount,0)=0 END) IS TRUE)
  `);
  if (!result.rows[0]) throw new Error('COMMISSION_LEDGER_MISMATCH');
  return result.rows[0].outcome;
}

export async function completeDispatch(
  tx: DatabaseTransaction,
  row: DispatchRow,
  outcome: string,
  adminId?: string,
) {
  if (row.status === 'COMPLETED') return;
  const corrected =
    outcome === 'SKIPPED_NO_ORIGINAL_COMMISSION' ||
    outcome === 'ORIGINAL_COMMISSION_COMPENSATED';
  await tx.execute(sql`
    UPDATE transaction_commission_dispatch SET status='COMPLETED',claim_unstarted=false,completed_at=now(),
      completion_reason=${corrected ? outcome : null},locked_at=NULL,locked_by=NULL
    WHERE id=${row.id}
  `);
  if (adminId || row.last_error || row.attempts > 1 || row.recovery_at) {
    await audit(
      tx,
      row,
      adminId
        ? 'COMMISSION_DISPATCH_MANUAL_RECOVERY'
        : 'COMMISSION_DISPATCH_RECOVERED',
      outcome,
      adminId,
    );
  }
}
