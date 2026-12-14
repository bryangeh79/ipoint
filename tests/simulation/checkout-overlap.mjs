// Local A4b workload. Drive next-day sales through the normal checkout service
// while the previous day's plans settle in the same application pool.
import { mock } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

export async function overlapScenario({
  app,
  db,
  tx,
  marketId,
  one,
  q,
  flow,
  stats,
  control,
}) {
  assert.equal(
    (await one('select current_database() db')).db,
    control
      ? 'ipoint_sixmonth_qa_a4_six_load'
      : 'ipoint_sixmonth_qa_a4_ten_load',
  );
  assert.equal(db.options.max, 10);
  const { JobService } =
    await import('../../apps/api/dist/daily-job/job.service.js');
  const jobs = app.get(JobService);
  const params = {
    marketId,
    marketTimezone: 'Asia/Kuala_Lumpur',
    localBusinessDate: '2026-12-16',
  };
  const opening = await one(
    `
    SELECT count(*)::int plans, count(distinct t.member_id)::int buyers,
      sum(t.daily_reward_amount) reserved, (select sum(pending_balance) from member_wallet_accounts) pending,
      (select sum(available_balance) from member_wallet_accounts) available
    FROM transactions t JOIN transaction_reward_links l ON l.transaction_id=t.id
    JOIN reward_plans r ON r.id=l.reward_plan_id WHERE r.next_settlement_business_date=$1
    AND r.status='SCHEDULED'`,
    [params.localBusinessDate],
  );
  assert.equal(opening.plans, 11055);
  assert.equal(opening.buyers, 10050);
  assert.equal(opening.reserved, opening.pending);
  assert.equal(Number(opening.available), 0);
  const previous = new Set(
    (
      await q(
        "select distinct s.member_no from qa.sales s join transactions t using(transaction_number) join qa.members m on m.id=t.member_id and m.n=s.member_no where t.reward_start_business_date='2026-12-16'",
      )
    ).map((r) => r.member_no),
  );
  assert.equal(previous.size, opening.buyers);
  const active = new Map(),
    matched = new Set();
  // Keep sampling independent of the saturated application pool.
  const observer = new db.constructor({
    connectionString: process.env.DATABASE_URL,
    max: 1,
    options: '-c default_transaction_read_only=on',
  });
  const clock = Date.parse('2026-12-16T04:00:00Z');
  mock.timers.enable({ apis: ['Date'], now: clock });
  const started = performance.now();
  const advance = setInterval(
    () => mock.timers.setTime(clock + Math.floor(performance.now() - started)),
    50,
  );
  const buckets = { before: [], during: [], after: [] },
    returning = [],
    retries = [],
    timeouts = [];
  let phase = 'before',
    samplePeak = 0,
    settling = false,
    jobStart,
    jobEnd,
    first;
  const blocked = new Set(),
    walletWaits = new Set(),
    job = { wait: 0 };
  const run = () => jobs.processDailyAccruals(params);
  async function observeLocks() {
    while (settling) {
      const owners = new Map(
        [...active.values()].map((order) => [order.timing.pid, order]),
      );
      const { rows } = await observer.query(
        `SELECT pid, query_start::text, query ILIKE '%member_wallet_accounts%' AS wallet
        FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'
        AND $1::integer=ANY(pg_blocking_pids(pid))`,
        [job.pid],
      );
      samplePeak = Math.max(samplePeak, rows.length);
      for (const r of rows) {
        const id = r.pid + '-' + r.query_start;
        blocked.add(id);
        if (r.wallet) {
          walletWaits.add(id);
          const order = owners.get(r.pid);
          if (
            order &&
            active.get(order.k) === order &&
            order.timing.pid === r.pid &&
            previous.has(order.buyer)
          )
            matched.add(order.k);
        }
      }
      await sleep(250);
    }
  }
  async function settle() {
    if (control) return;
    await sleep(60000);
    phase = 'during';
    settling = true;
    jobStart = performance.now();
    const task = flow.run(job, run).finally(() => {
      settling = false;
      jobEnd = performance.now();
      phase = 'after';
    });
    [first] = await Promise.all([task, observeLocks()]);
    const duration = (jobEnd - jobStart) / 1000;
    console.log(
      'daily',
      JSON.stringify({
        opening,
        duration,
        processed: first.processedCount,
        failed: first.failedCount,
        blocked: blocked.size,
        walletWaits: walletWaits.size,
        samplePeak,
      }),
    );
    assert.equal(first.failedCount, 0);
    assert.equal(first.processedCount, opening.plans);
  }
  return {
    settle,
    enter(k, buyer, timing) {
      timing.pid = undefined;
      active.set(k, { k, buyer, timing });
    },
    leave(k) {
      active.delete(k);
    },
    record(t, ms, buyer) {
      const window =
        t < jobStart || !jobStart
          ? 'before'
          : !jobEnd || t < jobEnd
            ? 'during'
            : 'after';
      buckets[window].push(ms);
      if (previous.has(buyer)) returning.push(ms);
    },
    failed(error, order) {
      if ((error.cause?.code ?? error.code) !== '55P03') return false;
      timeouts.push({
        phase,
        ms: performance.now() - order.t,
        repeat: previous.has(order.buyer),
      });
      retries.push(order);
      return true;
    },
    async recover() {
      let recovered = 0;
      const delay = [];
      const counts = {};
      for (const { phase } of timeouts)
        counts[phase] = (counts[phase] ?? 0) + 1;
      for (const { k, buyer, shop, cents, preview, t } of retries) {
        const key = 'e3-sale-' + k;
        const hash = createHash('sha256').update(key).digest('hex');
        const prior = await one(
          "SELECT count(*)::int n FROM transaction_idempotency_records WHERE operation='CONFIRM' AND merchant_branch_id=$1 AND key_hash=$2",
          [shop.id, hash],
        );
        assert.equal(prior.n, 0);
        const confirm = () =>
          tx.confirm(shop.owner, preview.previewSessionId, {}, key, {});
        const r = await confirm();
        delay.push(performance.now() - t);
        assert.equal((await confirm()).transactionNumber, r.transactionNumber);
        await db.query(
          "insert into qa.sales values ($1,'2026-12-16',$2,$3,$4,$5)",
          [k, buyer, shop.n, cents, r.transactionNumber],
        );
        recovered++;
      }
      const byPhase = Object.fromEntries(
        Object.entries(buckets).map(([key, a]) => [
          key,
          { n: a.length, ms: stats(a) },
        ]),
      );
      console.log(
        'overlap',
        JSON.stringify({
          byPhase,
          returningSuccess: returning.length,
          returningMs: stats(returning),
          firstTimeouts: counts,
          matchedWalletOrders: matched.size,
          matchedTimeouts: retries.filter((order) => matched.has(order.k))
            .length,
          returningTimeouts: timeouts.filter((r) => r.repeat).length,
          timeoutMs: stats(timeouts.map((r) => r.ms)),
          recovered,
          delayedRetryMs: stats(delay),
        }),
      );
      return recovered;
    },
    async repeat() {
      if (control) {
        assert.equal(
          (await one('select count(*)::int n from daily_job_runs')).n,
          0,
        );
        return;
      }
      const state = () =>
        one(
          'SELECT (select count(*) from member_wallet_entries) entries,(select count(*) from reward_daily_accruals) accruals',
        );
      const before = await state(),
        second = await run();
      assert.equal(second.jobRunId, first.jobRunId);
      assert.equal(second.failedCount + second.processedCount, 0);
      assert.deepEqual(await state(), before);
      assert.equal(
        (
          await one('select status from daily_job_runs where id=$1', [
            first.jobRunId,
          ])
        ).status,
        'COMPLETED',
      );
      console.log('repeat', before);
    },
    async close() {
      clearInterval(advance);
      mock.timers.reset();
      await observer.end();
    },
  };
}
