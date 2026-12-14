import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { randomUUID } from 'node:crypto';
import { TransactionCorrectionService } from '../../apps/api/dist/transaction/transaction-correction.service.js';
import { JobService } from '../../apps/api/dist/daily-job/job.service.js';
import { MemberConsumptionCommissionService } from '../../apps/api/dist/domain/commission/member-consumption.service.js';
import { MerchantRecruitmentCommissionService } from '../../apps/api/dist/domain/commission/merchant-recruitment.service.js';
import { runRefund } from './six-month-refund.mjs';

// Exercise distinct corrections competing for the same day's COM counter.
export async function runConcurrentRefunds({ app, db }) {
  assert.equal(
    (await db.query('select current_database() name')).rows[0].name,
    'ipoint_sixmonth_qa_fixed_refs_parallel_batch',
  );
  mock.timers.setTime(Date.parse('2027-02-01T04:00:00Z'));
  const corrections = app.get(TransactionCorrectionService);
  const { rows: sales } =
    await db.query(`SELECT qa.uid('owner',s.store_no) owner,t.transaction_number::text number,t.id
    FROM qa.sales s JOIN transactions t USING(transaction_number)
    WHERE business_day<DATE '2027-01-31' AND (SELECT count(*) FROM commission_ledger WHERE source_reference=t.id::text)=3
    ORDER BY s.seq LIMIT 20`);
  assert.equal(sales.length, 20);
  const balances = async () =>
    (
      await db.query(`SELECT (SELECT sum(available_balance) FROM member_wallet_accounts) points,
    (SELECT sum(available_balance) FROM mcp_accounts) mcp`)
    ).rows[0];
  const before = await balances();
  await Promise.all(
    sales.map((s) =>
      corrections.requestCorrection(
        s.owner,
        s.number,
        'REFUND',
        { reasonCode: 'TEST_RETURN' },
        randomUUID(),
      ),
    ),
  );
  const { rows: requests } = await db.query(
    'SELECT id FROM correction_requests WHERE transaction_id=ANY($1::uuid[])',
    [sales.map((s) => s.id)],
  );
  assert.equal(requests.length, 20);
  const keys = requests.map(() => randomUUID());
  const execute = () =>
    Promise.all(
      requests.map((r, i) => corrections.executeCorrection(r.id, keys[i])),
    );
  const results = await execute();
  const after = await balances();
  assert.deepEqual(await execute(), results);
  assert.deepEqual(await balances(), after);
  const [result] = (
    await db.query(
      `WITH returned AS (
    SELECT s.cents*tr.daily/10000*(DATE '2027-01-31'-s.business_day) points,round(s.cents*tr.fee/10000,2) fee
    FROM qa.sales s JOIN transactions t USING(transaction_number) JOIN qa.stores b ON b.n=s.store_no
    JOIN qa.tiers tr ON tr.code=b.tier WHERE t.id=ANY($1::uuid[]) AND t.status='REFUNDED')
    SELECT (SELECT count(*) FROM returned)::int refunds,
      (SELECT sum(points) FROM returned)=$2::numeric-$3::numeric AS wallet,
      (SELECT sum(fee) FROM returned)=$4::numeric-$5::numeric AS mcp,
      count(*)::int reversals,count(distinct c.reversal_linkage)::int originals,
      bool_and(c.amount=-l.amount AND c.beneficiary_id=l.beneficiary_id AND c.rate_snapshot=l.rate_snapshot AND c.rate_version_id=l.rate_version_id) exact,
      sum(l.amount+c.amount)::numeric(20,2)::text net,
      (SELECT count(distinct public_reference) FROM commission_ledger)::int refs
    FROM commission_ledger c JOIN commission_ledger l ON l.id=c.reversal_linkage
    WHERE l.source_reference::uuid=ANY($1::uuid[])`,
      [
        sales.map((s) => s.id),
        before.points,
        after.points,
        after.mcp,
        before.mcp,
      ],
    )
  ).rows;
  console.log(result);
  assert.deepEqual(result, {
    refunds: 20,
    wallet: true,
    mcp: true,
    reversals: 60,
    originals: 60,
    exact: true,
    net: '0.00',
    refs: 7407,
  });
}

export async function runRetries({
  app,
  db,
  service,
  marketId,
  workers,
  parallel,
}) {
  const name = (await db.query('select current_database() name')).rows[0].name;
  assert.match(
    name,
    /^ipoint_sixmonth_qa_fixed_refs_parallel(?:_wide)?_retry_refund$/,
  );
  mock.timers.setTime(Date.parse('2027-02-01T04:00:00Z'));
  const [sale] = (
    await db.query(`SELECT source_reference id FROM commission_ledger
    GROUP BY source_reference HAVING count(*)=3 ORDER BY 1 LIMIT 1`)
  ).rows;
  const identity = async () =>
    (
      await db.query(
        `SELECT id,public_reference,amount,processing_id FROM commission_ledger
      WHERE source_reference=$1 ORDER BY id`,
        [sale.id],
      )
    ).rows;
  const before = await identity();
  const member = new MemberConsumptionCommissionService(service);
  const merchant = new MerchantRecruitmentCommissionService(service);
  const ids = await parallel(async () => [
    (await member.processMemberConsumption(sale.id)).processingId,
    (await merchant.processMerchantRecruitment(sale.id)).processingId,
  ]);
  assert.equal(new Set(ids.flat()).size, 2);
  assert.deepEqual(await identity(), before);
  // Simulate a lost acknowledgement. The source posting is already durable.
  const leases = await db.query(
    `UPDATE transaction_commission_dispatch SET status='PROCESSING',
    locked_at=now()-interval '10 minutes',locked_by=gen_random_uuid(),completed_at=NULL
    WHERE transaction_id=$1 AND status='COMPLETED'`,
    [sale.id],
  );
  assert.equal(leases.rowCount, 2);
  const batches = await parallel((i) => workers[i].processBatchOnce());
  assert.equal(
    batches.reduce((s, r) => s + r.completed, 0),
    2,
  );
  assert.deepEqual(await identity(), before);
  assert.equal(
    (
      await db.query(
        `SELECT count(*) FROM transaction_commission_dispatch
    WHERE transaction_id=$1 AND status='COMPLETED' AND attempts=2`,
        [sale.id],
      )
    ).rows[0].count,
    '2',
  );
  console.log(
    'concurrent same-source calls and recovered leases',
    ids.length * 2,
    leases.rowCount,
  );
  await runRefund({
    app,
    db,
    jobs: new JobService(service),
    marketId,
    parallel,
  });
  const [totals] = (
    await db.query(`SELECT count(*)::int n,count(distinct public_reference)::int refs,
    count(distinct canonical_entry_key)::int keys,count(distinct reversal_linkage)::int reversed,
    count(*) FILTER(WHERE public_reference !~ '^COM-20270201-(?!00000$)([0-9]{5}|(?!000)[0-9]{8})$')::int invalid,
    count(*) FILTER(WHERE length(public_reference)=21)::int wide,
    (sum(amount) FILTER (WHERE reversal_linkage IS NULL))::numeric(20,2)::text gross,
    sum(amount)::numeric(20,2)::text net FROM commission_ledger`)
  ).rows;
  console.log(totals);
  assert.deepEqual(totals, {
    n: 7350,
    refs: 7350,
    keys: 7350,
    reversed: 3,
    invalid: 0,
    wide: name.endsWith('_wide_retry_refund') ? 7346 : 0,
    gross: '1054.54',
    net: '1054.09',
  });
}
