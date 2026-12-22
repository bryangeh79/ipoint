import type { DatabaseService } from '../database/database.service.js';

export interface AuditTransactionSummary {
  transactionNumber: string | null;
  mcpDeducted: string | null;
  credited: {
    status: 'POSTED' | 'NOT_POSTED' | 'UNAVAILABLE';
    amount: string | null;
  };
  recovered: {
    status: 'RECOVERED' | 'NOT_RECOVERED' | 'UNAVAILABLE';
    amount: string | null;
  };
  refundStatus: 'NONE' | 'REQUESTED' | 'REFUNDED' | 'REJECTED' | 'UNAVAILABLE';
}

interface SummaryRow {
  transactionNumber: string;
  mcpDeducted: string | null;
  postedAmount: string | null;
  notPosted: boolean;
  recoveredAmount: string | null;
  notRecovered: boolean;
  refundStatus: AuditTransactionSummary['refundStatus'];
}

export async function readAuditTransactionSummary(
  pool: DatabaseService['pool'],
  marketId: string,
  auditId: string,
): Promise<AuditTransactionSummary> {
  // One statement keeps settlement and correction evidence in the same snapshot.
  // Only the canonical reference for this confirmation can supply a transaction.
  const {
    rows: [row],
  } = await pool.query<SummaryRow>(
    `WITH evidence AS (
      SELECT t.transaction_number::text AS "transactionNumber",
             CASE WHEN debit_entry.id IS NOT NULL AND debit_account.id IS NOT NULL
                  THEN debit.amount::text END AS "mcpDeducted",
             t.status AS sale_status,
             p.id IS NOT NULL AND history.valid
               AND p.total_earned = history.amount AS credits_valid,
             p.activated_at IS NOT NULL
               AND p.next_settlement_business_date > t.reward_start_business_date AS settled,
             p.activated_at IS NULL AND p.status IN ('SCHEDULED', 'REVERSED') AS awaiting,
             history.amount AS posted,
             refund.status AS refund_status,
             correction.id AS correction_id,
             execution.id AS execution_id,
             correction.request_type AS correction_type,
             execution.wallet_ledger_entry_id AS wallet_entry_id,
             first_entry.amount AS first_amount,
             second_entry.id AS second_entry_id,
             second_entry.amount AS second_amount,
             CASE WHEN t.daily_reward_amount = 0 AND reservation.id IS NULL THEN 0
                  WHEN reservation.amount = t.daily_reward_amount
                  THEN CASE WHEN pending_release.id IS NULL THEN reservation.amount ELSE 0 END
             END AS pending
        FROM transaction_audit_references ref
        JOIN audit_logs a ON a.id = ref.audit_log_id AND a.market_id = ref.market_id
        JOIN transactions t ON t.id = ref.transaction_id AND t.market_id = ref.market_id
         AND a.entity_id = t.id::text AND a.after->>'transactionNumber' = t.transaction_number::text
        LEFT JOIN transaction_mcp_debits debit ON debit.transaction_id = t.id AND debit.market_id = t.market_id
        LEFT JOIN mcp_accounts debit_account ON debit_account.id = debit.mcp_account_id
         AND debit_account.market_id = t.market_id AND debit_account.merchant_branch_id = t.merchant_branch_id
        LEFT JOIN mcp_ledger_entries debit_entry ON debit_entry.id = debit.mcp_ledger_entry_id
         AND debit_entry.mcp_account_id = debit_account.id AND debit_entry.source_id = t.id::text
         AND debit_entry.source_type IN ('TRANSACTION', 'transaction')
         AND debit_entry.entry_type = 'TRANSACTION_DEDUCTION' AND debit_entry.direction = 'DEBIT'
         AND debit_entry.amount = debit.amount AND debit_entry.balance_delta = -debit.amount
         AND debit_entry.available_delta = -debit.amount
        LEFT JOIN transaction_reward_links link ON link.transaction_id = t.id
        LEFT JOIN reward_plans p ON p.id = link.reward_plan_id
         AND p.source_type = 'TRANSACTION' AND p.source_id = t.id
         AND p.market_id = t.market_id AND p.member_id = t.member_id AND p.merchant_id = t.merchant_branch_id
        LEFT JOIN member_wallet_accounts wallet ON wallet.market_id = t.market_id AND wallet.member_id = t.member_id
        CROSS JOIN LATERAL (
          SELECT COALESCE(SUM(accrual.amount) FILTER (WHERE accrual.ledger_entry_type = 'AVAILABLE'), 0) AS amount,
                 COALESCE(BOOL_AND(accrual.ledger_entry_type = 'AVAILABLE'
                   AND (p.next_settlement_business_date IS NULL OR accrual.market_local_date < p.next_settlement_business_date)
                   AND (
                   SELECT COUNT(*) FROM member_wallet_entries credit
                    WHERE credit.reference_type = 'DAILY_REWARD_ACCRUAL' AND credit.reference_id = accrual.id::text
                      AND credit.entry_type = 'AVAILABLE' AND credit.amount = accrual.amount
                      AND credit.balance_after - credit.balance_before = credit.amount
                      AND credit.wallet_account_id = wallet.id AND credit.market_id = t.market_id
                      AND credit.member_id = t.member_id
                 ) = 1), true) AS valid
            FROM reward_daily_accruals accrual
           WHERE accrual.reward_plan_id = p.id AND accrual.market_id = t.market_id
             AND accrual.member_id = t.member_id
        ) history
        LEFT JOIN LATERAL (
          -- A declined refund may be requested again; the latest one counts.
          SELECT request.status FROM correction_requests request
           WHERE request.transaction_id = t.id
             AND request.market_id = t.market_id AND request.merchant_branch_id = t.merchant_branch_id
             AND request.request_type = 'REFUND'
           ORDER BY request.created_at DESC, request.id DESC LIMIT 1
        ) refund ON true
        LEFT JOIN correction_requests correction ON correction.transaction_id = t.id
         AND correction.market_id = t.market_id AND correction.merchant_branch_id = t.merchant_branch_id
         AND correction.status = 'EXECUTED'
         AND ((t.status = 'REFUNDED' AND correction.request_type = 'REFUND')
           OR (t.status = 'REVERSED' AND correction.request_type = 'REVERSAL'))
        LEFT JOIN correction_executions execution ON execution.correction_request_id = correction.id
         AND execution.transaction_id = t.id AND execution.reward_plan_id = link.reward_plan_id
         AND execution.reward_source_id = link.reward_source_id
        LEFT JOIN member_wallet_entries reservation ON reservation.idempotency_key = 'reward:tx:' || t.id
         AND reservation.reference_type = 'TRANSACTION' AND reservation.reference_id = t.id::text
         AND reservation.entry_type = 'PENDING' AND reservation.wallet_account_id = wallet.id
         AND reservation.balance_after - reservation.balance_before = reservation.amount
         AND reservation.market_id = t.market_id AND reservation.member_id = t.member_id
        LEFT JOIN member_wallet_entries pending_release ON pending_release.idempotency_key = 'reward:pending-release:' || t.id
         AND pending_release.reference_type = 'TRANSACTION_REWARD_PENDING_RELEASE' AND pending_release.reference_id = t.id::text
         AND pending_release.entry_type = 'PENDING_RELEASE' AND pending_release.amount = reservation.amount
         AND pending_release.balance_before - pending_release.balance_after = pending_release.amount
         AND pending_release.wallet_account_id = wallet.id AND pending_release.market_id = t.market_id AND pending_release.member_id = t.member_id
        LEFT JOIN member_wallet_entries first_entry ON first_entry.id = execution.wallet_ledger_entry_id
         AND first_entry.idempotency_key = 'transaction:correction:wallet:' || correction.id
         AND first_entry.reference_type = 'TRANSACTION_CORRECTION' AND first_entry.reference_id = correction.id::text
         AND first_entry.entry_type = 'COMPENSATION' AND first_entry.balance_before - first_entry.balance_after = first_entry.amount
         AND first_entry.wallet_account_id = wallet.id AND first_entry.market_id = t.market_id AND first_entry.member_id = t.member_id
        LEFT JOIN member_wallet_entries second_entry ON second_entry.idempotency_key = 'transaction:correction:wallet:' || correction.id || ':available'
         AND second_entry.reference_type = 'TRANSACTION_CORRECTION' AND second_entry.reference_id = correction.id::text
         AND second_entry.entry_type = 'COMPENSATION' AND second_entry.balance_before - second_entry.balance_after = second_entry.amount
         AND second_entry.wallet_account_id = wallet.id AND second_entry.market_id = t.market_id AND second_entry.member_id = t.member_id
       WHERE ref.audit_log_id = $1 AND ref.market_id = $2 AND ref.event_type = 'CONFIRMED'
         AND a.action = 'TRANSACTION_CONFIRMED' AND a.entity_type = 'transaction' AND a.result = 'SUCCESS'
    )
    SELECT "transactionNumber", "mcpDeducted",
           CASE WHEN credits_valid AND (posted > 0 OR settled) THEN posted::text END AS "postedAmount",
           COALESCE(credits_valid AND posted = 0 AND awaiting, false) AS "notPosted",
           CASE WHEN credits_valid AND execution_id IS NOT NULL AND (
             (posted = 0 AND pending = 0 AND wallet_entry_id IS NULL AND second_entry_id IS NULL)
             OR (pending = 0 AND posted > 0 AND first_amount = posted AND second_entry_id IS NULL)
             OR (pending > 0 AND posted = 0 AND first_amount = pending AND second_entry_id IS NULL)
             OR (pending > 0 AND posted > 0 AND first_amount = pending AND second_amount = posted)
           ) THEN posted::text END AS "recoveredAmount",
           sale_status IN ('CONFIRMED', 'REFUND_REQUESTED', 'REVERSAL_REQUESTED') AS "notRecovered",
           CASE
             WHEN sale_status = 'REFUNDED' AND correction_type = 'REFUND' AND execution_id IS NOT NULL THEN 'REFUNDED'
             WHEN sale_status = 'REFUND_REQUESTED' AND refund_status = 'REQUESTED' THEN 'REQUESTED'
             WHEN sale_status IN ('CONFIRMED', 'REVERSAL_REQUESTED', 'REVERSED') AND refund_status = 'REJECTED' THEN 'REJECTED'
             WHEN sale_status IN ('CONFIRMED', 'REVERSAL_REQUESTED', 'REVERSED') AND refund_status IS NULL THEN 'NONE'
             ELSE 'UNAVAILABLE'
           END AS "refundStatus"
      FROM evidence`,
    [auditId, marketId],
  );

  return {
    transactionNumber: row?.transactionNumber ?? null,
    mcpDeducted: row?.mcpDeducted ?? null,
    credited: {
      status:
        row?.postedAmount != null
          ? 'POSTED'
          : row?.notPosted
            ? 'NOT_POSTED'
            : 'UNAVAILABLE',
      amount: row?.postedAmount ?? null,
    },
    recovered: {
      status:
        row?.recoveredAmount != null
          ? 'RECOVERED'
          : row?.notRecovered
            ? 'NOT_RECOVERED'
            : 'UNAVAILABLE',
      amount: row?.recoveredAmount ?? null,
    },
    refundStatus: row?.refundStatus ?? 'UNAVAILABLE',
  };
}
