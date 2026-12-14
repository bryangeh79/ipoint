import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mock } from 'node:test';
import { AuthService } from '../../apps/api/dist/auth/auth.service.js';
import { MemberQrService } from '../../apps/api/dist/member-qr/member-qr.service.js';
import { AgentActivationService } from '../../apps/api/dist/domain/agent-activation/service.js';
import { PackageService } from '../../apps/api/dist/merchant/package.service.js';
import { AdminCommissionOpsService } from '../../apps/api/dist/admin-commission-ops/admin-commission-ops.service.js';
import { CommissionQueryService } from '../../apps/api/dist/domain/commission/query.service.js';
import { AgentUpgradeCommissionService } from '../../apps/api/dist/domain/commission/agent-upgrade.service.js';
import { AdjustmentService } from '../../apps/api/dist/domain/commission/adjustment.service.js';
import { TransactionCorrectionService } from '../../apps/api/dist/transaction/transaction-correction.service.js';
import { DatabaseService } from '../../apps/api/dist/database/database.service.js';
import { findSourceRate } from '../../apps/api/dist/domain/commission/commission-rate.js';
import {
  referralChainAt,
  activeAgentAt,
} from '../../apps/api/dist/domain/commission/commission-source.js';

export async function runProbes({
  app,
  db,
  tx,
  commissions,
  owners,
  marketId,
}) {
  assert.match(
    (await db.query('SELECT current_database() name')).rows[0].name,
    /_probe$/,
  );
  const [chain] = (
    await db.query(`
    SELECT child.n child, parent.n parent, parent.id parent_id, aa.id activation, qa.uid('admin',1) admin
    FROM qa.members child JOIN qa.members parent ON parent.n=child.parent
    JOIN qa.members grandparent ON grandparent.n=parent.parent
    JOIN agent_activation aa ON aa.member_id=parent.id
    WHERE parent.agent AND grandparent.agent ORDER BY child.n LIMIT 1`)
  ).rows;
  const auth = app.get(AuthService);
  const issued = await auth.initiateRegistration({
    email: randomUUID() + '@example.invalid',
    password: randomUUID() + 'Qa9!',
    accountCountry: 'MY',
    referralCode: 'QR-' + chain.parent,
    termsVersion: 'v1',
    disclaimerVersion: 'v1',
    privacyVersion: 'v1',
    locale: 'en-MY',
  });
  await auth.verifyRegistrationOtp(issued.id, issued.code);
  const member = await auth.completeRegistration(issued.id, randomUUID());
  // Registration timestamps are written by PostgreSQL, outside the mock clock.
  const now = (
    await db.query('SELECT clock_timestamp() t')
  ).rows[0].t.getTime();
  mock.timers.setTime(Math.max(now + 1000, Date.parse('2026-11-02T04:00:00Z')));
  const qr = await app
    .get(MemberQrService)
    .rotateQr(member.accountId, randomUUID(), {});
  async function checkout(token) {
    const owner = owners[2].owner;
    const preview = await tx.createPreview(
      owner,
      { memberQrToken: token, amount: '100.00', marketId },
      randomUUID(),
      marketId,
      {},
    );
    const receipt = await tx.confirm(
      owner,
      preview.previewSessionId,
      {},
      randomUUID(),
      {},
    );
    assert.equal(preview.estimatedMcpDebit, '10.00');
    assert.equal(receipt.mcpDeducted, preview.estimatedMcpDebit);
    assert.doesNotMatch(
      JSON.stringify([preview, receipt]),
      /commission|appliedFactor|beneficiaryId/i,
    );
    return receipt.transactionNumber;
  }
  async function earnings(number) {
    await commissions.processBatchOnce();
    return (
      await db.query(
        `SELECT entry_type,amount FROM commission_ledger l JOIN transactions t
      ON t.id=l.source_reference::uuid WHERE t.transaction_number=$1 ORDER BY entry_type`,
        [number],
      )
    ).rows;
  }
  const number = await checkout(qr.qr.display_token);
  const links = (
    await db.query(
      `SELECT
    (SELECT count(*) FROM member_referrals WHERE member_id=$1 AND referrer_member_id=$2) team,
    (SELECT count(*) FROM referral_relationship WHERE referee_id=$1 AND referrer_id=$2) commission`,
      [member.memberId, chain.parent_id],
    )
  ).rows[0];
  const standard = [
    { entry_type: 'MEMBER_CONSUMPTION_G1_EARN', amount: '0.2000000000' },
    { entry_type: 'MEMBER_CONSUMPTION_G2_EARN', amount: '0.1000000000' },
    { entry_type: 'MERCHANT_RECRUITMENT_EARN', amount: '0.1000000000' },
  ];
  assert.deepEqual(links, { team: '1', commission: '0' });
  assert.deepEqual(await earnings(number), standard);
  console.log('registration with a single primary edge', links, standard);
  const activation = app.get(AgentActivationService);
  const buyer = 'qa-sixmonth-' + chain.child;
  const first = await checkout(buyer);
  mock.timers.tick(60000);
  await activation.suspend(
    chain.activation,
    chain.admin,
    'MY',
    'QA delayed dispatch',
  );
  assert.deepEqual(await earnings(first), standard);
  const second = await checkout(buyer);
  mock.timers.tick(60000);
  await activation.reactivate(chain.activation, chain.admin, 'MY');
  assert.deepEqual(await earnings(second), standard.slice(1));
  assert.deepEqual(await earnings(await checkout(buyer)), standard);
  console.log('active, suspended and reactivated at confirmation passed');

  await db.query(`
    INSERT INTO roles(id,code,name) VALUES (qa.uid('role',1),'FINANCE_ADMIN','QA rates');
    INSERT INTO permissions(id,code,description) VALUES (qa.uid('perm',1),'commission.rate.manage','QA rates');
    INSERT INTO role_permissions(role_id,permission_id) VALUES (qa.uid('role',1),qa.uid('perm',1));
    INSERT INTO role_assignments(role_id,admin_user_id) VALUES (qa.uid('role',1),qa.uid('admin',1));
    INSERT INTO market_access(admin_user_id,market_id) VALUES (qa.uid('admin',1),qa.uid('market',1));`);
  const ops = app.get(AdminCommissionOpsService);
  const effectiveDate = new Date(Date.now() + 2 * 86400000)
    .toISOString()
    .slice(0, 10);
  const version = await ops.createRate(
    { adminUserId: chain.admin, currentMarketId: marketId },
    marketId,
    {
      commission_type: 'MEMBER_CONSUMPTION',
      generation: 2,
      rate_type: 'PERCENTAGE',
      rate_value: '2',
      effective_date: effectiveDate,
      reason: 'Synthetic two percent boundary test',
    },
    randomUUID(),
  );
  const midnight = Date.parse(effectiveDate + 'T00:00:00+08:00');
  assert.equal(Date.parse(version.effective_from_utc), midnight);
  mock.timers.setTime(midnight - 1);
  const before = await checkout(buyer);
  mock.timers.tick(1);
  const after = await checkout(buyer);
  assert.deepEqual(await earnings(before), standard);
  assert.deepEqual(await earnings(after), [
    standard[0],
    { ...standard[1], amount: '0.2000000000' },
    standard[2],
  ]);
  const [snapshot] = (
    await db.query(
      `SELECT l.id,l.beneficiary_id,rate_version_id,rate_snapshot FROM commission_ledger l JOIN transactions t
    ON t.id=l.source_reference::uuid WHERE t.transaction_number=$1 AND generation=2`,
      [after],
    )
  ).rows;
  assert.equal(snapshot.rate_version_id, version.id);
  assert.equal(snapshot.rate_snapshot.appliedFactor, '0.02');
  assert.equal(snapshot.rate_snapshot.rateUnit, 'PERCENTAGE_POINTS');
  const query = app.get(CommissionQueryService);
  const detail = await query.getLedgerDetail(
    snapshot.id,
    snapshot.beneficiary_id,
  );
  assert.equal(detail.amount, '0.20');
  assert.equal('rateSnapshot' in detail, false);
  await assert.rejects(query.getLedgerDetail(snapshot.id, member.memberId), {
    status: 403,
  });
  const admin = await query.adminSearch({
    selectedMarket: 'MY',
    beneficiaryId: snapshot.beneficiary_id,
  });
  assert.equal(admin.entries.find((e) => e.id === snapshot.id)?.amount, '0.20');
  await assert.rejects(
    query.adminSearch({ selectedMarket: 'MY', market: 'SG' }),
    /CONTEXT_MISMATCH/,
  );
  const config = await ops.listRates(marketId);
  const current = config.definitions.find(
    (d) => d.current?.id === version.id,
  ).current;
  assert.equal(current.display_rate, '2');
  assert.equal(current.rate_unit, 'PERCENTAGE_POINTS');
  console.log('admin 2%, MY midnight, G2 before/after: 0.10 / 0.20');

  // An existing A preview and the next F checkout should retain independent terms.
  const store = owners[0];
  const input = { memberQrToken: buyer, amount: '100.00', marketId };
  const preview = (fields) =>
    tx.createPreview(store.owner, fields, randomUUID(), marketId, {});
  const confirm = (p) =>
    tx.confirm(store.owner, p.previewSessionId, {}, randomUUID(), {});
  const oldPreview = await preview(input);
  const [branch] = (
    await db.query(
      "SELECT qa.uid('store',1) id, qa.uid('version',ascii('F')) new_version",
    )
  ).rows;
  const next = await app
    .get(PackageService)
    .assign(
      marketId,
      branch.id,
      chain.admin,
      { service_fee_version_id: branch.new_version, is_default: true },
      randomUUID(),
      {},
    );
  const oldSale = await confirm(oldPreview);
  const newSale = await confirm(
    await preview({ ...input, packageId: next.id }),
  );
  const details = (
    await db.query(
      `SELECT m.amount::float8 fee, t.daily_reward_amount::float8 daily, t.reward_cap::float8 cap
       FROM transactions t JOIN transaction_mcp_debits m ON m.transaction_id=t.id
       WHERE t.transaction_number IN ($1,$2) ORDER BY t.transaction_number`,
      [oldSale.transactionNumber, newSale.transactionNumber],
    )
  ).rows;
  assert.deepEqual(details, [
    { fee: 2.5, daily: 0.0125, cap: 100 },
    { fee: 25, daily: 0.05, cap: 100 },
  ]);
  console.log(
    'A preview before F assignment; old and new confirmations',
    JSON.stringify(details),
  );
  const reader = app.get(DatabaseService).db;
  const boundary = new Date(midnight + 10000);
  await db.query(
    `INSERT INTO commission_rate_version(commission_type,generation,market,rate_value,rate_type,effective_from,effective_until,created_by,reason)
    VALUES('MEMBER_CONSUMPTION',2,'MY',3,'PERCENTAGE',$1,$2,$3,'QA bounded version')`,
    [new Date(midnight + 1), boundary, chain.admin],
  );
  assert.equal(
    await findSourceRate(reader, 'MEMBER_CONSUMPTION', 2, 'MY', boundary),
    null,
  );
  const [root] = (
    await db.query("SELECT qa.uid('member',1) id,qa.uid('member',2) parent")
  ).rows;
  await db.query(
    `INSERT INTO referral_relationship(referee_id,referrer_id,created_at)
    VALUES($1,$2,$3::timestamptz+interval '100 microseconds')`,
    [root.id, chain.parent_id, boundary],
  );
  const parent = async (t) =>
    (await referralChainAt(reader, root.id, new Date(boundary.getTime() + t)))
      .g1BeneficiaryId;
  assert.equal(await parent(0), null);
  await db.query(
    `INSERT INTO member_referrals(member_id,referrer_member_id,referral_code_snapshot,source,status,created_at)
    VALUES($1,$2,'QA','REGISTRATION','ACTIVE',$3::timestamptz+interval '2 milliseconds')`,
    [root.id, root.parent, boundary],
  );
  assert.equal(await parent(1), chain.parent_id);
  await assert.rejects(parent(2), /REFERRAL_CONFLICT/);
  await db.query(
    "UPDATE member_referrals SET status='VOIDED' WHERE member_id=$1",
    [root.id],
  );
  assert.equal(await parent(3), null);
  mock.timers.tick(10000);
  await activation.deactivate(chain.activation, chain.admin, 'MY', 'QA cutoff');
  const previous = await activeAgentAt(
    reader,
    chain.parent_id,
    'MY',
    new Date(midnight),
  );
  assert.equal(previous.revokedAt, boundary.toISOString());
  assert.equal(
    await activeAgentAt(reader, chain.parent_id, 'MY', boundary),
    null,
  );
  console.log(
    'rate expiry, referral timing/conflict/void and revocation cutoff passed',
  );
  // A delayed upgrade event also uses the agent's status at activation.
  const [upgrade] = (
    await db.query(
      `INSERT INTO agent_activation(member_id,status,market,activated_at)
    VALUES($1,'ACTIVE','MY',$2) RETURNING id`,
      [member.memberId, new Date(midnight)],
    )
  ).rows;
  const upgrades = app.get(AgentUpgradeCommissionService);
  const issuedUpgrade = await upgrades.processAgentUpgrade(upgrade.id);
  assert.deepEqual(
    issuedUpgrade.generations.map((g) => g.amount),
    ['88.0000000000', '38.0000000000'],
  );
  await activation.suspend(upgrade.id, chain.admin, 'MY', 'QA after upgrade');
  assert.equal(
    (await upgrades.processAgentUpgrade(upgrade.id)).processingId,
    issuedUpgrade.processingId,
  );

  const corrections = app.get(TransactionCorrectionService);
  await corrections.requestCorrection(
    owners[2].owner,
    String(after),
    'REFUND',
    { reasonCode: 'TEST_RETURN' },
    randomUUID(),
  );
  const [refund] = (
    await db.query(
      `SELECT r.id,r.transaction_id FROM correction_requests r JOIN transactions t
    ON r.transaction_id=t.id WHERE t.transaction_number=$1`,
      [after],
    )
  ).rows;
  const key = randomUUID();
  const execute = () => corrections.executeCorrection(refund.id, key);
  const result = await execute();
  assert.deepEqual(await execute(), result);
  const [totals] = (
    await db.query(
      `SELECT count(*)::integer reversed,
    bool_and(earn.amount=-rev.amount AND earn.rate_version_id=rev.rate_version_id AND earn.rate_snapshot=rev.rate_snapshot
      AND earn.beneficiary_id=rev.beneficiary_id) exact
    FROM commission_ledger earn JOIN commission_ledger rev ON rev.reversal_linkage=earn.id
    WHERE earn.source_reference=$1`,
      [refund.transaction_id],
    )
  ).rows;
  assert.deepEqual(totals, { reversed: 3, exact: true });
  console.log(
    'fixed upgrade, replay after suspension and switched-rate refund passed',
  );
  const adjustments = app.get(AdjustmentService);
  const requests = await Promise.all(
    Array.from({ length: 20 }, () =>
      adjustments.createAdjustment(
        chain.admin,
        chain.parent_id,
        '0.01',
        'MY',
        'MYR',
        'QA adjustment reference',
      ),
    ),
  );
  assert.equal(new Set(requests.map((r) => r.publicReference)).size, 20);
  assert.ok(
    requests.every((r) => /^ADJ-[0-9]{8}-[0-9]{5}$/.test(r.publicReference)),
  );
  await assert.rejects(
    adjustments.approveAdjustment(chain.admin, requests[0].adjustmentId),
    /same person/i,
  );
  const checker = randomUUID();
  const rejected = await adjustments.createAdjustment(
    chain.admin,
    chain.parent_id,
    '0.01',
    'MY',
    'MYR',
    'QA rejection',
  );
  assert.equal(
    (
      await adjustments.rejectAdjustment(
        checker,
        rejected.adjustmentId,
        'QA rejection',
      )
    ).status,
    'REJECTED',
  );
  await Promise.all(
    requests.map((r) => adjustments.approveAdjustment(checker, r.adjustmentId)),
  );
  const [refs] = (
    await db.query(`SELECT count(*)::int lines,count(distinct public_reference)::int refs,
    count(*) FILTER(WHERE entry_type='ADMIN_ADJUSTMENT')::int adjustments,
    bool_and(public_reference ~ '^COM-[0-9]{8}-(?!00000$)([0-9]{5}|(?!000)[0-9]{8})$') format_ok FROM commission_ledger`)
  ).rows;
  assert.equal(refs.lines, refs.refs);
  assert.equal(refs.adjustments, 20);
  assert.ok(refs.format_ok);
  console.log(
    'adjustment requests, checker separation and ledger references',
    refs,
  );
}
