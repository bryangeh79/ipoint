import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mock } from 'node:test';
import { AuthService } from '../../apps/api/dist/auth/auth.service.js';
import { MemberQrService } from '../../apps/api/dist/member-qr/member-qr.service.js';
import { AgentActivationService } from '../../apps/api/dist/domain/agent-activation/service.js';
import { PackageService } from '../../apps/api/dist/merchant/package.service.js';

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
    return (
      await tx.confirm(owner, preview.previewSessionId, {}, randomUUID(), {})
    ).transactionNumber;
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
  console.log(
    'normal registration',
    JSON.stringify({ links, earnings: await earnings(number) }),
  );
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
  console.log(
    'active at confirmation, suspended before dispatch',
    JSON.stringify(await earnings(first)),
  );
  const second = await checkout(buyer);
  mock.timers.tick(60000);
  await activation.reactivate(chain.activation, chain.admin, 'MY');
  console.log(
    'suspended at confirmation, active before dispatch',
    JSON.stringify(await earnings(second)),
  );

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
}
