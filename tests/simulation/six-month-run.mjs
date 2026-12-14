// Build the workspace and apply six-month-fixture.sql to a fresh migrated QA DB first.
import { createRequire } from 'node:module';
import { mock } from 'node:test';
import { randomBytes, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

const url = new URL(process.env.DATABASE_URL);
assert.equal(url.hostname, '127.0.0.1');
assert.match(url.pathname, /^\/ipoint_sixmonth_qa\w*$/);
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
const start = Date.parse('2026-08-01T04:00:00Z');
const days = 184; // August through January inclusive
const date = (day) => new Date(start + day * 86400000);
let state = 20261213;
function roll(max) {
  state = (Math.imul(1664525, state) + 1013904223) >>> 0;
  return Math.floor((state / 4294967296) * max);
}
const entries = [];
for (let day = 0; day < days; day++) {
  const count = 24 + roll(17);
  const sales = [];
  for (let i = 0; i < count; i++) {
    sales.push({
      buyer: 1 + roll(1500),
      store: 1 + roll(150),
      cents: 100 + roll(24901),
    });
  }
  entries.push(sales);
}
const marketId = (await db.query("SELECT qa.uid('market',1) id")).rows[0].id;
const owners = (
  await db.query("SELECT n, qa.uid('owner',n) owner FROM qa.stores ORDER BY n")
).rows;
const mode = process.argv[2];
const runId = randomUUID();
assert.ok(
  [
    'sales',
    'settle',
    'repeat-settlement',
    'probe',
    'refund',
    'cap',
    'reference-stress',
    'reference-retry',
    'reference-refunds',
  ].includes(mode),
);
const settlementMode = mode === 'settle' || mode === 'repeat-settlement';
let settlementLock;
mock.timers.enable({
  apis: ['Date'],
  now: mode === 'probe' ? Date.now() : start,
});
try {
  if (mode === 'reference-refunds') {
    const { runConcurrentRefunds } =
      await import('./six-month-reference-retry.mjs');
    await runConcurrentRefunds({ app, db });
  }
  if (mode === 'reference-stress' || mode === 'reference-retry') {
    const { runReferenceStress } =
      await import('./six-month-reference-stress.mjs');
    await runReferenceStress({ app, db, mode, marketId });
  }
  if (mode === 'cap') {
    const { runNaturalCaps } = await import('./six-month-cap.mjs');
    await runNaturalCaps({ db, tx, jobs, owners, marketId, start });
  }
  if (mode === 'refund') {
    mock.timers.setTime(date(days).getTime());
    const { runRefund } = await import('./six-month-refund.mjs');
    await runRefund({ app, db, jobs, marketId });
  }
  if (mode === 'probe') {
    const { runProbes } = await import('./six-month-probes.mjs');
    await runProbes({ app, db, tx, commissions, owners, marketId });
  }
  if (settlementMode) {
    settlementLock = await db.connect();
    const { rows } = await settlementLock.query(
      'SELECT pg_try_advisory_lock(20261213) acquired',
    );
    if (!rows[0].acquired)
      throw new Error('Another QA settlement runner owns this run');
    if (mode === 'repeat-settlement') {
      const { rows } = await settlementLock.query(
        "SELECT count(*)::integer n FROM daily_job_runs WHERE market_id=$1 AND status='COMPLETED' AND failed_count=0 AND local_business_date BETWEEN '2026-08-01' AND '2027-01-31'",
        [marketId],
      );
      assert.equal(
        rows[0].n,
        days,
        'Complete the full settlement before repeating it',
      );
    }
  }
  let seq = 0;
  const completed = new Set(
    (await db.query('SELECT seq FROM qa.sales')).rows.map((r) => r.seq),
  );
  for (let day = 0; (mode === 'sales' || settlementMode) && day < days; day++) {
    const time = date(day);
    mock.timers.setTime(time.getTime());
    const businessDay = time.toISOString().slice(0, 10);
    if (mode === 'sales') {
      for (const sale of entries[day]) {
        seq++;
        if (completed.has(seq)) continue;
        const amount = (sale.cents / 100).toFixed(2);
        const owner = owners[sale.store - 1].owner;
        const input = {
          amount,
          memberQrToken: 'qa-sixmonth-' + sale.buyer,
          marketId,
        };
        const preview = await tx.createPreview(
          owner,
          input,
          'qa-preview-' + runId + '-' + seq,
          marketId,
          {},
        );
        const confirm = () =>
          tx.confirm(
            owner,
            preview.previewSessionId,
            {},
            'qa-confirm-' + seq,
            {},
          );
        const receipt = await confirm();
        if (seq % 101 === 0)
          assert.equal(
            (await confirm()).transactionNumber,
            receipt.transactionNumber,
          );
        await db.query('INSERT INTO qa.sales VALUES ($1,$2,$3,$4,$5,$6)', [
          seq,
          businessDay,
          sale.buyer,
          sale.store,
          sale.cents,
          receipt.transactionNumber,
        ]);
      }
      let batch;
      do {
        batch = await commissions.processBatchOnce();
        if (batch.completed < batch.claimed)
          console.log('dispatch incomplete', businessDay, batch);
      } while (batch.claimed);
    } else {
      if (day > 0) {
        const previous = date(day - 1)
          .toISOString()
          .slice(0, 10);
        const { rows } = await db.query(
          'SELECT count(*)::int n FROM qa.sales WHERE business_day=$1',
          [previous],
        );
        assert.equal(
          rows[0].n,
          entries[day - 1].length,
          'Complete earlier checkouts before settlement',
        );
      }
      const result = await jobs.processDailyAccruals({
        marketId,
        marketTimezone: 'Asia/Kuala_Lumpur',
        localBusinessDate: businessDay,
      });
      if (result.failedCount)
        throw new Error(
          businessDay +
            ': ' +
            JSON.stringify(result.results.find((r) => r.error)),
        );
      if (mode === 'repeat-settlement') assert.equal(result.processedCount, 0);
    }
    if (day % 10 === 0 || day === days - 1) console.log(mode, businessDay, seq);
  }
} finally {
  settlementLock?.release(true);
  mock.timers.reset();
  await app.close();
}
