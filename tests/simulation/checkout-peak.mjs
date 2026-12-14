// E3 service-level workload. Build API, migrate and seed a disposable local QA database first.
// Apply six-month-fixture.sql and checkout-peak-scale.sql to a fresh migrated QA DB.
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

const url = new URL(process.env.DATABASE_URL);
assert.equal(url.hostname, '127.0.0.1');
assert.match(url.pathname, /^\/ipoint_sixmonth_qa_a4(_[a-z]+)?_load$/);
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

const app = await Test.createTestingModule({ imports: [AppModule] }).compile();
const db = app.get(DatabaseService).pool,
  tx = app.get(TransactionService);
const q = async (...a) => (await db.query(...a)).rows,
  one = async (...a) => (await q(...a))[0];
const { marketId, name } = await one(
  `select qa.uid('market',1) "marketId",current_database() name`,
);
assert.equal(name, url.pathname.slice(1));

const [mode, N, W, pace] = process.argv.slice(2),
  n = Number(N),
  workers = Number(W),
  perSec = Number(pace || 0);
assert.ok(
  ['write', 'surge', 'read', 'mixed'].includes(mode) &&
    Number.isInteger(n) &&
    n > 0 &&
    n <= 20000 &&
    Number.isInteger(workers) &&
    workers > 0 &&
    workers <= 10050 &&
    perSec >= 0,
);
const warm = await q(
  "select n,id,qa.uid('owner',n) owner from qa.stores order by n",
);
const m = Number((await one('select count(*) from members')).count);
assert.equal(warm.length, 10050);
assert.equal(m, 1000000);
const waits = [],
  receipt = [],
  acquire = db.connect.bind(db);
db.connect = (callback) => {
  const at = performance.now();
  const mark = () => waits.push(performance.now() - at);
  if (callback)
    return acquire((...args) => {
      mark();
      callback(...args);
    });
  return acquire().then((c) => {
    mark();
    return c;
  });
};
const errors = {},
  times = [],
  pre = [],
  cf = [],
  lag = [];
let waiting = 0,
  mem = 0,
  active = 0,
  maxActive = 0,
  done = 0,
  sent = 0;
const sample = () => {
  waiting = Math.max(waiting, db.waitingCount);
  mem = Math.max(mem, process.memoryUsage.rss() / 1048576);
  maxActive = Math.max(maxActive, active);
};
const timer = setInterval(sample, 100);
const stats = (t) => {
  t.sort((a, b) => a - b);
  return [50, 95, 99, 100].map(
    (p) => Math.round(t[Math.ceil((t.length * p) / 100) - 1] * 10) / 10,
  );
};
const log = setInterval(
  () => console.log('progress', done, active, db.waitingCount, Math.round(mem)),
  10000,
);
// Mixed traffic shares the application pool. Use the real bounded worker
// batches, with a separate final drain after arrivals cease.
const { TransactionCommissionOutboxWorker } =
  await import('../../apps/api/dist/transaction/transaction-commission-outbox.worker.js');
const worker = app.get(TransactionCommissionOutboxWorker);
let stop = false,
  completed = 0,
  peakUnfinished = 0;
const backlog = async () =>
  Number(
    (
      await one(
        "select count(*) from transaction_commission_dispatch where status<>'COMPLETED'",
      )
    ).count,
  );
async function runWorker() {
  while (!stop) {
    const batch = await worker.processBatchOnce();
    assert.equal(batch.completed, batch.claimed);
    completed += batch.completed;
    if (!batch.claimed) await sleep(50);
  }
}
async function sampleBacklog() {
  while (!stop) {
    peakUnfinished = Math.max(peakUnfinished, await backlog());
    await sleep(1000);
  }
}
const start = performance.now();
const base = (await one('select coalesce(max(seq),0)::int n from qa.sales')).n;
async function work() {
  for (;;) {
    const i = sent++;
    if (i >= n) return;
    const k = base + i + 1,
      shop = warm[(k * 97) % 10050],
      buyer =
        mode === 'read'
          ? 1 + ((i * 7351 + 7919) % m)
          : mode === 'surge'
            ? 1500 + shop.n
            : 1 + ((k * 997) % 1500),
      token = 'qa-sixmonth-' + buyer;
    const due = start + (i * 1000) / (perSec || 1);
    if (perSec) await sleep(Math.max(0, due - performance.now()));
    const t = performance.now();
    active++;
    maxActive = Math.max(maxActive, active);
    try {
      if (mode === 'read') {
        const r = await tx.lookupMember(
          shop.owner,
          { branchId: shop.id, memberQrToken: token },
          marketId,
        );
        assert.equal(r.displayName, 'QA Member ' + buyer);
      } else {
        const cents = 10000 + ((k * 997) % 15000);
        const preview = await tx.createPreview(
          shop.owner,
          {
            amount: (cents / 100).toFixed(2),
            memberQrToken: token,
            marketId,
            branchId: shop.id,
          },
          randomUUID(),
          marketId,
          {},
        );
        const mid = performance.now();
        pre.push(mid - t);
        const r = await tx.confirm(
          shop.owner,
          preview.previewSessionId,
          {},
          'e3-sale-' + k,
          {},
        );
        const end = performance.now();
        cf.push(end - mid);
        receipt.push(end - t);
        await db.query(
          "insert into qa.sales values ($1,'2026-12-15',$2,$3,$4,$5)",
          [k, buyer, shop.n, cents, r.transactionNumber],
        );
      }
      done++;
    } catch (e) {
      const key =
        e.cause?.code || e.code || e.response?.code || e.status || e.name;
      errors[key] = (errors[key] || 0) + 1;
    }
    active--;
    times.push(performance.now() - t);
    if (perSec) lag.push(performance.now() - due);
  }
}
try {
  const mixed = mode === 'mixed';
  if (mixed) assert.equal(await backlog(), 0);
  const background = mixed
    ? Promise.allSettled([
        sampleBacklog(),
        ...Array.from({ length: 5 }, runWorker),
      ])
    : null;
  await Promise.all(Array.from({ length: workers }, () => work()));
  const seconds = (performance.now() - start) / 1000;
  sample();
  if (background) {
    const unfinished = await backlog();
    const until = performance.now() + 120000;
    while (completed < 2 * done && performance.now() < until) await sleep(50);
    const drainSeconds = (performance.now() - start) / 1000 - seconds;
    stop = true;
    for (const job of await background)
      if (job.status === 'rejected') throw job.reason;
    console.log(
      'mixed',
      JSON.stringify({ unfinished, peakUnfinished, drainSeconds, completed }),
    );
    assert.equal(await backlog(), 0);
    assert.equal(completed, 2 * done);
  }
  console.log(
    JSON.stringify({
      mode,
      m,
      n,
      workers,
      perSec,
      done,
      errors,
      seconds,
      tps: done / seconds,
      ms: stats(times),
      preview: stats(pre),
      confirm: stats(cf),
      receipt: stats(receipt),
      scheduled: stats(lag),
      poolWait: stats(waits),
      acquisitions: waits.length,
      maxActive,
      waiting,
      mem,
      pool: db.totalCount,
      cpu: process.cpuUsage(),
      queue: await q(
        'select status,count(*) from transaction_commission_dispatch group by 1',
      ),
    }),
  );
  assert.equal(done, n);
  if (mode !== 'read')
    console.log(
      'stored_ms',
      JSON.stringify(
        await one(
          'select percentile_disc(array[0.5,0.95,0.99]) within group(order by extract(epoch from (t.confirmed_at-p.previewed_at))*1000) ms,count(distinct s.store_no) stores,count(distinct t.transaction_number) sales from qa.sales s join transactions t using(transaction_number) join transaction_preview_sessions p on p.id=t.preview_session_id where s.seq>$1',
          [base],
        ),
      ),
    );
} finally {
  stop = true;
  clearInterval(log);
  clearInterval(timer);
  await app.close();
}
