// Run via tsx after the API build and migrations
// on a fresh local ipoint_sixmonth_qa_a3_run<N> database only.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { mock } from 'node:test';

const url = new URL(process.env.DATABASE_URL);
assert.equal(url.hostname, '127.0.0.1');
assert.match(url.pathname, /^\/ipoint_sixmonth_qa_a3_run\d+$/);
assert.equal(new URL(process.env.REDIS_URL).hostname, '127.0.0.1');
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
for (const key of [
  'AUTH_OTP_PEPPER',
  'REDEMPTION_VOUCHER_ENCRYPTION_KEY',
  'MEMBER_QR_SIGNING_SECRET',
])
  process.env[key] = randomBytes(32).toString('hex');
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
const { TransactionCorrectionService } =
  await import('../../apps/api/dist/transaction/transaction-correction.service.js');
const { TransactionCommissionOutboxWorker } =
  await import('../../apps/api/dist/transaction/transaction-commission-outbox.worker.js');
const { MemberConsumptionCommissionService } =
  await import('../../apps/api/dist/domain/commission/member-consumption.service.js');
const { configureApplication } =
  await import('../../apps/api/dist/app.setup.js');
const app = await Test.createTestingModule({ imports: [AppModule] }).compile();
const pool = app.get(DatabaseService).pool;
const q = async (...a) => (await pool.query(...a)).rows;
const one = async (...a) => (await q(...a))[0];
const worker = app.get(TransactionCommissionOutboxWorker);
const fixture = await one(
  "SELECT current_database() AS name,to_regnamespace('qa') IS NULL AS empty",
);
assert.equal(fixture.name, url.pathname.slice(1));
if (fixture.empty && process.argv[2] !== 'worker') {
  // Real HTTP market validation requires RFC version and variant bits.
  const seed = await readFile(
    new URL('./six-month-fixture.sql', import.meta.url),
    'utf8',
  );
  await pool.query(
    seed.replace(
      "md5(prefix || ':' || n::text)::uuid",
      "overlay(overlay(md5(prefix || ':' || n::text) placing '4' from 13 for 1) placing 'a' from 17 for 1)::uuid",
    ),
  );
}
const { market, owner } = await one(
  "select qa.uid('market',1) market,qa.uid('owner',1) owner",
);
const member = 'MEMBER_CONSUMPTION',
  store = 'MERCHANT_RECRUITMENT';
if (process.argv[2] === 'worker') {
  mock.timers.enable({
    apis: ['Date'],
    now: Date.parse('2027-02-01T23:59:59Z'),
  });
  const service = app.get(MemberConsumptionCommissionService);
  const original = service.processWithinTransaction.bind(service);
  let release;
  process.on('message', async (command) => {
    try {
      if (command === 'interrupt' && release) process.exit(0);
      if (command === 'close') {
        await app.close();
        process.send('closed');
        process.disconnect();
        return;
      }
      if (command === 'continue') {
        release();
        return;
      }
      if (command === 'hold') {
        // Stop at a deterministic pre-commit boundary inside the real owner.
        service.processWithinTransaction = async (...args) => {
          const result = await original(...args);
          service.processWithinTransaction = original;
          await new Promise((resolve) => {
            release = resolve;
            process.send('in-flight');
          });
          return result;
        };
      }
      if (command === 'next')
        mock.timers.setTime(Date.parse('2027-02-02T00:00:00Z'));
      process.send(await worker.processBatchOnce());
    } catch (e) {
      process.send({ error: e.code ?? e.name });
    }
  });
  process.send({
    pid: process.pid,
    connection: (await one('SELECT pg_backend_pid() AS pid')).pid,
  });
} else {
  const http = app.createNestApplication({ logger: false });
  const auth = app.get(AuthService);
  const children = new Set();
  const receive = async (c) => {
    const [r] = await once(c, 'message', {
      signal: AbortSignal.timeout(30000),
    });
    if (r.error) throw new Error(r.error);
    return r;
  };
  const start = async () => {
    const c = fork(new URL(import.meta.url), ['worker'], {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    children.add(c);
    console.log('worker', await receive(c));
    return c;
  };
  async function call(c, command = 'batch') {
    const response = receive(c);
    c.send(command);
    const result = await response;
    if (command === 'close') children.delete(c);
    return result;
  }
  const token = (req, actor) =>
    actor ? req.set('Authorization', 'Bearer ' + actor.token) : req;
  const route = (m) =>
    '/api/v1/admin/commission-ops/markets/' + m + '/dispatch';
  const client = api('supertest');
  async function send(request, status) {
    const res = await request;
    assert.equal(
      res.status,
      status,
      'Unexpected HTTP ' + res.status + ' ' + (res.body.error?.code ?? ''),
    );
    return res.body;
  }
  const status = async (actor, family = member, m = market) =>
    (
      await send(token(client(http.getHttpServer()).get(route(m)), actor), 200)
    ).controls.find((r) => r.family === family);
  function command(
    actor,
    row,
    action,
    expected = 200,
    key = randomUUID(),
    m = market,
  ) {
    return send(
      token(
        client(http.getHttpServer()).post(route(m) + '/' + row.family),
        actor,
      )
        .set('Idempotency-Key', key)
        .send({
          action,
          reason: 'Synthetic audit ' + action,
          revision: row.revision,
          digest: row.snapshot?.digest ?? '0'.repeat(64),
        }),
      expected,
    );
  }
  async function admin(i, role, selected, grant) {
    const { id, account } = await one(
      "INSERT INTO admin_users(account_id,display_name) VALUES(qa.uid('owner',$1),'QA controller') RETURNING id,account_id account",
      [i],
    );
    await q(
      'INSERT INTO role_assignments(admin_user_id,role_id) SELECT $1,id FROM roles WHERE code=$2',
      [id, role],
    );
    await q(
      'INSERT INTO market_access(admin_user_id,market_id) VALUES($1,$2)',
      [id, selected],
    );
    if (grant)
      await q(
        'UPDATE market_access SET commission_dispatch_control=true WHERE admin_user_id=$1 AND market_id=$2',
        [id, selected],
      );
    const session = await auth.createAdminSession(account, id, {
      ipAddress: '127.0.0.1',
    });
    await q(
      'UPDATE sessions SET current_admin_market_id=$1,current_admin_market_selected_at=now(),market_context_version=2 WHERE account_id=$2',
      [selected, account],
    );
    return { id, token: session.accessToken };
  }
  const balance = () =>
    one(
      'select (select sum(available_balance) from mcp_accounts) mcp,(select coalesce(sum(available_balance),0) from member_wallet_accounts) wallet',
    );
  try {
    assert.equal((await one('select count(*) n from transactions')).n, '0');
    assert.equal((await one('select count(*) n from roles')).n, '0');
    configureApplication(http, {
      enableShutdownHooks: false,
      scanSwaggerRoutes: false,
    });
    await http.init();
    worker.stop();
    const before = await balance();
    const zx = (
      await one(
        "insert into markets(code,name,timezone,status,default_locale,currency_code) values('ZX','A3 QA','UTC','ACTIVE','en','MYR') returning id",
      )
    ).id;
    await q(
      "INSERT INTO roles(code,name,is_system) VALUES('SUPER_ADMIN','QA super',false),('FINANCE_OPERATOR','QA finance',false)",
    );
    await q(
      "INSERT INTO permissions(code,description) VALUES('commission.rate.manage','QA'),('commission.rate.read','QA')",
    );
    await q(
      "INSERT INTO role_permissions(role_id,permission_id) SELECT r.id,p.id FROM roles r CROSS JOIN permissions p WHERE r.code='SUPER_ADMIN' OR p.code='commission.rate.read'",
    );
    const a = await admin(2, 'SUPER_ADMIN', market, true),
      b = await admin(3, 'SUPER_ADMIN', market, true);
    const noGrant = await admin(4, 'SUPER_ADMIN', market, false),
      finance = await admin(5, 'FINANCE_OPERATOR', market, true);
    const other = await admin(6, 'SUPER_ADMIN', zx, true);
    const staff = await auth.createSession(owner, randomUUID(), {});
    async function post(path, body, key = randomUUID()) {
      const res = await client(http.getHttpServer())
        .post('/api/v1/merchant/transactions/' + path)
        .set('Authorization', 'Bearer ' + staff.accessToken)
        .set('x-market-id', market)
        .set('Idempotency-Key', key)
        .send(body);
      assert(
        [200, 201].includes(res.status),
        'Merchant ' + res.status + ' ' + res.body.error?.code,
      );
      return res.body;
    }
    const sales = [];
    async function sale() {
      const p = await post('preview', {
        amount: '100.00',
        memberQrToken: 'qa-sixmonth-51',
        marketId: market,
      });
      const key = randomUUID(),
        path = p.previewSessionId + '/confirm',
        r = await post(path, {}, key);
      assert.equal(
        (await post(path, {}, key)).transactionNumber,
        r.transactionNumber,
      );
      const s = await one(
        'select id,transaction_number::text as num from transactions where transaction_number=$1',
        [r.transactionNumber],
      );
      sales.push(s);
      return s;
    }
    async function correct(s, type) {
      await post(s.num + '/' + type + '-requests', {
        reasonCode: 'TEST_RETURN',
      });
      const req = await one(
        'select id from correction_requests where transaction_id=$1',
        [s.id],
      );
      const k = randomUUID(),
        ownerService = app.get(TransactionCorrectionService);
      await ownerService.executeCorrection(req.id, k);
      await ownerService.executeCorrection(req.id, k);
    }
    const manual = (s, expected) =>
      send(
        token(
          client(http.getHttpServer()).post(
            '/api/v1/admin/commission/reprocess',
          ),
          a,
        ).send({ sourceType: member, sourceReference: s.id }),
        expected,
      );
    const current = await status(a);
    assert.equal(current.phase, 'RUNNING');
    await command(null, current, 'PAUSE', 401);
    await command(noGrant, current, 'PAUSE', 403);
    await command(finance, current, 'PAUSE', 403);
    await command(other, current, 'PAUSE', 409);
    assert.equal((await status(a)).phase, 'RUNNING');
    const w1 = await start(),
      w2 = await start();
    // A separate market stays paused while this one continues.
    await command(
      other,
      await status(other, member, zx),
      'PAUSE',
      200,
      randomUUID(),
      zx,
    );
    await call(w1);
    await call(w2);
    assert.equal((await status(other, member, zx)).phase, 'PAUSED');
    for (let i = 0; i < 5; i++) await sale();
    assert.equal(await call(w1, 'hold'), 'in-flight');
    const pauseKey = randomUUID();
    const pause = await command(a, current, 'PAUSE', 200, pauseKey);
    assert.deepEqual(await command(a, current, 'PAUSE', 200, pauseKey), pause);
    assert.equal((await status(a)).phase, 'REQUESTED');
    await call(w2);
    await call(w2);
    assert.equal((await status(a)).phase, 'DRAINING');
    await command(b, await status(b), 'RESUME', 409);
    await call(w1, 'continue');
    await call(w2);
    const paused = await status(a);
    assert.equal(paused.phase, 'PAUSED');
    assert.equal(paused.claimed, 0);
    assert.equal(paused.pending, 4);
    assert.equal(paused.snapshot.earnings, '1');
    assert.equal(
      (
        await one(
          "select count(*) n from transaction_commission_dispatch where status='PENDING' and attempts<>0",
        )
      ).n,
      '0',
    );
    await call(w1, 'close');
    const w3 = await start();
    const fresh = await sale();
    await manual(fresh, 409);
    await Promise.all([call(w2), call(w3)]);
    assert.equal((await status(a)).snapshot.earnings, '1');
    assert.equal((await status(a, store)).pending, 0);
    const original = await one(
      "select source_reference id from commission_ledger where entry_type='MEMBER_CONSUMPTION_G2_EARN'",
    );
    // Present a synthetic offset with the wrong source to the real review
    // query, in memory for this SELECT only. No ledger inserts or rewrites.
    const { reconcileDispatch } =
      await import('../../apps/api/dist/domain/commission/dispatch-review.js');
    const { PgDialect } = api('drizzle-orm/pg-core');
    const projected = await reconcileDispatch(
      {
        execute(query) {
          const prepared = new PgDialect().sqlToQuery(query);
          const withExtraOffset = prepared.sql.replace(
            'WITH scope AS',
            `WITH commission_ledger AS (
        SELECT * FROM public.commission_ledger UNION ALL
        SELECT (jsonb_populate_record(NULL::public.commission_ledger,to_jsonb(o)||
          jsonb_build_object('id',gen_random_uuid(),'reversal_linkage',o.id,'source_reference','wrong-source',
                             'entry_type','REFUND_COMPENSATION','amount',-o.amount))).*
        FROM public.commission_ledger o WHERE o.entry_type='MEMBER_CONSUMPTION_G2_EARN'
      ), scope AS`,
          );
          return pool.query(withExtraOffset, prepared.params);
        },
      },
      market,
      member,
    );
    assert.equal(projected.exceptions, 1);
    await correct(
      sales.find((s) => s.id === original.id),
      'refund',
    );
    await correct(fresh, 'reversal');
    const evidence = await status(a);
    console.log(
      'paused',
      evidence.phase,
      evidence.pending,
      evidence.snapshot.exceptions,
      evidence.snapshot.net,
    );
    assert.equal(evidence.snapshot.exceptions, 0);
    await command(b, evidence, 'REVIEW', 403);
    await command(b, evidence, 'RESUME', 409);
    await command(a, evidence, 'REVIEW');
    const reviewed = await status(b);
    await command(a, reviewed, 'RESUME', 403);
    await sale();
    await command(b, reviewed, 'RESUME', 409);
    assert.equal((await status(a)).reviewed, false);
    await command(a, await status(a), 'REVIEW');
    const release = await status(b),
      key = randomUUID();
    const releases = await Promise.all([
      command(b, release, 'RESUME', 200, key),
      command(b, release, 'RESUME', 200, key),
    ]);
    assert.deepEqual(releases[0], releases[1]);
    await Promise.all([
      manual(
        sales.find((s) => s.id !== original.id),
        200,
      ),
      call(w2),
      call(w3),
    ]);
    await call(w2);
    assert.equal((await status(a)).pending, 0);
    assert.equal((await status(other, member, zx)).phase, 'PAUSED');
    console.log('resumed after restart, concurrent replay and corrections');
    const cross = await sale();
    await q(
      "UPDATE commission_reference_counters SET last_number=99999999 WHERE prefix='COM' AND utc_day='20270201'",
    );
    await call(w2);
    assert.equal(
      (
        await one(
          "SELECT count(*) n FROM transaction_commission_dispatch WHERE transaction_id=$1 AND recovery_at='2027-02-02T00:00:00Z' AND attempts=1",
          [cross.id],
        )
      ).n,
      '2',
    );
    await command(a, await status(a, store), 'PAUSE');
    await call(w2);
    await call(w3);
    await q(
      'UPDATE transaction_commission_dispatch SET available_at=now() WHERE transaction_id=$1',
      [cross.id],
    );
    await Promise.all([call(w2, 'next'), call(w3, 'next')]);
    const crossHold = await status(a, store);
    assert.equal(crossHold.phase, 'PAUSED');
    assert.equal(crossHold.pending, 1);
    assert.equal(
      (
        await one(
          "SELECT string_agg(event_type,',') event FROM transaction_commission_dispatch WHERE transaction_id=$1 AND status='COMPLETED'",
          [cross.id],
        )
      ).event,
      member,
    );
    await command(a, crossHold, 'REVIEW');
    await command(b, await status(b, store), 'RESUME');
    await Promise.all([call(w2), call(w3)]);
    const counts = await one(
      'SELECT count(*) n,count(distinct public_reference) refs,count(distinct canonical_entry_key) keys,sum(amount) net FROM commission_ledger',
    );
    console.log('posted after UTC', counts);
    assert.deepEqual(counts, {
      n: '18',
      refs: '18',
      keys: '18',
      net: '0.3600000000',
    });
    assert.equal(
      (
        await one(
          "select count(*) n from transaction_commission_dispatch where status='COMPLETED'",
        )
      ).n,
      '16',
    );
    for (const s of sales)
      if (s.id !== original.id && s.id !== fresh.id) await correct(s, 'refund');
    const pairs = await one(
      'select count(*) n,count(distinct o.id) originals,sum(o.amount+r.amount) net,bool_and(o.amount=-r.amount and o.beneficiary_id=r.beneficiary_id and o.rate_snapshot=r.rate_snapshot and o.generation=r.generation and o.source_reference=r.source_reference) exact from commission_ledger o join commission_ledger r on r.reversal_linkage=o.id join correction_executions e on e.id::text=r.audit_linkage and e.transaction_id=o.source_reference::uuid',
    );
    const after = await balance();
    console.log(
      'offsets',
      pairs,
      'MCP delta',
      Number(after.mcp) - Number(before.mcp),
      'wallet delta',
      Number(after.wallet) - Number(before.wallet),
    );
    assert.deepEqual(pairs, {
      n: '15',
      originals: '15',
      net: '0.0000000000',
      exact: true,
    });
    assert.equal(Number(after.mcp), Number(before.mcp));
    assert.equal(Number(after.wallet), Number(before.wallet));
    const audit = await q(
      "SELECT action,result,count(*)::int n FROM audit_logs WHERE entity_type='commission_dispatch_control' GROUP BY action,result ORDER BY action,result",
    );
    console.log(audit);
    assert.equal(
      audit.find(
        (r) =>
          r.action === 'COMMISSION_CONTROL_RESUME' && r.result === 'SUCCESS',
      ).n,
      2,
    );
    assert.equal(
      audit.find(
        (r) =>
          r.action === 'COMMISSION_CONTROL_REPROCESS' && r.result === 'DENIED',
      ).n,
      1,
    );
    assert.equal(
      audit.find(
        (r) => r.action === 'COMMISSION_CONTROL_PAUSE' && r.result === 'DENIED',
      ).n,
      4,
    );
    assert.equal(
      (
        await one(
          "select count(*) n from audit_logs where entity_type='commission_dispatch_control' and result='SUCCESS' and (market_id is null or reason is null or occurred_at is null or (action in ('COMMISSION_CONTROL_PAUSE','COMMISSION_CONTROL_REVIEW','COMMISSION_CONTROL_RESUME') and actor_id is null))",
        )
      ).n,
      '0',
    );
    // An interrupted final A2 posting has spent its claim. Stop only the
    // dedicated child before commit. PostgreSQL rolls back its open transaction.
    const interrupted = await sale();
    await q(
      'UPDATE transaction_commission_dispatch SET attempts=5,max_attempts=6,recovery_at=now() WHERE transaction_id=$1 AND event_type=$2',
      [interrupted.id, member],
    );
    assert.equal(await call(w2, 'hold'), 'in-flight');
    await command(a, await status(a), 'PAUSE');
    await call(w3);
    const exited = once(w2, 'exit');
    w2.send('interrupt');
    await exited;
    children.delete(w2);
    const w4 = await start();
    await call(w4, 'next');
    assert.equal((await status(a)).phase, 'DRAINING');
    await q(
      "UPDATE transaction_commission_dispatch SET locked_at=now()-interval '6 minutes' WHERE transaction_id=$1 AND status='PROCESSING'",
      [interrupted.id],
    );
    await call(w3);
    await call(w4);
    const spent = await status(a);
    assert.equal(spent.phase, 'PAUSED');
    assert.equal(spent.failed, 1);
    assert.equal(spent.snapshot.exceptions, 0);
    await command(a, spent, 'REVIEW');
    await command(b, await status(b), 'RESUME');
    await call(w3);
    await call(w4);
    const exhausted = await one(
      'SELECT status,attempts,max_attempts FROM transaction_commission_dispatch WHERE transaction_id=$1 AND event_type=$2',
      [interrupted.id, member],
    );
    assert.deepEqual(exhausted, {
      status: 'FAILED',
      attempts: 6,
      max_attempts: 6,
    });
    await Promise.all([manual(interrupted, 200), manual(interrupted, 200)]);
    await correct(interrupted, 'refund');
    const final = await one(
      'SELECT count(*) n,count(distinct public_reference) refs,count(distinct canonical_entry_key) keys,sum(amount) net FROM commission_ledger',
    );
    console.log('interrupted', exhausted, final);
    assert.deepEqual(final, {
      n: '34',
      refs: '34',
      keys: '34',
      net: '0.0000000000',
    });
    const rolledBack = await balance();
    assert.equal(Number(rolledBack.mcp), Number(before.mcp));
    assert.equal(Number(rolledBack.wallet), Number(before.wallet));

    // Separate negative fixtures, never amend any historical posting.
    // Omit the member event during fixture creation. A completed processor
    // with two legitimate skips but the wrong overall outcome is also invalid.
    await command(a, await status(a), 'PAUSE');
    await call(w4);
    await call(w3);
    // Activation rewards remain independent of both transaction families.
    const activation =
      await one(`INSERT INTO agent_activation(member_id,status,market,activated_at)
       SELECT m.id,'ACTIVE','MY','2026-12-01' FROM qa.members m JOIN qa.members p ON m.parent=p.n
       JOIN qa.members g ON p.parent=g.n WHERE NOT m.agent AND p.agent AND g.agent ORDER BY m.n LIMIT 1 RETURNING id`);
    for (let i = 0; i < 2; i++)
      await send(
        token(
          client(http.getHttpServer()).post(
            '/api/v1/admin/commission/reprocess',
          ),
          a,
        ).send({
          sourceType: 'AGENT_ACTIVATION',
          sourceReference: activation.id,
        }),
        200,
      );
    const rewards = await one(
      "select count(*) n,sum(amount) amount from commission_ledger where source_type='AGENT_ACTIVATION' and source_reference=$1",
      [activation.id],
    );
    assert.deepEqual(rewards, { n: '2', amount: '126.0000000000' });
    console.log('activation during hold', rewards);
    const { TransactionCommissionDispatchWriter } =
      await import('../../apps/api/dist/transaction/transaction-commission-dispatch.writer.js');
    const writer = app.get(TransactionCommissionDispatchWriter);
    const write = writer.writeDispatches.bind(writer);
    writer.writeDispatches = (tx, id) => write(tx, id, [store]);
    try {
      await sale();
    } finally {
      writer.writeDispatches = write;
    }
    const missing = await status(a);
    assert.equal(missing.snapshot.exceptions, 1);
    await command(a, missing, 'REVIEW', 409);
    const invalid = await sale();
    const processor = await one(
      "INSERT INTO commission_processing(canonical_processing_key,source_type,source_reference,request_hash,status,completion_outcome,completed_at) VALUES($1,'MEMBER_CONSUMPTION',$2,repeat('0',64),'COMPLETED','SKIPPED_ZERO_AMOUNT',now()) RETURNING id",
      ['MY:MEMBER_CONSUMPTION:' + invalid.id, invalid.id],
    );
    await q(
      "INSERT INTO commission_processing_result(processing_id,generation,outcome) VALUES($1,1,'SKIPPED_NO_BENEFICIARY'),($1,2,'SKIPPED_NO_BENEFICIARY')",
      [processor.id],
    );
    const mismatch = await status(a);
    assert.equal(mismatch.snapshot.exceptions, 2);
    await command(a, mismatch, 'REVIEW', 409);
    await command(b, mismatch, 'RESUME', 409);
    assert.equal((await status(a)).phase, 'PAUSED');
    console.log(
      'blocked incomplete evidence',
      missing.snapshot.exceptions,
      mismatch.snapshot.exceptions,
    );
  } finally {
    await Promise.allSettled(
      [...children].map((c) => (c.connected ? call(c, 'close') : undefined)),
    );
    await http.close();
  }
}
