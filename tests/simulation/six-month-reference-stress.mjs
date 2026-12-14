import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { mock } from 'node:test';
import { ConfigService } from '../../apps/api/dist/config/config.service.js';
import { DatabaseService } from '../../apps/api/dist/database/database.service.js';
import { TransactionCommissionOutboxWorker } from '../../apps/api/dist/transaction/transaction-commission-outbox.worker.js';
import { MemberConsumptionCommissionService } from '../../apps/api/dist/domain/commission/member-consumption.service.js';
import { MerchantRecruitmentCommissionService } from '../../apps/api/dist/domain/commission/merchant-recruitment.service.js';

const concurrency = 20;
const parallel = (fn) =>
  Promise.all(Array.from({ length: concurrency }, (_, i) => fn(i)));

export async function runReferenceStress({ app, db, mode, marketId }) {
  const [source] = (
    await db.query(
      `SELECT current_database() name, count(*)::int sales, count(DISTINCT business_day)::int days FROM qa.sales`,
    )
  ).rows;
  assert.match(
    source.name,
    /^ipoint_sixmonth_qa_fixed_refs_parallel(?:_wide)?(?:_retry_refund)?$/,
  );
  assert.equal(source.sales, 5836);
  assert.equal(source.days, 184);
  const service = new DatabaseService({
    databaseUrl: {
      connectionString: process.env.DATABASE_URL,
      max: concurrency,
    },
  });
  const member = new MemberConsumptionCommissionService(service);
  const recruiter = new MerchantRecruitmentCommissionService(service);
  const workers = Array.from(
    { length: concurrency },
    () =>
      new TransactionCommissionOutboxWorker(
        service,
        app.get(ConfigService),
        member,
        recruiter,
      ),
  );
  try {
    if (mode === 'reference-retry') {
      assert.match(source.name, /_retry_refund$/);
      const { runRetries } = await import('./six-month-reference-retry.mjs');
      return await runRetries({
        app,
        db,
        service,
        marketId,
        workers,
        parallel,
      });
    }
    assert.equal(
      (await db.query('SELECT count(*) FROM commission_ledger')).rows[0].count,
      '0',
    );
    mock.timers.setTime(Date.parse('2027-02-01T04:00:00Z'));
    if (source.name.endsWith('_wide')) {
      await db.query(
        "INSERT INTO commission_reference_counters VALUES ('COM','20270201',99995)",
      );
    }
    const started = performance.now();
    const counts = await parallel(async (i) => {
      let jobs = 0;
      for (;;) {
        const batch = await workers[i].processBatchOnce();
        assert.equal(
          batch.completed,
          batch.claimed,
          'Unexpected first-attempt failure',
        );
        if (!batch.claimed) return jobs;
        jobs += batch.completed;
      }
    });
    const total = counts.reduce((a, b) => a + b, 0);
    console.log({
      concurrency,
      counts,
      total,
      seconds: (performance.now() - started) / 1000,
    });
    assert.equal(total, 11672);
    assert.ok(counts.every((c) => c > 0));
    const [result] = (
      await db.query(`SELECT count(*)::int n,count(distinct public_reference)::int refs,
      count(distinct canonical_entry_key)::int keys,
      count(distinct (source_reference,beneficiary_id,entry_type))::int economics,
      count(*) FILTER(WHERE public_reference !~ '^COM-20270201-(?!00000$)([0-9]{5}|(?!000)[0-9]{8})$')::int bad_format,
      count(*) FILTER(WHERE length(public_reference)=21)::int wide,
      (SELECT count(*) FROM transaction_commission_dispatch WHERE attempts<>1 OR status<>'COMPLETED' OR last_error IS NOT NULL)::int failed,
      sum(amount)::numeric(20,2)::text total FROM commission_ledger`)
    ).rows;
    console.log(result);
    assert.deepEqual(result, {
      n: 7347,
      refs: 7347,
      keys: 7347,
      economics: 7347,
      bad_format: 0,
      wide: source.name.endsWith('_wide') ? 7343 : 0,
      failed: 0,
      total: '1054.54',
    });
  } finally {
    await service.pool.end();
  }
}
