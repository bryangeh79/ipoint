// A4d. Only the disposable synthetic fixture on loopback. One driver process,
// one Nest HTTP process. Session material remains in memory and local IPC.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { Agent, request } from 'node:http';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes, randomUUID } from 'node:crypto';
import { freemem } from 'node:os';
import { statfsSync } from 'node:fs';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';

const url = new URL(process.env.DATABASE_URL);
assert.equal(url.hostname, '127.0.0.1');
assert.match(
  url.pathname,
  /^\/ipoint_sixmonth_qa_a4_(six_load|ten_load|http)$/,
);
assert.equal(new URL(process.env.REDIS_URL).hostname, '127.0.0.1');
const clock = () => performance.now();
const summary = (values) => {
  const a = values.slice().sort((x, y) => x - y);
  return [50, 95, 99, 100].map((p) =>
    a.length ? Number(a[Math.ceil((p * a.length) / 100) - 1].toFixed(2)) : null,
  );
};
const safe = () => {
  const disk = statfsSync(process.cwd());
  return (
    disk.bavail * disk.bsize >= 2 * 1024 ** 3 &&
    freemem() >= 8 * 1024 ** 3 &&
    process.memoryUsage.rss() < 2 * 1024 ** 3
  );
};
const route = '/api/v1/merchant/transactions/';
async function drive({ port, orders, limit, rate }) {
  const agent = new Agent({
    keepAlive: true,
    maxSockets: limit,
    maxFreeSockets: limit,
  });
  const errors = {},
    out = [],
    starts = [],
    ends = [],
    sent = [],
    times = [],
    failed = [];
  let next = 0,
    active = 0,
    peak = 0,
    stop = false;
  process.on('message', (msg) => {
    if (msg === 'stop') stop = true;
  });
  const guard = setInterval(() => {
    if (!safe()) stop = true;
  }, 500);
  function post(order, path, key, body) {
    return new Promise((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port,
          path: route + path,
          method: 'POST',
          agent,
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + order.auth,
            'Idempotency-Key': key,
            'X-Market-Id': order.marketId,
            'x-qa-seq': String(order.k),
          },
        },
        (res) => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', (v) => {
            data += v;
          });
          res.on('error', reject);
          res.on('end', () => {
            try {
              const value = JSON.parse(data);
              if (res.statusCode !== 201)
                throw Object.assign(new Error('Checkout rejected'), {
                  code:
                    'HTTP_' +
                    res.statusCode +
                    '_' +
                    (value.error?.code ?? 'unknown'),
                });
              resolve(value.data ?? value);
            } catch (err) {
              reject(err);
            }
          });
        },
      );
      req.on('error', reject);
      req.end(JSON.stringify(body));
    });
  }
  const origin = clock();
  async function lane() {
    while (!stop) {
      const i = next++;
      if (i >= orders.length) return;
      const o = orders[i],
        due = origin + (rate ? (i * 1000) / rate : 0);
      while (clock() + 0.2 < due) await sleep(Math.max(0, due - clock()));
      if (stop) return;
      const t = clock();
      peak = Math.max(peak, ++active);
      starts.push(t - due);
      sent.push(t - origin);
      try {
        const p = await post(o, 'preview', 'qa-preview-' + o.k, {
          amount: (o.cents / 100).toFixed(2),
          memberQrToken: 'qa-sixmonth-' + o.buyer,
          branchId: o.id,
          marketId: o.marketId,
        });
        const mid = clock();
        const r = await post(
          o,
          encodeURIComponent(p.previewSessionId) + '/confirm',
          'e3-sale-' + o.k,
          {},
        );
        const end = clock();
        assert.ok(r.transactionNumber);
        out.push([o.k, String(r.transactionNumber), end - t]);
        ends.push(end - origin);
        times.push([mid - t, end - mid, end - t, end - due]);
      } catch (error) {
        const key = error.code ?? error.name;
        errors[key] = (errors[key] ?? 0) + 1;
        failed.push(clock() - due);
        if (failed.length >= 5) stop = true;
      } finally {
        active--;
      }
    }
  }
  try {
    await Promise.all(
      Array.from({ length: Math.min(limit, orders.length) }, lane),
    );
    const seconds = (clock() - origin) / 1000;
    const window = rate ? (orders.length * 1000) / rate : 0;
    const by = (x) => times.map((t) => t[x]);
    const windows = Array.from({ length: Math.ceil(seconds / 5) }, (_, i) => {
      const count = (a) =>
        a.filter((t) => t >= i * 5000 && t < (i + 1) * 5000).length;
      return [count(sent), count(ends)];
    });
    const arrivals = rate ? window : 0;
    const points = ends.map((t, i) =>
      Math.max(
        0,
        Math.min(
          orders.length,
          rate ? Math.floor((t * rate) / 1000) + 1 : orders.length,
        ) - i,
      ),
    );
    return {
      out,
      metrics: {
        seconds,
        tps: out.length / seconds,
        peak,
        attempts: sent.length,
        success: out.length,
        errors,
        failed: summary(failed),
        stop,
        arrivalDelay: summary(starts),
        preview: summary(by(0)),
        confirm: summary(by(1)),
        receipt: summary(by(2)),
        total: summary(by(3)),
        windows,
        maxOutstanding: Math.max(0, ...points),
        lastSendMs: Math.max(0, ...sent),
        afterArrivalsMs: Math.max(0, ...ends) - arrivals,
        issuedByEnd: sent.filter((t) => t <= arrivals).length,
        completedByEnd: ends.filter((t) => t <= arrivals).length,
        over1s: by(3).filter((t) => t > 1000).length,
        over3s: by(3).filter((t) => t > 3000).length,
      },
    };
  } finally {
    agent.destroy();
    clearInterval(guard);
  }
}
if (process.argv[2] === 'driver') {
  const [args] = await once(process, 'message');
  const result = await drive(args);
  process.send(result, () => process.disconnect());
} else await serve();
async function serve() {
  process.env.NODE_ENV = 'test';
  process.env.LOG_LEVEL = 'silent';
  for (const k of [
    'AUTH_OTP_PEPPER',
    'REDEMPTION_VOUCHER_ENCRYPTION_KEY',
    'MEMBER_QR_SIGNING_SECRET',
  ])
    process.env[k] = randomBytes(32).toString('hex');
  const api = createRequire(
    new URL('../../apps/api/package.json', import.meta.url),
  );
  api('reflect-metadata');
  const { Test } = api('@nestjs/testing');
  const { AppModule } = await import('../../apps/api/dist/app.module.js');
  const { DatabaseService } =
    await import('../../apps/api/dist/database/database.service.js');
  const { AuthService } =
    await import('../../apps/api/dist/auth/auth.service.js');
  const { TransactionCommissionOutboxWorker } =
    await import('../../apps/api/dist/transaction/transaction-commission-outbox.worker.js');
  const { configureApplication } =
    await import('../../apps/api/dist/app.setup.js');
  const mod = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  const server = mod.createNestApplication({ logger: false });
  const db = mod.get(DatabaseService).pool,
    auth = mod.get(AuthService),
    worker = mod.get(TransactionCommissionOutboxWorker);
  const q = async (...a) => (await db.query(...a)).rows;
  const one = async (...a) => (await q(...a))[0];
  const flow = new AsyncLocalStorage(),
    leases = new Map(),
    connect = db.connect.bind(db);
  let active = 0,
    peak = 0,
    maxWait = 0,
    peakBorrowed = 0,
    records = new Map(),
    stop = false,
    backgroundError;
  db.connect = (callback) => {
    const at = clock(),
      timing = flow.getStore();
    function mark(client) {
      if (timing && client) {
        timing.pid = client.processID;
        if (timing.requests === undefined) return;
        timing.wait += clock() - at;
        timing.borrows++;
        leases.set(client, { at: clock(), timing });
        peakBorrowed = Math.max(peakBorrowed, leases.size);
      }
    }
    if (callback)
      return connect((...args) => {
        mark(args[1]);
        callback(...args);
      });
    return connect().then((client) => {
      mark(client);
      return client;
    });
  };
  db.on('release', (_, client) => {
    const usage = leases.get(client);
    if (usage) usage.timing.held += clock() - usage.at;
    leases.delete(client);
  });
  let lastFinish = 0;
  server.use((req, res, next) => {
    const k = Number(req.headers['x-qa-seq']);
    const item = records.get(k);
    if (!item) return next();
    const at = clock();
    const confirm = req.url.endsWith('/confirm');
    if (confirm) overlap?.enter(k, item.buyer, item);
    peak = Math.max(peak, ++active);
    res.once('finish', () => {
      lastFinish = clock();
      if (confirm) overlap?.leave(k);
      item.api += lastFinish - at;
      item.requests++;
      active--;
    });
    flow.run(item, next);
  });
  configureApplication(server, {
    enableShutdownHooks: false,
    scanSwaggerRoutes: false,
  });
  const suite = process.argv[2];
  const profiles = {
    overlap: [[18000, 96, 60]],
    smoke: [[12, 6, 0]],
    peak: [
      [1005, 64, 0],
      [10050, 128, 0],
    ],
    levels: [
      [900, 128, 30],
      [1800, 128, 60],
      [2700, 128, 90],
      [3600, 128, 120],
      [4500, 128, 150],
      [500, 128, 0],
    ],
  };
  const schedule = profiles[suite];
  assert.ok(schedule);
  assert.equal(url.pathname.endsWith('_http'), suite === 'smoke');
  assert.equal(url.pathname.endsWith('_ten_load'), suite === 'overlap');
  const mixed = suite === 'levels' || suite === 'overlap';
  let overlap, settlement;
  let background = [];
  const pending = async () =>
    Number(
      (
        await one(
          "select count(*) n from transaction_commission_dispatch where status<>'COMPLETED'",
        )
      ).n,
    );
  async function drain() {
    while (!stop) {
      try {
        const result = await worker.processBatchOnce();
        assert.equal(result.claimed, result.completed);
        if (!result.claimed) await sleep(50);
      } catch (err) {
        backgroundError = err;
        stop = true;
      }
    }
  }
  // pg_stat_statements aggregates all top-level SQL for this one database,
  // including authentication and (only in the mixed samples) outbox processing.
  const sqlTime = () =>
    one(`select sum(calls)::float calls,sum(total_exec_time)::float exec,sum(total_plan_time)::float plan
 from pg_stat_statements where toplevel and dbid=(select oid from pg_database where datname=current_database())`);
  try {
    assert.ok(safe());
    assert.equal(db.options.max, 10);
    const { market, name } = await one(
      "select qa.uid('market',1) market,current_database() name",
    );
    assert.equal(name, url.pathname.slice(1));
    const shops = await q(
      "select n,id,qa.uid('owner',n) owner from qa.stores order by n",
    );
    if (suite !== 'smoke') {
      assert.equal(shops.length, 10050);
      assert.equal(
        (await one('select count(*)::int n from members')).n,
        1000000,
      );
    }
    await server.listen(0, '127.0.0.1');
    worker.stop();
    const port = server.getHttpServer().address().port;
    if (mixed) assert.equal(await pending(), 0);
    const initial = Number(
      (await one('select count(*) n from transactions')).n,
    );
    assert.equal(initial, mixed ? 11055 : 0);
    if (suite === 'overlap') {
      const { overlapScenario } = await import('./checkout-overlap.mjs');
      overlap = await overlapScenario({
        app: mod,
        db,
        marketId: market,
        one,
        q,
        flow,
        stats: summary,
      });
    }
    for (let i = 0; i < shops.length; i += 8) {
      await Promise.all(
        shops.slice(i, i + 8).map(async (s) => {
          s.auth = (
            await auth.createSession(s.owner, randomUUID(), {})
          ).accessToken;
        }),
      );
    }
    console.log('sessions', shops.length);
    if (mixed) background = Array.from({ length: 5 }, drain);
    let base = initial;
    for (const [n, limit, rate] of schedule) {
      assert.ok(safe());
      const orders = Array.from({ length: n }, (_, i) => {
        const k = base + i + 1,
          s = shops[(k * 97) % shops.length];
        return {
          k,
          id: s.id,
          shop: s.n,
          auth: s.auth,
          marketId: market,
          buyer:
            suite === 'peak' || (overlap && i % 100 === 0)
              ? 1500 + s.n
              : 1 + ((k * 997) % 1500),
          cents: 10000 + ((k * 997) % 15000),
        };
      });
      records = new Map(
        orders.map((o) => [
          o.k,
          { buyer: o.buyer, wait: 0, held: 0, api: 0, requests: 0, borrows: 0 },
        ]),
      );
      const child = fork(fileURLToPath(import.meta.url), ['driver'], {
        stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      });
      const reply = once(child, 'message');
      const closed = once(child, 'exit');
      const begin = await sqlTime();
      const cpu = process.cpuUsage();
      let highRSS = 0,
        unsafe = false;
      peak = maxWait = peakBorrowed = 0;
      const hist = monitorEventLoopDelay({ resolution: 10 });
      hist.enable();
      const sample = setInterval(() => {
        highRSS = Math.max(highRSS, process.memoryUsage.rss() / 1048576);
        maxWait = Math.max(maxWait, db.waitingCount);
        if (!unsafe && !safe()) {
          unsafe = true;
          if (child.connected) child.send('stop');
        }
      }, 100);
      const log = setInterval(
        () =>
          console.log(
            'progress',
            n,
            rate,
            active,
            maxWait,
            Math.round(highRSS),
          ),
        10000,
      );
      if (overlap) settlement = Promise.allSettled([overlap.settle()]);
      child.send({ port, orders, limit, rate });
      let result;
      try {
        [result] = await Promise.race([
          reply,
          closed.then(() => {
            throw Error('HTTP driver closed without a result');
          }),
        ]);
      } finally {
        clearInterval(sample);
        clearInterval(log);
        hist.disable();
      }
      const used = process.cpuUsage(cpu),
        end = await sqlTime();
      const { out, metrics } = result;
      const rows = Array.from(records.values());
      const measured = (fn) => summary(rows.map(fn));
      console.log(
        'window',
        JSON.stringify({
          n,
          limit,
          rate,
          ...metrics,
          peakApi: peak,
          maxWait,
          peakBorrowed,
          highRSS,
          cpu: (used.user + used.system) / 1e6,
          api: measured((r) => r.api),
          acquire: measured((r) => r.wait),
          lease: measured((r) => r.held),
          nonPool: measured((r) => r.api - r.wait - r.held),
          borrowed: rows.reduce((s, r) => s + r.borrows, 0),
          loopP99: hist.percentile(99) / 1e6,
          sqlCalls: end.calls - begin.calls,
          sqlExecMs: end.exec - begin.exec,
          sqlPlanMs: end.plan - begin.plan,
        }),
      );
      assert.ok(!unsafe && !stop && !metrics.stop);
      assert.equal(metrics.success, n);
      assert.ok(rows.every((r) => r.requests === 2));
      assert.equal(new Set(out.map((r) => r[1])).size, n);
      if (overlap) {
        const returning = out
          .filter(([k]) => orders[k - base - 1].buyer > 1500)
          .map((row) => row[2]);
        assert.equal(returning.length, 180);
        console.log('returning', returning.length, summary(returning));
        const [job] = await settlement;
        if (job.status === 'rejected') throw job.reason;
      }
      const numbers = new Map(out);
      const payload = orders.map((o) => ({
        seq: o.k,
        buyer: o.buyer,
        shop: o.shop,
        cents: o.cents,
        num: numbers.get(o.k),
      }));
      // Materialize the original schedule after the measurement; do not spend
      // a connection on QA writes while a checkout is waiting for a receipt.
      const saved = await db.query(
        `insert into qa.sales
     select seq,$2::date,buyer,shop,cents,num from jsonb_to_recordset($1)
       as batch(seq int,buyer int,shop int,cents int,num bigint)`,
        [JSON.stringify(payload), overlap ? '2026-12-16' : '2026-12-15'],
      );
      assert.equal(saved.rowCount, n);
      base += n;
      assert.equal(
        (await one('select count(*)::int n from transactions')).n,
        base,
      );
      const remaining = await pending(),
        at = clock();
      if (mixed) {
        while (!stop && (await pending()) && clock() - at < 120000)
          await sleep(100);
        if (backgroundError) throw backgroundError;
        assert.equal(await pending(), 0);
      }
      console.log(
        'pending',
        remaining,
        'drainMs',
        mixed ? clock() - at : null,
        'fromLastResponseMs',
        mixed ? clock() - lastFinish : null,
      );
      if (overlap) await overlap.repeat();
    }
  } finally {
    stop = true;
    await Promise.allSettled(background);
    if (settlement) await settlement;
    await overlap?.close();
    await server.close();
  }
}
