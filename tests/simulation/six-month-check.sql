-- Read-only expected ledger, built from the generated sales and independent fixture rules.
BEGIN ISOLATION LEVEL REPEATABLE READ;
CREATE TEMP VIEW expected_sale AS
SELECT s.*, t.id tx, t.confirmed_at, t.reward_principal, t.reward_cap, t.daily_reward_amount,
 t.member_id, t.merchant_branch_id, st.id store_id, m.id buyer_id, l.reward_plan_id plan,
 st.recruiter, m.parent, tier.daily, st.tier, s.cents::numeric / 100 price,
 round(s.cents*tier.fee/10000,2) fee, round(s.cents*tier.daily/10000,10) reward
FROM qa.sales s JOIN qa.stores st ON st.n=s.store_no JOIN qa.tiers tier ON tier.code=st.tier
JOIN qa.members m ON m.n=s.member_no
LEFT JOIN transactions t USING(transaction_number)
LEFT JOIN transaction_reward_links l ON l.transaction_id=t.id;

SELECT count(*) sales,count(DISTINCT member_no) buyers,count(DISTINCT store_no) stores,
 count(DISTINCT business_day) days,min(business_day),max(business_day),
 sum(price) gross_myr,sum(fee) expected_mcp,sum(md.amount) actual_mcp,
 count(*) FILTER(WHERE f.amount IS DISTINCT FROM fee OR md.amount IS DISTINCT FROM fee
 OR buyer_id IS DISTINCT FROM member_id OR store_id IS DISTINCT FROM merchant_branch_id
 OR reward_principal IS DISTINCT FROM price OR reward_cap IS DISTINCT FROM price
 OR daily_reward_amount IS DISTINCT FROM reward OR plan IS NULL) checkout_mismatches
FROM expected_sale e LEFT JOIN transaction_service_fees f ON f.transaction_id=e.tx
LEFT JOIN transaction_mcp_debits md ON md.transaction_id=e.tx;

SELECT count(*) FILTER(WHERE j.amount IS DISTINCT FROM e.fee OR j.balance_delta IS DISTINCT FROM -e.fee
 OR j.direction IS DISTINCT FROM 'DEBIT' OR j.entry_type IS DISTINCT FROM 'TRANSACTION_DEDUCTION'
 OR j.source_type IS DISTINCT FROM 'TRANSACTION' OR j.source_id IS DISTINCT FROM e.tx::text
 OR j.mcp_account_id IS DISTINCT FROM ma.id
 OR j.available_delta IS DISTINCT FROM -e.fee OR p.cap_amount IS DISTINCT FROM e.price
 OR t.service_fee_rate IS DISTINCT FROM tier.fee OR t.estimated_mcp_debit IS DISTINCT FROM e.fee
 OR t.daily_reward_amount IS DISTINCT FROM e.reward) snapshot_or_journal_errors
FROM expected_sale e JOIN qa.stores s ON s.n=e.store_no JOIN qa.tiers tier ON tier.code=s.tier
LEFT JOIN transactions tr ON tr.id=e.tx LEFT JOIN transaction_preview_sessions t ON t.id=tr.preview_session_id
LEFT JOIN transaction_mcp_debits md ON md.transaction_id=e.tx LEFT JOIN mcp_ledger_entries j ON j.id=md.mcp_ledger_entry_id
LEFT JOIN mcp_accounts ma ON ma.merchant_branch_id=e.store_id
LEFT JOIN reward_plans p ON p.id=e.plan;

SELECT min(n) min_sales_day,max(n) max_sales_day FROM (SELECT count(*) n FROM qa.sales GROUP BY business_day) d;
SELECT tier,count(*) sales,sum(price) gross_myr,sum(fee) fee_mcp,
  sum(reward*(DATE '2027-01-31'-business_day)) expected_available_points
FROM expected_sale GROUP BY tier ORDER BY tier;
SELECT to_char(business_day,'YYYY-MM') sale_month,count(*) sales,sum(price) gross_myr
FROM expected_sale GROUP BY 1 ORDER BY 1;
WITH RECURSIVE tree AS (
 SELECT n,1 AS depth FROM qa.members WHERE parent IS NULL UNION ALL
 SELECT m.n,t.depth+1 FROM tree t JOIN qa.members m ON m.parent=t.n)
SELECT count(*) members,max(depth) levels,(SELECT count(*) FROM qa.members WHERE agent) agents FROM tree;

WITH expected AS (
 SELECT store_id,100000-sum(fee) closing FROM expected_sale GROUP BY store_id)
SELECT count(*) FILTER(WHERE available_balance IS DISTINCT FROM closing OR total_balance IS DISTINCT FROM closing) mcp_balance_errors
FROM expected FULL JOIN mcp_accounts ON merchant_branch_id=store_id;

CREATE TEMP VIEW expected_commission AS
SELECT e.tx,e.business_day,a.id beneficiary, k.kind,e.fee,
 k.factor*CASE WHEN e.business_day >= DATE '2026-11-01' THEN 2 ELSE 1 END factor,
 round(e.fee*k.factor*
  CASE WHEN e.business_day >= DATE '2026-11-01' THEN 2 ELSE 1 END,2) amount
FROM expected_sale e LEFT JOIN qa.members g1 ON g1.n=e.parent
CROSS JOIN LATERAL (VALUES (e.parent,'MEMBER_CONSUMPTION_G1_EARN',.01),
  (g1.parent,'MEMBER_CONSUMPTION_G2_EARN',.005),(e.recruiter,'MERCHANT_RECRUITMENT_EARN',.005)) k(recipient,kind,factor)
JOIN qa.members a ON a.n=k.recipient AND a.agent;
WITH exp AS (SELECT * FROM expected_commission WHERE amount>0),
actual AS (SELECT source_reference::uuid tx,beneficiary_id beneficiary,entry_type::text kind,amount FROM commission_ledger),
comparison AS (
 SELECT CASE WHEN s.business_day >= DATE '2026-11-01' THEN 'changed' ELSE 'baseline' END period,
   coalesce(e.kind,a.kind) category,e.amount expected,a.amount posted
 FROM exp e FULL JOIN actual a USING(tx,beneficiary,kind)
 LEFT JOIN expected_sale s ON s.tx=coalesce(e.tx,a.tx))
SELECT period,coalesce(category,'TOTAL') category,
 count(expected) expected_lines,count(posted) actual_lines,
 count(*) FILTER(WHERE posted IS NULL) missing_lines,
 count(*) FILTER(WHERE expected IS DISTINCT FROM posted) mismatches,
 sum(coalesce(expected,0)) expected_myr,sum(coalesce(posted,0)) actual_myr,
 sum(coalesce(posted,0)-coalesce(expected,0)) actual_minus_expected
FROM comparison GROUP BY GROUPING SETS ((period),(period,category)) ORDER BY period,category;
SELECT count(*) lines,count(*) FILTER(WHERE (rate_snapshot->>'residualAmount')::numeric
 IS DISTINCT FROM ((rate_snapshot->>'unroundedAmount')::numeric-amount)) residual_errors FROM commission_ledger;
SELECT status,count(*) FROM transaction_commission_dispatch GROUP BY status;
-- Fail closed on the post-fix fixture, while preserving the historical audit.
DO $$
BEGIN
 IF current_database() LIKE 'ipoint_sixmonth_qa_fixed%' AND (
   (SELECT count(*) FROM qa.sales) <> 5836
   OR (SELECT count(*) FROM transaction_commission_dispatch WHERE status='COMPLETED') <> 11672
   OR (SELECT count(*) FROM commission_ledger) <> 7347
   OR EXISTS (
    SELECT 1 FROM (SELECT * FROM expected_commission WHERE amount>0) e
    FULL JOIN commission_ledger l ON l.source_reference=e.tx::text
      AND l.entry_type::text=e.kind AND l.beneficiary_id=e.beneficiary
    LEFT JOIN commission_rate_version v ON v.id=l.rate_version_id
    WHERE e.amount IS DISTINCT FROM l.amount OR l.calculation_basis IS DISTINCT FROM e.fee
      OR v.rate_value IS DISTINCT FROM e.factor OR v.market IS DISTINCT FROM 'MY'
      OR v.generation IS DISTINCT FROM l.generation
      OR v.commission_type IS DISTINCT FROM CASE WHEN e.kind='MERCHANT_RECRUITMENT_EARN'
        THEN 'MERCHANT_RECRUITMENT' ELSE 'MEMBER_CONSUMPTION' END
      OR (l.rate_snapshot->>'rateVersionId')::uuid IS DISTINCT FROM v.id
      OR (l.rate_snapshot->>'appliedFactor')::numeric IS DISTINCT FROM e.factor
      OR (l.rate_snapshot->>'unroundedAmount')::numeric IS DISTINCT FROM e.fee*e.factor
      OR (l.rate_snapshot->>'residualAmount')::numeric IS DISTINCT FROM e.fee*e.factor-e.amount
      OR (l.rate_snapshot->>'agentStatusAtSource') IS DISTINCT FROM 'ACTIVE'
   )
   OR EXISTS (SELECT FROM commission_processing_result WHERE unrounded_amount IS NOT NULL
     AND residual_amount IS DISTINCT FROM unrounded_amount-posted_amount)
 ) THEN RAISE EXCEPTION 'Commission reconciliation failed'; END IF;
END $$;
SELECT status,count(*) days,sum(processed_count) processed,sum(failed_count) failed
FROM daily_job_runs GROUP BY status;

WITH exp AS (
 SELECT plan,buyer_id,day::date AS day,reward,daily,r.id rule_id FROM expected_sale e
 LEFT JOIN LATERAL (SELECT id FROM reward_rule_versions WHERE package_reference=e.tier
   AND market_id=qa.uid('market',1) ORDER BY effective_from,id LIMIT 1) r ON true
 CROSS JOIN LATERAL generate_series(business_day+1,DATE '2027-01-31',interval '1 day') day),
act AS (SELECT a.reward_plan_id plan,a.market_local_date AS day,a.member_id buyer_id,a.amount,
  a.applied_rate,a.reward_rule_version_id,
  w.amount wallet_amount,w.member_id wallet_member FROM reward_daily_accruals a LEFT JOIN member_wallet_entries w
  ON w.reference_id=a.id::text AND w.reference_type='DAILY_REWARD_ACCRUAL' AND w.entry_type='AVAILABLE')
SELECT count(e.reward) expected_credits,count(a.amount) actual_credits,
 sum(e.reward) expected_points,sum(a.amount) actual_points,sum(a.wallet_amount) wallet_credits,
 count(*) FILTER(WHERE e.reward IS DISTINCT FROM a.amount OR e.buyer_id IS DISTINCT FROM a.buyer_id
 OR e.reward IS DISTINCT FROM a.wallet_amount OR e.buyer_id IS DISTINCT FROM a.wallet_member
 OR e.rule_id IS DISTINCT FROM a.reward_rule_version_id OR e.daily IS DISTINCT FROM a.applied_rate) accrual_mismatches
FROM exp e FULL JOIN act a USING(plan,day);
WITH expected AS (
 SELECT tx::text ref,buyer_id,reward,'PENDING' kind,'TRANSACTION' ref_type FROM expected_sale
 UNION ALL SELECT tx::text,buyer_id,reward,'PENDING_RELEASE','TRANSACTION_REWARD_PENDING_RELEASE'
 FROM expected_sale WHERE business_day<DATE '2027-01-31'),
posted AS (SELECT reference_id ref,entry_type::text kind,member_id,amount,reference_type
 FROM member_wallet_entries WHERE entry_type IN ('PENDING','PENDING_RELEASE'))
SELECT (SELECT count(*) FROM expected) expected_pending_movements,
  (SELECT count(*) FROM posted) actual_pending_movements,
  (SELECT count(DISTINCT (ref,kind)) FROM posted) distinct_pending_movements,
  count(*) FILTER(WHERE e.buyer_id IS DISTINCT FROM p.member_id OR e.reward IS DISTINCT FROM p.amount
    OR e.ref_type IS DISTINCT FROM p.reference_type) pending_movement_errors
FROM expected e FULL JOIN posted p USING(ref,kind);
-- Independent cardinalities catch joins which would multiply the same expected row.
SELECT (SELECT sum(DATE '2027-01-31'-business_day) FROM qa.sales) expected_plan_days,
  (SELECT count(*) FROM reward_daily_accruals) actual_plan_days,
  (SELECT count(DISTINCT (reward_plan_id,market_local_date)) FROM reward_daily_accruals) distinct_plan_days,
  (SELECT count(*) FROM member_wallet_entries WHERE entry_type='AVAILABLE') available_entries,
  (SELECT count(DISTINCT reference_id) FROM member_wallet_entries WHERE entry_type='AVAILABLE') distinct_available_refs,
  (SELECT count(*)-count(DISTINCT (source_reference,beneficiary_id,entry_type)) FROM commission_ledger) duplicate_earnings,
  (SELECT count(*) FROM qa.tiers t WHERE (SELECT count(*) FROM reward_rule_versions r
    WHERE r.market_id=qa.uid('market',1) AND r.package_reference=t.code)<>1) fixture_rule_errors;
WITH movement AS (
 SELECT e.*,w.member_id account_member,w.market_id account_market,
   CASE WHEN entry_type='PENDING_RELEASE' THEN -amount ELSE amount END signed_amount
 FROM member_wallet_entries e LEFT JOIN member_wallet_accounts w ON w.id=e.wallet_account_id),
running AS (SELECT *,
 sum(signed_amount) OVER (PARTITION BY wallet_account_id,(entry_type='AVAILABLE')
   ORDER BY entry_sequence ROWS UNBOUNDED PRECEDING) calculated_after FROM movement)
SELECT count(*) checked_movements, count(*) FILTER(WHERE balance_after IS DISTINCT FROM calculated_after
 OR balance_before IS DISTINCT FROM calculated_after-signed_amount
 OR member_id IS DISTINCT FROM account_member OR market_id IS DISTINCT FROM account_market
 OR entry_type NOT IN ('PENDING','AVAILABLE','PENDING_RELEASE')) wallet_movement_errors FROM running;
WITH expected AS (
 SELECT buyer_id,sum(reward*(DATE '2027-01-31'-business_day)) available,
 sum(CASE WHEN business_day=DATE '2027-01-31' THEN reward ELSE 0 END) pending FROM expected_sale GROUP BY buyer_id)
SELECT count(*) FILTER(WHERE available IS DISTINCT FROM available_balance OR pending IS DISTINCT FROM pending_balance)
 AS wallet_errors,sum(available_balance) available,sum(pending_balance) pending
FROM expected FULL JOIN member_wallet_accounts ON member_id=buyer_id;
SELECT count(*) FILTER(WHERE p.total_earned IS DISTINCT FROM e.reward*(DATE '2027-01-31'-business_day)
 OR p.status::text IS DISTINCT FROM CASE WHEN business_day=DATE '2027-01-31' THEN 'SCHEDULED' ELSE 'ACTIVE' END)
 AS plan_errors FROM expected_sale e LEFT JOIN reward_plans p ON p.id=e.plan;
SELECT count(*) FILTER (WHERE status='CONFIRMED') AS confirmed_transactions, count(*) AS transactions_total FROM transactions;
SELECT entry_type,count(*),sum(amount) FROM member_wallet_entries GROUP BY entry_type ORDER BY entry_type;
ROLLBACK;
