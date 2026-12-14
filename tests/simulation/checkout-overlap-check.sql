-- A4b only. One market, positive test package rates, no opening balance.
-- The only permitted refund in this scenario is a settled day-one sale.
BEGIN READ ONLY;
DO $$
BEGIN
  IF current_database() <> 'ipoint_sixmonth_qa_a4_ten_load' THEN
    RAISE EXCEPTION 'Expected the disposable overlap fixture';
  END IF;
END $$;

WITH expected AS (
  SELECT t.id, t.member_id, t.status, s.business_day, r.reward_plan_id,
         round(s.cents * tier.daily / 10000, 10) AS amount,
         t.reward_start_business_date AS starts
  FROM qa.sales s
  LEFT JOIN qa.stores shop ON shop.n = s.store_no
  LEFT JOIN qa.tiers tier ON tier.code = shop.tier
  LEFT JOIN transactions t USING (transaction_number)
  LEFT JOIN transaction_reward_links r ON r.transaction_id = t.id
), trace AS (
  SELECT e.*, held.amount AS reserved, released.amount AS freed,
         a.amount AS accrued, credited.amount AS paid
    FROM expected e
    LEFT JOIN member_wallet_entries held
      ON held.member_id = e.member_id AND held.entry_type = 'PENDING'
      AND held.idempotency_key = 'reward:tx:' || e.id
    LEFT JOIN member_wallet_entries released
      ON released.member_id = e.member_id AND released.entry_type = 'PENDING_RELEASE'
      AND released.idempotency_key = 'reward:pending-release:' || e.id
    LEFT JOIN reward_daily_accruals a ON a.reward_plan_id = e.reward_plan_id
      AND a.member_id = e.member_id AND a.market_local_date = DATE '2026-12-16'
    LEFT JOIN member_wallet_entries credited ON credited.member_id = e.member_id
      AND credited.entry_type = 'AVAILABLE' AND credited.reference_type = 'DAILY_REWARD_ACCRUAL'
      AND credited.reference_id = a.id::text
), balances AS (
  SELECT member_id,
         sum(CASE WHEN business_day = DATE '2026-12-16' THEN amount ELSE 0 END) AS pending,
         sum(CASE WHEN business_day = DATE '2026-12-15' AND status = 'CONFIRMED' THEN amount ELSE 0 END) AS available,
         sum(CASE WHEN status = 'REFUNDED' THEN amount ELSE 0 END) AS reversed
    FROM expected GROUP BY member_id
), steps AS (
  SELECT e.*, CASE WHEN entry_type IN ('PENDING','PENDING_RELEASE') THEN 'pending' ELSE 'available' END AS bucket,
         CASE WHEN entry_type IN ('PENDING','AVAILABLE') THEN amount ELSE -amount END AS delta,
         row_number() OVER (PARTITION BY wallet_account_id ORDER BY entry_sequence) AS seq
    FROM member_wallet_entries e
), chain AS (
  SELECT *, lag(balance_after,1,0::numeric) OVER (
    PARTITION BY wallet_account_id,bucket ORDER BY entry_sequence) AS previous
    FROM steps
)
SELECT count(*) AS orders, count(DISTINCT id) AS unique_sales,
       (SELECT count(*) FROM qa.sales) AS submitted, (SELECT count(*) FROM transactions) AS persisted,
       count(freed) AS releases, count(paid) AS credits, sum(paid) AS credited,
       count(*) FILTER (WHERE reward_plan_id IS NULL OR id IS NULL OR amount IS NULL
         OR starts IS DISTINCT FROM business_day+1 OR reserved IS DISTINCT FROM amount
         OR status NOT IN ('CONFIRMED','REFUNDED')
         OR CASE WHEN business_day = DATE '2026-12-15' THEN
            freed IS DISTINCT FROM amount OR paid IS DISTINCT FROM amount OR accrued IS DISTINCT FROM amount
           ELSE freed IS NOT NULL OR paid IS NOT NULL OR accrued IS NOT NULL OR status='REFUNDED' END) AS plan_errors,
       (SELECT count(*) FROM chain WHERE previous<>balance_before OR balance_before+delta<>balance_after
          OR entry_sequence<>seq OR entry_type NOT IN ('PENDING','PENDING_RELEASE','AVAILABLE','COMPENSATION')) AS chain_errors,
       (SELECT count(*) FROM balances b FULL JOIN member_wallet_accounts w USING(member_id)
          WHERE pending IS DISTINCT FROM pending_balance OR available IS DISTINCT FROM available_balance
            OR reversed IS DISTINCT FROM reversed_balance) AS wallet_errors,
       (SELECT count(*) FROM member_wallet_entries) AS entries,
       (SELECT sum(pending_balance) FROM member_wallet_accounts) AS pending,
       (SELECT sum(available_balance) FROM member_wallet_accounts) AS available,
       (SELECT sum(reversed_balance) FROM member_wallet_accounts) AS reversed
FROM trace;

-- Replays must use exactly the original confirm key, branch and preview.
SELECT count(*) AS confirmed,
       count(DISTINCT i.id) AS matched_keys,
       (SELECT count(*) FROM transaction_idempotency_records WHERE operation='CONFIRM') AS all_keys,
       (SELECT count(*) FROM transaction_idempotency_records WHERE status<>'COMPLETED') AS incomplete,
       (SELECT count(*) FROM transaction_preview_sessions WHERE status<>'CONFIRMED') AS stranded,
       (SELECT count(*) FROM transaction_commission_dispatch
          WHERE status<>'COMPLETED' OR attempts<>1 OR last_error IS NOT NULL) AS dispatch_exceptions
FROM qa.sales s JOIN transactions t USING(transaction_number)
LEFT JOIN transaction_idempotency_records i ON i.operation='CONFIRM'
  AND i.transaction_id=t.id AND i.merchant_branch_id=t.merchant_branch_id
  AND i.preview_session_id=t.preview_session_id
  AND i.key_hash=encode(sha256(convert_to('e3-sale-'||s.seq,'UTF8')),'hex');

-- Expect no rows before correction, then one row with both exact offsets true.
SELECT t.status, d.amount AS fee, t.daily_reward_amount AS reward,
       (m.source_type='TRANSACTION_CORRECTION' AND m.source_id=r.id::text
        AND m.mcp_account_id=d.mcp_account_id AND m.reversal_of_entry_id=d.mcp_ledger_entry_id
        AND m.entry_type='REFUND' AND m.direction='CREDIT' AND m.amount=d.amount
        AND m.balance_delta=d.amount AND m.available_delta=d.amount) AS mcp_exact,
       (w.reference_type='TRANSACTION_CORRECTION' AND w.reference_id=r.id::text
        AND w.entry_type='COMPENSATION' AND w.member_id=t.member_id
        AND w.amount=t.daily_reward_amount AND w.balance_before-w.balance_after=w.amount) AS wallet_exact
FROM correction_requests r
LEFT JOIN transactions t ON t.id=r.transaction_id
LEFT JOIN transaction_mcp_debits d ON d.transaction_id=t.id
LEFT JOIN correction_executions x ON x.correction_request_id=r.id AND x.transaction_id=t.id
LEFT JOIN mcp_ledger_entries m ON m.id=x.mcp_ledger_entry_id
LEFT JOIN member_wallet_entries w ON w.id=x.wallet_ledger_entry_id;
COMMIT;
