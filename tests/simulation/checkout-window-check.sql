-- A4d. Run with ON_ERROR_STOP after the final drain, before any refund.
-- Rebuild every scheduled arrival, independently of the receipts collected.
BEGIN READ ONLY;
DO $audit$
DECLARE
  settled boolean := current_database()='ipoint_sixmonth_qa_a4_ten_load';
  wanted integer := CASE WHEN settled THEN 29055 ELSE 25055 END;
  differences bigint;
BEGIN
  IF NOT settled AND current_database()<>'ipoint_sixmonth_qa_a4_six_load' THEN
    RAISE EXCEPTION 'Expected the local A4d fixture';
  END IF;
  IF (SELECT count(*) FROM qa.sales)<>wanted
     OR (SELECT count(*) FROM transactions)<>wanted
     OR (SELECT count(*) FROM transaction_preview_sessions WHERE status='CONFIRMED')<>wanted
     OR (SELECT count(*) FROM transaction_preview_sessions)<>wanted
     OR (SELECT count(*) FROM transaction_idempotency_records)<>wanted*2
     OR (SELECT count(*) FROM transaction_idempotency_records WHERE status='COMPLETED')<>wanted*2
     OR (SELECT count(*) FROM mcp_ledger_entries)<>wanted
     OR (SELECT count(*) FROM reward_plans)<>wanted
     OR (SELECT count(*) FROM transaction_commission_dispatch)<>wanted*2
     OR EXISTS (SELECT FROM transaction_commission_dispatch
       WHERE status<>'COMPLETED' OR attempts<>1 OR last_error IS NOT NULL)
     OR (SELECT count(*) FROM reward_daily_accruals)<>(CASE WHEN settled THEN 11055 ELSE 0 END)
     OR (SELECT count(*) FROM member_wallet_entries)<>wanted+(CASE WHEN settled THEN 22110 ELSE 0 END)
  THEN RAISE EXCEPTION 'Missing or additional records in checkout window';
  END IF;

  WITH demand AS (
    SELECT k, 1+mod(k*97,10050) shop, 10000+mod(k*997,15000) cents,
      CASE WHEN settled AND k>11055 THEN DATE '2026-12-16' ELSE DATE '2026-12-15' END business_day
    FROM generate_series(1,wanted) k
  ), schedule AS (
    SELECT *, CASE WHEN k<=11055 OR (settled AND mod(k-11056,100)=0)
      THEN 1500+shop ELSE 1+mod(k*997,1500) END buyer
    FROM demand
  ), sales AS (
    SELECT s.*, t.id tx, b.id member_id, b.parent, shop.recruiter,
      round(s.cents*tier.fee/10000,2) fee, round(s.cents*tier.daily/10000,10) reward,
      (s.shop=r.store_no AND s.buyer=r.member_no AND s.cents=r.cents
       AND s.business_day=r.business_day AND t.status='CONFIRMED'
       AND shop.id=t.merchant_branch_id AND b.id=t.member_id
       AND t.purchase_amount=s.cents/100.0 AND t.reward_cap=t.purchase_amount
       AND t.daily_reward_amount=round(s.cents*tier.daily/10000,10)
       AND key.id IS NOT NULL AND j.entry_type='TRANSACTION_DEDUCTION'
       AND j.amount=round(s.cents*tier.fee/10000,2) AND j.direction='DEBIT'
       AND j.available_delta=-j.amount AND j.balance_delta=-j.amount
       AND j.mcp_account_id=m.id AND w.amount=t.daily_reward_amount
       AND w.balance_after-w.balance_before=w.amount) AS ok
    FROM schedule s LEFT JOIN qa.sales r ON r.seq=s.k
    LEFT JOIN transactions t USING(transaction_number)
    LEFT JOIN qa.members b ON b.n=s.buyer
    LEFT JOIN qa.stores shop ON shop.n=s.shop
    LEFT JOIN qa.tiers tier ON tier.code=shop.tier
    LEFT JOIN transaction_idempotency_records key ON key.transaction_id=t.id
      AND key.operation='CONFIRM' AND key.merchant_branch_id=shop.id
      AND key.preview_session_id=t.preview_session_id
      AND key.key_hash=encode(sha256(convert_to('e3-sale-'||s.k,'UTF8')),'hex')
    LEFT JOIN transaction_mcp_debits md ON md.transaction_id=t.id
    LEFT JOIN mcp_ledger_entries j ON j.id=md.mcp_ledger_entry_id
    LEFT JOIN mcp_accounts m ON m.merchant_branch_id=shop.id
    LEFT JOIN member_wallet_entries w ON w.idempotency_key='reward:tx:'||t.id
      AND w.entry_type='PENDING' AND w.member_id=b.id AND w.reference_id=t.id::text
  ), wallets AS (
    SELECT member_id, sum(CASE WHEN settled AND k<=11055 THEN reward ELSE 0 END) available,
      sum(CASE WHEN settled AND k<=11055 THEN 0 ELSE reward END) pending
    FROM sales GROUP BY member_id
  ), expected AS (
    SELECT s.tx,agent.id beneficiary,c.kind,s.fee,c.factor,round(s.fee*c.factor,2) amount
    FROM sales s LEFT JOIN qa.members g1 ON g1.n=s.parent
    CROSS JOIN LATERAL (VALUES
      (s.parent,'MEMBER_CONSUMPTION_G1_EARN',.02),
      (g1.parent,'MEMBER_CONSUMPTION_G2_EARN',.01),
      (s.recruiter,'MERCHANT_RECRUITMENT_EARN',.01)
    ) c(recipient,kind,factor)
    JOIN qa.members agent ON agent.n=c.recipient AND agent.agent
    WHERE round(s.fee*c.factor,2)>0
  ), posted AS (
    SELECT source_reference::uuid,beneficiary_id,entry_type::text,calculation_basis,
      (rate_snapshot->>'appliedFactor')::numeric,amount FROM commission_ledger
  ), unmatched AS (
    (SELECT * FROM expected EXCEPT ALL SELECT * FROM posted)
    UNION ALL
    (SELECT * FROM posted EXCEPT ALL SELECT * FROM expected)
  )
  SELECT (SELECT count(*) FROM sales WHERE ok IS NOT TRUE)
    + abs((SELECT count(*) FROM sales)-wanted)
    + (SELECT count(*) FROM wallets e FULL JOIN member_wallet_accounts a USING(member_id)
         WHERE available IS DISTINCT FROM available_balance
            OR pending IS DISTINCT FROM pending_balance OR reversed_balance<>0)
    + (SELECT count(*) FROM unmatched)
    + (SELECT count(*)-count(DISTINCT canonical_entry_key) FROM commission_ledger)
    + (SELECT count(*)-count(DISTINCT public_reference) FROM commission_ledger)
  INTO differences;
  IF differences<>0 THEN RAISE EXCEPTION 'A4d mismatches %', differences; END IF;
  RAISE NOTICE 'Matched % scheduled purchases, wallet balances, debits and commissions',wanted;
END $audit$;
COMMIT;
