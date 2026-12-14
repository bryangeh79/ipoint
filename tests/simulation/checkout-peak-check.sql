-- A4. Run with ON_ERROR_STOP after a complete drain, on the matching local QA fixture.
BEGIN READ ONLY;
DO $$
BEGIN
  IF current_database() !~ '^ipoint_sixmonth_qa_a4(_[a-z]+)?_load$' THEN
    RAISE EXCEPTION 'Expected the disposable checkout fixture';
  END IF;
END $$;

-- A missing child record must count as an exception, including for a sale
-- whose original debit and reward were subsequently reversed.
WITH sales AS (
  SELECT s.seq, t.id, t.preview_session_id, t.merchant_branch_id, t.member_id, t.status,
         round(s.cents * tier.fee / 10000, 2) AS fee,
         round(s.cents * tier.daily / 10000, 10) AS daily,
         t.purchase_amount = s.cents / 100.0 AND t.reward_cap = t.purchase_amount
           AND t.member_id = buyer.id AND t.merchant_branch_id = shop.id
           AND t.confirmed_by_staff_account_id = qa.uid('owner',shop.n)
           AND t.reward_rule_version_id = p.reward_rule_version_id
           AND t.merchant_package_snapshot = p.merchant_package_snapshot
           AND t.purchase_amount = p.purchase_amount AND p.status = 'CONFIRMED'
           AND t.market_id = p.market_id AND p.member_id = t.member_id
           AND p.merchant_branch_id = t.merchant_branch_id
           AND p.service_fee_rate = tier.fee AND f.rate = tier.fee
           AND f.amount = d.amount AND d.amount = p.estimated_mcp_debit
           AND p.daily_reward_amount = t.daily_reward_amount
           AND r.member_id = t.member_id AND r.rule_version_id = t.reward_rule_version_id
           AND r.cap_amount = t.reward_cap AS consistent,
         d.amount AS debit, t.daily_reward_amount AS booked
  FROM qa.sales s
  LEFT JOIN qa.stores shop ON shop.n = s.store_no
  LEFT JOIN qa.tiers tier ON tier.code = shop.tier
  LEFT JOIN qa.members buyer ON buyer.n = s.member_no
  LEFT JOIN transactions t USING (transaction_number)
  LEFT JOIN transaction_preview_sessions p ON p.id = t.preview_session_id
  LEFT JOIN transaction_service_fees f ON f.transaction_id = t.id
  LEFT JOIN transaction_mcp_debits d ON d.transaction_id = t.id
  LEFT JOIN transaction_reward_links l ON l.transaction_id = t.id
  LEFT JOIN reward_plans r ON r.id = l.reward_plan_id
), audit AS (
  SELECT p.id, count(*) AS n, count(DISTINCT i.operation) AS operations,
         count(DISTINCT a.id) AS audits, count(DISTINCT e.id) AS timeline
  FROM transaction_preview_sessions p
  JOIN transaction_audit_references ar ON ar.preview_session_id = p.id
  JOIN transaction_idempotency_records i ON i.id = ar.idempotency_record_id
    AND i.status = 'COMPLETED' AND i.preview_session_id = p.id
    AND i.merchant_branch_id = p.merchant_branch_id
  JOIN audit_logs a ON a.id = ar.audit_log_id AND a.result = 'SUCCESS'
    AND a.action IN ('TRANSACTION_PREVIEW_CREATED','TRANSACTION_CONFIRMED')
  JOIN entity_timelines e ON e.entity_type = a.entity_type AND e.entity_id = a.entity_id
    AND e.event_type = a.action AND e.actor_id = a.actor_id AND e.market_id = a.market_id
    AND e.occurred_at = a.occurred_at
  GROUP BY p.id
), dispatch AS (
  SELECT transaction_id, count(*) AS n,
    count(DISTINCT event_type) FILTER (WHERE status = 'COMPLETED') AS done
  FROM transaction_commission_dispatch GROUP BY transaction_id
), fees AS (
  SELECT merchant_branch_id, sum(CASE WHEN status='REFUNDED' THEN 0 ELSE fee END) AS net
  FROM sales GROUP BY merchant_branch_id
)
SELECT count(*) AS sales, count(DISTINCT s.id) AS distinct_orders,
       (SELECT count(*) FROM transactions) AS orders,
       count(*) FILTER (WHERE consistent IS NOT TRUE OR debit IS DISTINCT FROM fee OR daily IS DISTINCT FROM booked) AS snapshot_errors,
       count(*) FILTER (WHERE (a.n=2 AND operations=2 AND audits=2 AND timeline=2) IS NOT TRUE) AS audit_errors,
       count(*) FILTER (WHERE (d.n=2 AND d.done=2) IS NOT TRUE) AS dispatch_errors,
       (SELECT count(*) FROM fees f FULL JOIN mcp_accounts m USING(merchant_branch_id)
         WHERE m.available_balance IS DISTINCT FROM 100000-coalesce(net,0) OR m.total_balance<>m.available_balance) AS mcp_errors,
       (SELECT count(*) FROM member_wallet_entries WHERE abs(balance_after-balance_before)<>amount) AS wallet_delta_errors
FROM sales s LEFT JOIN audit a ON a.id=s.preview_session_id
LEFT JOIN dispatch d ON d.transaction_id=s.id;
COMMIT;
