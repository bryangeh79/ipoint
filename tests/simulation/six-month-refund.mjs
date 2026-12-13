import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { TransactionCorrectionService } from '../../apps/api/dist/transaction/transaction-correction.service.js';

// Run on a copy of the reconciled database so the original six-month result stays reproducible.
export async function runRefund({ app, db }) {
  assert.match(
    (await db.query('select current_database() name')).rows[0].name,
    /_refund$/,
  );
  const {
    rows: [sale],
  } = await db.query(`
    SELECT t.id,t.transaction_number::text AS number,t.member_id,t.merchant_branch_id,
           qa.uid('owner',s.store_no) AS owner, f.amount AS fee, rp.total_earned AS issued
    FROM qa.sales s JOIN transactions t USING(transaction_number)
    JOIN transaction_service_fees f ON f.transaction_id=t.id
    JOIN reward_plans rp ON rp.source_id=t.id
    WHERE rp.total_earned>0 AND s.business_day < DATE '2026-11-01' AND
      (SELECT count(*) FROM commission_ledger c WHERE c.source_reference=t.id::text)=3
    ORDER BY s.seq LIMIT 1`);
  assert.ok(sale);
  const corrections = app.get(TransactionCorrectionService);
  const balances = async () =>
    (
      await db.query(
        `SELECT w.available_balance AS points,
    w.pending_balance AS pending,m.available_balance AS mcp
    FROM member_wallet_accounts w CROSS JOIN mcp_accounts m
    WHERE w.member_id=$1 AND m.merchant_branch_id=$2`,
        [sale.member_id, sale.merchant_branch_id],
      )
    ).rows[0];
  const before = await balances();
  const requestKey = randomUUID();
  const request = () =>
    corrections.requestCorrection(
      sale.owner,
      sale.number,
      'REFUND',
      { reasonCode: 'TEST_RETURN' },
      requestKey,
    );
  await request();
  assert.deepEqual(await balances(), before);
  const {
    rows: [correction],
  } = await db.query(
    'SELECT id FROM correction_requests WHERE transaction_id=$1',
    [sale.id],
  );
  const executionKey = randomUUID();
  await corrections.executeCorrection(correction.id, executionKey);
  const after = await balances();
  const {
    rows: [checks],
  } = await db.query(
    `SELECT $1::numeric-$2::numeric=$3::numeric AS points,
    $4::numeric-$5::numeric=$6::numeric AS mcp,
    (SELECT count(*) FROM commission_ledger c JOIN commission_ledger rev ON rev.reversal_linkage=c.id
      WHERE c.source_reference=$7 AND rev.amount=-c.amount AND rev.beneficiary_id=c.beneficiary_id
      AND rev.rate_version_id=c.rate_version_id) AS reversed`,
    [
      before.points,
      after.points,
      sale.issued,
      after.mcp,
      before.mcp,
      sale.fee,
      sale.id,
    ],
  );
  assert.deepEqual(checks, { points: true, mcp: true, reversed: '3' });
  assert.equal(before.pending, after.pending);
  await request();
  await corrections.executeCorrection(correction.id, executionKey);
  assert.deepEqual(await balances(), after);
  console.log(
    'Full refund and replay',
    JSON.stringify({
      number: sale.number,
      issued: sale.issued,
      fee: sale.fee,
      checks,
      before,
      after,
    }),
  );
}
