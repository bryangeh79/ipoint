import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mock } from 'node:test';

// One RM100 purchase for each distinct standard daily rate. Check the exact
// last credit, the following day and a replay without shortening the cap.
export async function runNaturalCaps({
  db,
  tx,
  jobs,
  owners,
  marketId,
  start,
}) {
  const [guard] = (
    await db.query(
      'SELECT current_database() name, (SELECT count(*) FROM transactions) sales',
    )
  ).rows;
  assert.match(guard.name, /_cap$/);
  assert.equal(guard.sales, '0');
  const purchases = [
    { store: 0, days: 8000, daily: 0.0125 },
    { store: 1, days: 4000, daily: 0.025 },
    { store: 5, days: 2000, daily: 0.05 },
  ];
  for (const p of purchases) {
    const owner = owners[p.store].owner;
    const preview = await tx.createPreview(
      owner,
      {
        memberQrToken: 'qa-sixmonth-' + (p.store + 1),
        amount: '100.00',
        marketId,
      },
      randomUUID(),
      marketId,
      {},
    );
    p.number = (
      await tx.confirm(owner, preview.previewSessionId, {}, randomUUID(), {})
    ).transactionNumber;
  }
  const checkpoints = new Set(
    purchases.flatMap((p) => [p.days - 1, p.days, p.days + 1]),
  );
  for (let n = 1; n <= 8001; n++) {
    mock.timers.setTime(start + n * 86400000);
    const params = {
      marketId,
      marketTimezone: 'Asia/Kuala_Lumpur',
      localBusinessDate: new Date().toISOString().slice(0, 10),
    };
    const run = await jobs.processDailyAccruals(params);
    assert.equal(run.failedCount, 0);
    assert.equal(
      run.processedCount,
      purchases.filter((p) => n <= p.days).length,
    );
    if (!checkpoints.has(n)) continue;
    assert.equal((await jobs.processDailyAccruals(params)).processedCount, 0);
    for (const p of purchases) {
      const [row] = (
        await db.query(
          `
        SELECT rp.status, rp.total_earned::float8 earned, w.available_balance::float8 available,
          (SELECT count(*)::integer FROM reward_daily_accruals a WHERE a.reward_plan_id=rp.id) credits
        FROM transactions t JOIN reward_plans rp ON rp.source_id=t.id
        JOIN member_wallet_accounts w ON w.member_id=t.member_id WHERE t.transaction_number=$1`,
          [p.number],
        )
      ).rows;
      const credits = Math.min(n, p.days);
      const earned = Number((credits * p.daily).toFixed(4));
      assert.deepEqual(row, {
        status: n >= p.days ? 'CAPPED' : 'ACTIVE',
        earned,
        available: earned,
        credits,
      });
      if (Math.abs(n - p.days) <= 1)
        console.log('Natural cap', p.daily, n, JSON.stringify(row));
    }
  }
}
