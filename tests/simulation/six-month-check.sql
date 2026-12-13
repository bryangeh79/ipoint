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
 OR j.available_delta IS DISTINCT FROM -e.fee OR p.cap_amount IS DISTINCT FROM e.price
 OR t.service_fee_rate IS DISTINCT FROM tier.fee OR t.estimated_mcp_debit IS DISTINCT FROM e.fee
 OR t.daily_reward_amount IS DISTINCT FROM e.reward) snapshot_or_journal_errors
FROM expected_sale e JOIN qa.stores s ON s.n=e.store_no JOIN qa.tiers tier ON tier.code=s.tier
LEFT JOIN transactions tr ON tr.id=e.tx LEFT JOIN transaction_preview_sessions t ON t.id=tr.preview_session_id
LEFT JOIN transaction_mcp_debits md ON md.transaction_id=e.tx LEFT JOIN mcp_ledger_entries j ON j.id=md.mcp_ledger_entry_id
LEFT JOIN reward_plans p ON p.id=e.plan;

SELECT min(n) min_sales_day,max(n) max_sales_day FROM (SELECT count(*) n FROM qa.sales GROUP BY business_day) d;
WITH RECURSIVE tree AS (
 SELECT n,1 AS depth FROM qa.members WHERE parent IS NULL UNION ALL
 SELECT m.n,t.depth+1 FROM tree t JOIN qa.members m ON m.parent=t.n)
SELECT count(*) members,max(depth) levels,(SELECT count(*) FROM qa.members WHERE agent) agents FROM tree;

WITH expected AS (
 SELECT store_id,100000-sum(fee) closing FROM expected_sale GROUP BY store_id)
SELECT count(*) FILTER(WHERE available_balance<>closing OR total_balance<>closing) mcp_balance_errors
FROM expected JOIN mcp_accounts ON merchant_branch_id=store_id;

CREATE TEMP VIEW expected_commission AS
SELECT e.tx,e.business_day,a.id beneficiary, k.kind, round(e.fee*k.factor*
  CASE WHEN e.business_day >= DATE '2026-11-01' THEN 2 ELSE 1 END,2) amount
FROM expected_sale e LEFT JOIN qa.members g1 ON g1.n=e.parent
CROSS JOIN LATERAL (VALUES (e.parent,'MEMBER_CONSUMPTION_G1_EARN',.01),
  (g1.parent,'MEMBER_CONSUMPTION_G2_EARN',.005),(e.recruiter,'MERCHANT_RECRUITMENT_EARN',.005)) k(recipient,kind,factor)
JOIN qa.members a ON a.n=k.recipient AND a.agent;
WITH exp AS (SELECT * FROM expected_commission WHERE amount>0),
actual AS (SELECT source_reference::uuid tx,beneficiary_id beneficiary,entry_type kind,amount FROM commission_ledger)
SELECT CASE WHEN s.business_day >= DATE '2026-11-01' THEN 'changed' ELSE 'baseline' END period,
 count(e.amount) expected_lines,count(a.amount) actual_lines,
 count(*) FILTER(WHERE e.amount IS DISTINCT FROM a.amount) mismatches,
 sum(coalesce(e.amount,0)) expected_myr,sum(coalesce(a.amount,0)) actual_myr,
 sum(coalesce(a.amount,0)-coalesce(e.amount,0)) actual_minus_expected
FROM exp e FULL JOIN actual a USING(tx,beneficiary,kind) LEFT JOIN expected_sale s ON s.tx=coalesce(e.tx,a.tx) GROUP BY 1 ORDER BY 1;
SELECT count(*) lines,count(*) FILTER(WHERE (rate_snapshot->>'residualAmount')::numeric
 IS DISTINCT FROM ((rate_snapshot->>'unroundedAmount')::numeric-amount)) residual_errors FROM commission_ledger;
SELECT status,count(*) FROM transaction_commission_dispatch GROUP BY status;
SELECT status,count(*) days,sum(processed_count) processed,sum(failed_count) failed
FROM daily_job_runs GROUP BY status;

WITH exp AS (
 SELECT plan,buyer_id,day::date AS day,reward,daily,r.id rule_id FROM expected_sale e
 JOIN reward_rule_versions r ON r.package_reference=e.tier AND r.market_id=qa.uid('market',1)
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
 SELECT buyer_id,sum(reward*(DATE '2027-01-31'-business_day)) available,
 sum(CASE WHEN business_day=DATE '2027-01-31' THEN reward ELSE 0 END) pending FROM expected_sale GROUP BY buyer_id)
SELECT count(*) FILTER(WHERE available IS DISTINCT FROM available_balance OR pending IS DISTINCT FROM pending_balance)
 AS wallet_errors,sum(available_balance) available,sum(pending_balance) pending
FROM expected FULL JOIN member_wallet_accounts ON member_id=buyer_id;
SELECT count(*) FILTER(WHERE p.total_earned IS DISTINCT FROM e.reward*(DATE '2027-01-31'-business_day)
 OR p.status::text IS DISTINCT FROM CASE WHEN business_day=DATE '2027-01-31' THEN 'SCHEDULED' ELSE 'ACTIVE' END)
 AS plan_errors FROM expected_sale e LEFT JOIN reward_plans p ON p.id=e.plan;
SELECT count(*) AS confirmed_transactions FROM transactions;
SELECT entry_type,count(*),sum(amount) FROM member_wallet_entries GROUP BY entry_type ORDER BY entry_type;
ROLLBACK;
