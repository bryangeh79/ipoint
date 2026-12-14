import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { TransactionCorrectionService } from '../../apps/api/dist/transaction/transaction-correction.service.js';

// Run on a copy of the reconciled database so the original six-month result stays reproducible.
export async function runRefund({
  app,
  db,
  jobs,
  marketId,
  parallel = async (fn) => [await fn()],
}) {
  assert.match(
    (await db.query('select current_database() name')).rows[0].name,
    /_refund$/,
  );
  const {
    rows: [sale],
  } = await db.query(`
    SELECT t.id,t.transaction_number::text AS number,t.member_id,t.merchant_branch_id,
           qa.uid('owner',e.store_no) AS owner, round(e.cents*tier.fee/10000,2) AS fee, rp.id AS plan,
           (e.cents*tier.daily/10000*(DATE '2027-01-31'-e.business_day))::numeric(38,10) AS issued
    FROM qa.sales e JOIN qa.stores s ON s.n=e.store_no JOIN qa.tiers tier ON tier.code=s.tier
    JOIN transactions t ON t.transaction_number=e.transaction_number
    JOIN reward_plans rp ON rp.source_id=t.id
    WHERE rp.total_earned>0 AND e.business_day < DATE '2026-11-01' AND
      (SELECT count(*) FROM commission_ledger c WHERE c.source_reference=t.id::text)=3
    ORDER BY e.seq LIMIT 1`);
  assert.ok(sale);
  const corrections = app.get(TransactionCorrectionService);
  const balances = async () =>
    (
      await db.query(
        `SELECT w.available_balance AS points,
    w.pending_balance AS pending,m.available_balance AS mcp
    FROM member_wallet_accounts w CROSS JOIN mcp_accounts m
    WHERE w.member_id=$1 AND m.merchant_branch_id=$2`,
        [sale.member_id, sale.merchant_branch_id],
      )
    ).rows[0];
  const before = await balances();
  const requestKey = randomUUID();
  const request = () =>
    corrections.requestCorrection(
      sale.owner,
      sale.number,
      'REFUND',
      { reasonCode: 'TEST_RETURN' },
      requestKey,
    );
  const requested = await request();
  assert.deepEqual(await balances(), before);
  const {
    rows: [correction],
  } = await db.query(
    'SELECT id FROM correction_requests WHERE transaction_id=$1',
    [sale.id],
  );
  const executionKey = randomUUID();
  const executions = await parallel(() =>
    corrections.executeCorrection(correction.id, executionKey),
  );
  const [executed] = executions;
  for (const result of executions) assert.deepEqual(result, executed);
  const after = await balances();
  const {
    rows: [checks],
  } = await db.query(
    `SELECT $1::numeric-$2::numeric=$3::numeric AS points,
    $4::numeric-$5::numeric=$6::numeric AS mcp,
    (SELECT count(DISTINCT c.id) FROM commission_ledger c JOIN commission_ledger rev ON rev.reversal_linkage=c.id
      WHERE c.source_reference=$7 AND rev.amount=-c.amount AND rev.beneficiary_id=c.beneficiary_id
      AND rev.rate_version_id=c.rate_version_id AND rev.market=c.market AND rev.currency=c.currency
      AND rev.rate_snapshot=c.rate_snapshot AND rev.calculation_basis=c.calculation_basis
      AND rev.entry_type='REFUND_COMPENSATION') AS reversed`,
    [
      before.points,
      after.points,
      sale.issued,
      after.mcp,
      before.mcp,
      sale.fee,
      sale.id,
    ],
  );
  assert.deepEqual(checks, { points: true, mcp: true, reversed: '3' });
  assert.equal(before.pending, after.pending);
  const postingIds = async () =>
    (
      await db.query(
        `SELECT x.id execution,x.mcp_ledger_entry_id mcp,x.wallet_ledger_entry_id wallet,
       (SELECT array_agg(id ORDER BY id) FROM commission_ledger WHERE source_reference=$2) commission,
       (SELECT array_agg(id ORDER BY id) FROM member_wallet_entries
        WHERE reference_id=$1::uuid::text AND reference_type='TRANSACTION_CORRECTION') wallet_rows
     FROM correction_executions x WHERE x.correction_request_id=$1::uuid`,
        [correction.id, sale.id],
      )
    ).rows;
  const originalPosts = await postingIds();
  assert.equal(originalPosts.length, 1);
  assert.deepEqual(originalPosts[0].wallet_rows, [originalPosts[0].wallet]);
  assert.ok(originalPosts[0].mcp);
  const [compensation] = (
    await db.query(
      `SELECT NOT s.consumed AS source_released,
         m.entry_type='REFUND' AND m.direction='CREDIT' AND m.reversal_of_entry_id=d.mcp_ledger_entry_id
           AND m.mcp_account_id=d.mcp_account_id AND m.amount=$2 AND m.balance_delta=$2
           AND m.available_delta=$2 AS mcp_restored,
         w.entry_type='COMPENSATION' AND w.member_id=$3 AND w.amount=$4
           AND w.balance_before-w.balance_after=$4 AS wallet_reversed
       FROM correction_executions x
       JOIN transaction_mcp_debits d ON d.transaction_id=x.transaction_id
       JOIN reward_sources s ON s.id=x.reward_source_id
       JOIN mcp_ledger_entries m ON m.id=x.mcp_ledger_entry_id
       JOIN member_wallet_entries w ON w.id=x.wallet_ledger_entry_id
       WHERE x.correction_request_id=$1`,
      [correction.id, sale.fee, sale.member_id, sale.issued],
    )
  ).rows;
  assert.deepEqual(compensation, {
    source_released: true,
    mcp_restored: true,
    wallet_reversed: true,
  });
  assert.deepEqual(await request(), requested);
  assert.deepEqual(
    await corrections.executeCorrection(correction.id, executionKey),
    executed,
  );
  assert.deepEqual(await postingIds(), originalPosts);
  assert.deepEqual(await balances(), after);
  const [ledger] = (
    await db.query(
      `SELECT t.status transaction_status,rp.status plan_status,
      (SELECT count(*)::integer FROM commission_ledger c WHERE c.source_reference=t.id::text) lines,
      (SELECT sum(c.amount)=0 FROM commission_ledger c WHERE c.source_reference=t.id::text) net_zero
     FROM transactions t JOIN reward_plans rp ON rp.source_id=t.id WHERE t.id=$1`,
      [sale.id],
    )
  ).rows;
  assert.deepEqual(ledger, {
    transaction_status: 'REFUNDED',
    plan_status: 'REVERSED',
    lines: 6,
    net_zero: true,
  });
  const nextDay = {
    marketId,
    marketTimezone: 'Asia/Kuala_Lumpur',
    localBusinessDate: '2027-02-01',
  };
  const dailyResults = await parallel(() => jobs.processDailyAccruals(nextDay));
  assert.equal(new Set(dailyResults.map((r) => r.jobRunId)).size, 1);
  assert.ok(dailyResults.every((r) => r.failedCount === 0));
  assert.equal(dailyResults.filter((r) => r.processedCount !== 0).length, 1);
  const followingDay = dailyResults.find((r) => r.processedCount !== 0);
  assert.equal(followingDay.failedCount, 0);
  assert.equal(followingDay.processedCount, 5835);
  const repeatedDay = await jobs.processDailyAccruals(nextDay);
  assert.equal(repeatedDay.processedCount, 0);
  assert.equal(repeatedDay.failedCount, 0);
  const [following] = (
    await db.query(
      `SELECT count(*)::integer credits,
       count(*) FILTER (WHERE reward_plan_id=$1)::integer refunded_plan_credits
     FROM reward_daily_accruals WHERE market_local_date='2027-02-01'`,
      [sale.plan],
    )
  ).rows;
  assert.deepEqual(following, { credits: 5835, refunded_plan_credits: 0 });
  // Independently sum each remaining sale's daily amount from fixture inputs.
  const [closing] = (
    await db.query(
      `WITH expected AS (
         SELECT m.id, sum(CASE WHEN t.id=$1 THEN 0 ELSE
           s.cents*tier.daily/10000*(DATE '2027-02-01'-s.business_day) END) AS available
         FROM qa.sales s JOIN transactions t USING(transaction_number)
         JOIN qa.members m ON m.n=s.member_no JOIN qa.stores b ON b.n=s.store_no
         JOIN qa.tiers tier ON tier.code=b.tier GROUP BY m.id)
       SELECT sum(w.available_balance) available,sum(w.pending_balance) pending,
         sum(w.reversed_balance) reversed,
         count(*) FILTER (WHERE w.available_balance IS DISTINCT FROM e.available
           OR w.pending_balance IS DISTINCT FROM 0
           OR w.reversed_balance IS DISTINCT FROM CASE WHEN e.id=$2 THEN $3::numeric ELSE 0 END
         )::integer AS mismatches
       FROM expected e FULL JOIN member_wallet_accounts w ON w.member_id=e.id`,
      [sale.id, sale.member_id, sale.issued],
    )
  ).rows;
  assert.equal(closing.mismatches, 0);
  console.log(
    'Full refund and replay',
    JSON.stringify({
      number: sale.number,
      concurrentExecutions: executions.length,
      concurrentJobCalls: dailyResults.length,
      issued: sale.issued,
      fee: sale.fee,
      checks,
      ledger,
      following,
      closing,
      before,
      after,
    }),
  );
}
