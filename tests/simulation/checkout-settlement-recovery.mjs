// A4c. Run through apps/api tsx against a fresh, migrated local pilot fixture.
import { fork } from 'node:child_process';
import { once, errorMonitor } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { mock } from 'node:test';
import { randomBytes, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

const url = new URL(process.env.DATABASE_URL);
assert.equal(url.hostname, '127.0.0.1');
assert.match(url.pathname, /^\/ipoint_sixmonth_qa_a4_pilot(_again)?$/);
assert.equal(new URL(process.env.REDIS_URL).hostname, '127.0.0.1');
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.AUTH_OTP_PEPPER = randomBytes(32).toString('hex');
process.env.REDEMPTION_VOUCHER_ENCRYPTION_KEY = randomBytes(32).toString('hex');
process.env.MEMBER_QR_SIGNING_SECRET = randomBytes(32).toString('hex');
const api = createRequire(
  new URL('../../apps/api/package.json', import.meta.url),
);
api('reflect-metadata');
const { Test } = api('@nestjs/testing');
const { AppModule } = await import('../../apps/api/dist/app.module.js');
const { DatabaseService } =
  await import('../../apps/api/dist/database/database.service.js');
const { TransactionService } =
  await import('../../apps/api/dist/transaction/transaction.service.js');
const { TransactionCommissionOutboxWorker } =
  await import('../../apps/api/dist/transaction/transaction-commission-outbox.worker.js');
const { JobService } =
  await import('../../apps/api/dist/daily-job/job.service.js');

const app = await Test.createTestingModule({ imports: [AppModule] }).compile();
const db = app.get(DatabaseService).pool;
const tx = app.get(TransactionService);
const jobs = app.get(JobService);
const commissions = app.get(TransactionCommissionOutboxWorker);

const { TransactionCorrectionService } =
  await import('../../apps/api/dist/transaction/transaction-correction.service.js');
const corrections = app.get(TransactionCorrectionService);
const q = async (...a) => (await db.query(...a)).rows,
  one = async (...a) => (await q(...a))[0];
const marketId = (await one("select qa.uid('market',1) id")).id;
const day = '2026-12-16',
  tomorrow = '2026-12-17';
const params = {
  marketId,
  marketTimezone: 'Asia/Kuala_Lumpur',
  localBusinessDate: day,
};
const settle = (localBusinessDate = day) =>
  jobs.processDailyAccruals({ ...params, localBusinessDate });
const mode = process.argv[2];
const fixture = await one('select current_database() name');
assert.equal(fixture.name, url.pathname.slice(1));
mock.timers.enable({
  apis: ['Date'],
  now: Date.parse(mode ? '2026-12-17T04:00:00Z' : '2026-12-15T04:00:00Z'),
});
async function waitFor(check) {
  for (let i = 0; i < 250; i++) {
    if (await check()) return;
    await sleep(20);
  }
  throw new Error('Timed out waiting for the expected lock');
}
async function worker() {
  assert.ok(process.send);
  // Pause only a local test worker between the per-plan savepoint and batch COMMIT.
  let released = 0;
  let lost = false;
  db.once('acquire', (client) => {
    const query = client.query.bind(client);
    client.query = (...args) => {
      const response = query(...args);
      if (!/^release savepoint/i.test(args[0].text ?? args[0])) return response;
      if (++released !== (mode === 'crash' ? 33 : 1)) return response;
      return response.then(async (r) => {
        if (mode === 'crash') process.exit(42);
        if (mode === 'disconnect') {
          // Drop only this fork's test settlement socket. errorMonitor
          // observes the driver event without handling it for the service.
          client.once(errorMonitor, () => {
            lost = true;
          });
          const closed = new Promise((resolve) => client.once('end', resolve));
          client.connection.stream.destroy();
          await closed;
          return r;
        }
        const resume = once(process, 'message');
        process.send({ pid: client.processID });
        await resume;
        return r;
      });
    };
  });
  if (mode === 'disconnect') {
    await assert.rejects(settle());
    assert.ok(lost);
    const original =
      await one(`select qa.uid('owner',1) owner, t.preview_session_id, t.transaction_number::text num
      from transactions t join qa.sales s using(transaction_number) where s.seq=1`);
    const receipt = await tx.confirm(
      original.owner,
      original.preview_session_id,
      {},
      'a4c-confirm-1',
      {},
    );
    assert.equal(String(receipt.transactionNumber), original.num);
    console.log('worker alive after lost connection');
  } else {
    const r = await settle();
    assert.equal(r.failedCount, 0);
    console.log('resumed', r.processedCount);
  }
}
function start(name) {
  const child = fork(fileURLToPath(import.meta.url), [name], {
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  const done = once(child, 'exit').then(([code]) => code);
  return { child, done };
}
async function main() {
  assert.equal((await one('select count(*)::int n from transactions')).n, 0);
  const shop = await one(
    "select id,qa.uid('owner',n) owner from qa.stores where n=1",
  );
  const sales = [];
  for (let n = 1; n <= 96; n++) {
    const p = await tx.createPreview(
      shop.owner,
      {
        amount: '100.00',
        memberQrToken: 'qa-sixmonth-' + n,
        marketId,
        branchId: shop.id,
      },
      randomUUID(),
      marketId,
      {},
    );
    const confirm = () =>
      tx.confirm(shop.owner, p.previewSessionId, {}, 'a4c-confirm-' + n, {});
    const r = await confirm();
    assert.equal((await confirm()).transactionNumber, r.transactionNumber);
    await db.query(
      "insert into qa.sales values ($1,'2026-12-15',$1,1,10000,$2)",
      [n, r.transactionNumber],
    );
    sales.push(confirm);
  }
  for (let i = 0; i < 200; i++) {
    const batch = await commissions.processBatchOnce();
    assert.equal(batch.claimed, batch.completed);
    if (!batch.claimed) break;
  }
  const rows = await q(
    `select t.id,t.transaction_number::text num,r.id plan,t.member_id from transactions t join reward_plans r on r.source_id=t.id order by r.member_id,r.id`,
  );
  assert.equal(rows.length, 96);
  // Synthetic legacy plan without a 0044 day pointer. No ledger edits.
  await db.query(
    'update reward_plans set next_settlement_business_date=null where id=$1',
    [rows[33].plan],
  );
  await db.query(
    `insert into reward_rule_versions(name,effective_from,reward_rate,cap_type,cap_value,minimum_reward,market_id,created_by,package_reference)
 values ('QA next day','2026-12-17 00:00:00+08',0.01,'RATIO',1,0,$1,qa.uid('admin',1),'A')`,
    [marketId],
  );
  mock.timers.setTime(Date.parse('2026-12-17T04:00:00Z'));
  const state = () =>
    one(
      `select id,status,processed_count,settlement_timezone,(select count(*)::int from reward_daily_accruals) credits from daily_job_runs where local_business_date=$1`,
      [day],
    );
  assert.equal(await start('crash').done, 42);
  const checkpoint = await state();
  assert.equal(checkpoint.processed_count, 32);
  assert.equal(checkpoint.credits, 32);
  assert.equal(checkpoint.status, 'RUNNING');
  assert.equal(checkpoint.settlement_timezone, params.marketTimezone);
  // Exercise a new market timezone between worker processes in this disposable fixture only.
  await db.query("update markets set timezone='Asia/Tokyo' where id=$1", [
    marketId,
  ]);
  await assert.rejects(settle(tomorrow), /earlier daily settlement/);
  assert.equal(await start('disconnect').done, 0);
  assert.deepEqual(await state(), checkpoint);
  const { JobSchedulerService } =
    await import('../../apps/api/dist/daily-job/job-scheduler.service.js');
  const scheduler = app.get(JobSchedulerService);
  await scheduler.ensureQueueSchema();
  await scheduler.enqueueDailyAccrualJobs();
  assert.ok(
    (
      await one(
        "select count(*)::int n from ipoint_jobs.job_queue where data->>'localBusinessDate'=$1 and state='created'",
        [day],
      )
    ).n > 0,
  );
  console.log(
    'durable checkpoint',
    checkpoint.processed_count,
    'credits',
    checkpoint.credits,
  );
  const refunds = [];
  for (const row of [rows[32], rows[95]]) {
    await corrections.requestCorrection(
      shop.owner,
      row.num,
      'REFUND',
      { reasonCode: 'TEST_RETURN' },
      randomUUID(),
    );
    const request = (
      await one('select id from correction_requests where transaction_id=$1', [
        row.id,
      ])
    ).id;
    const key = randomUUID();
    refunds.push(() => corrections.executeCorrection(request, key));
  }
  const { child, done } = start('resume');
  const signal = await Promise.race([
    once(child, 'message'),
    done.then(() => null),
  ]);
  assert.ok(signal);
  const [{ pid }] = signal;
  let replays, late, early;
  try {
    replays = Promise.all(Array.from({ length: 12 }, () => settle()));
    late = refunds[0]();
    early = await refunds[1]();
    const busy = await one(
      "select count(*)::int n from pg_stat_activity where datname=current_database() and wait_event='advisory'",
    );
    await waitFor(
      async () =>
        Number(
          (
            await one(
              'select count(*) n from pg_stat_activity where datname=current_database() and $1=any(pg_blocking_pids(pid))',
              [pid],
            )
          ).n,
        ) >= 2,
    );
    assert.ok(busy.n <= 1);
    await sales[5]();
    console.log(
      'same-market replays',
      12,
      'parent pool clients',
      db.totalCount,
    );
  } finally {
    child.send('continue');
  }
  assert.equal(await done, 0);
  for (const r of await replays) {
    assert.equal(r.jobRunId, checkpoint.id);
    assert.equal(r.processedCount + r.failedCount, 0);
  }
  assert.deepEqual(await late, await refunds[0]());
  assert.deepEqual(early, await refunds[1]());
  const final = await state();
  assert.equal(final.id, checkpoint.id);
  assert.equal(final.status, 'COMPLETED');
  assert.equal(final.processed_count, 95);
  assert.equal(final.credits, 95);
  await db.query(
    "update markets set timezone='Asia/Kuala_Lumpur' where id=$1",
    [marketId],
  );
  const next = await settle(tomorrow);
  assert.equal(next.processedCount, 94);
  assert.equal(next.failedCount, 0);
  assert.equal((await settle(tomorrow)).processedCount, 0);
  assert.equal((await settle()).processedCount, 0);
  const check = await one(
    `select count(*)::int n,count(distinct (reward_plan_id,market_local_date))::int distinct_days,
 count(*) filter(where market_timezone<>'Asia/Kuala_Lumpur' or amount<>case when market_local_date='2026-12-16' then 0.0125 else 0.01 end)::int bad,
 count(*) filter(where reward_plan_id=$1)::int legacy,
 count(*) filter(where reward_plan_id=$2)::int after_credit,
 count(*) filter(where reward_plan_id=$3)::int before_credit from reward_daily_accruals`,
    [rows[33].plan, rows[32].plan, rows[95].plan],
  );
  assert.deepEqual(check, {
    n: 189,
    distinct_days: 189,
    bad: 0,
    legacy: 2,
    after_credit: 1,
    before_credit: 0,
  });
  console.log('accruals', check);
  const money = await one(
    `select (select count(*) from correction_executions)=2 as corrections,
 (select count(*) from mcp_ledger_entries where entry_type='REFUND')=2 and
 (select available_balance from mcp_accounts where merchant_branch_id=$1)=99765 as mcp,
 (select count(*) from member_wallet_entries where entry_type='COMPENSATION')=2 and
 (select sum(available_balance)=2.115 and sum(pending_balance)=0 and sum(reversed_balance)=0.025 from member_wallet_accounts) as wallet,
 (select count(*) from commission_ledger l join transactions t on t.id::text=l.source_reference
  left join commission_ledger r on r.reversal_linkage=l.id where l.reversal_linkage is null and
  ((t.status='REFUNDED' and (r.amount is distinct from -l.amount or r.beneficiary_id<>l.beneficiary_id)) or
  (t.status='CONFIRMED' and r.id is not null)))=0 as offsets,
 (select count(*) from transaction_commission_dispatch where status='COMPLETED')=192 as dispatch,
 (select count(*) from reward_plans where next_settlement_business_date='2026-12-18' and status='ACTIVE')=94 as plans`,
    [shop.id],
  );
  console.log('accounting', money);
  for (const ok of Object.values(money)) assert.equal(ok, true);
}
try {
  if (mode) await worker();
  else await main();
} finally {
  mock.timers.reset();
  await app.close();
}
