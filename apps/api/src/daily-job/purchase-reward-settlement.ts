import {
  memberWalletAccounts,
  memberWalletEntries,
  rewardDailyAccruals,
  rewardPlans,
  type Database,
} from '@ipoint/database';
import { and, eq, sql } from 'drizzle-orm';
import { Decimal } from 'decimal.js';
import {
  findPurchaseRewardRules,
  purchaseRewardAmount,
} from '../reward/purchase-reward-rules.js';
import type {
  EligibleRewardPlan,
  ProcessDailyAccrualsParams,
} from './job.types.js';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
const Balance = Decimal.clone({
  precision: 80,
  rounding: Decimal.ROUND_HALF_UP,
});

// Work inside a per-plan savepoint. Match the correction writer's plan ->
// wallet lock order, retaining the original checkout entry for audit.
export async function settlePurchaseReward(
  tx: Tx,
  plan: EligibleRewardPlan,
  purchase: NonNullable<EligibleRewardPlan['purchase']>,
  day: ProcessDailyAccrualsParams,
  midnight: Date,
): Promise<typeof rewardDailyAccruals.$inferSelect | null> {
  const [current] = await tx
    .select({
      status: rewardPlans.status,
      next: rewardPlans.nextSettlementBusinessDate,
    })
    .from(rewardPlans)
    .where(
      and(eq(rewardPlans.id, plan.id), eq(rewardPlans.marketId, day.marketId)),
    );
  if (current?.status !== 'SCHEDULED' && current?.status !== 'ACTIVE')
    return null;
  if (current.next && current.next < day.localBusinessDate) {
    throw new Error(
      `An earlier purchase settlement is required for ${current.next}.`,
    );
  }
  if (current.next && current.next > day.localBusinessDate) return null;
  if (!current.next) {
    // Previously scheduled purchases enter the ordered flow on their first
    // attempted day. Keep the checkpoint even if the money write rolls back.
    await tx
      .update(rewardPlans)
      .set({ nextSettlementBusinessDate: day.localBusinessDate })
      .where(eq(rewardPlans.id, plan.id));
  }
  return tx.transaction((savepoint) =>
    writePurchaseSettlement(
      savepoint,
      plan,
      purchase,
      day,
      midnight,
      current.status === 'SCHEDULED',
    ),
  );
}

async function writePurchaseSettlement(
  tx: Tx,
  plan: EligibleRewardPlan,
  purchase: NonNullable<EligibleRewardPlan['purchase']>,
  day: ProcessDailyAccrualsParams,
  midnight: Date,
  firstSettlement: boolean,
): Promise<typeof rewardDailyAccruals.$inferSelect | null> {
  const {
    rows: [history],
  } = await tx.execute<{
    issued: string;
    oldPending: boolean;
    alreadySettled: boolean;
  }>(sql`
    SELECT COALESCE(SUM(amount) FILTER (WHERE ledger_entry_type = 'AVAILABLE'), 0)::text AS issued,
           COALESCE(BOOL_OR(ledger_entry_type = 'PENDING'), false) AS "oldPending",
           COALESCE(BOOL_OR(market_local_date = ${day.localBusinessDate}), false) AS "alreadySettled"
      FROM reward_daily_accruals
     WHERE reward_plan_id = ${plan.id} AND market_id = ${day.marketId} AND member_id = ${plan.memberId}
  `);
  if (!history)
    throw new Error('The purchase reward history could not be checked.');
  if (history.oldPending)
    throw new Error(
      'Historical daily pending accruals require reconciliation before settlement.',
    );
  if (history.alreadySettled)
    throw new Error(
      'The purchase settlement checkpoint and accrual history disagree.',
    );

  const [rule] = await findPurchaseRewardRules(
    tx,
    day.marketId,
    purchase.merchantBranchId,
    purchase.packageReference,
    midnight,
    purchase.rewardRuleVersionId,
  );
  if (!rule)
    throw new Error('No effective reward rule for the purchase business date.');
  const remaining = Balance.max(
    0,
    new Balance(purchase.cap).minus(history.issued),
  );
  const amount = purchaseRewardAmount(
    purchase.principal,
    rule,
    remaining.toFixed(10),
  );
  const newTotal = new Balance(history.issued).plus(amount);
  const now = new Date();
  const accrued = new Balance(amount).gt(0);
  let accrual: typeof rewardDailyAccruals.$inferSelect | null = null;
  if (accrued) {
    const [inserted] = await tx
      .insert(rewardDailyAccruals)
      .values({
        rewardPlanId: plan.id,
        memberId: plan.memberId,
        marketId: day.marketId,
        rewardRuleVersionId: rule.id,
        appliedRate: rule.rewardRate,
        marketTimezone: day.marketTimezone,
        marketLocalDate: day.localBusinessDate,
        executedAtUtc: now,
        createdAt: now,
        amount,
        ledgerEntryType: 'AVAILABLE',
        idempotencyKey: `DAILY_ACCRUAL:${plan.id}:${day.localBusinessDate}`,
        auditCorrelationId: plan.id,
      })
      .returning();
    if (!inserted) throw new Error('The daily accrual could not be recorded.');
    accrual = inserted;
  }

  const {
    rows: [original],
  } = await tx.execute<{ amount: string }>(sql`
    SELECT amount FROM member_wallet_entries
     WHERE idempotency_key = ${`reward:tx:${purchase.id}`} AND entry_type = 'PENDING'
       AND reference_type = 'TRANSACTION' AND reference_id = ${purchase.id}
       AND market_id = ${day.marketId} AND member_id = ${plan.memberId}
       AND NOT EXISTS (SELECT 1 FROM member_wallet_entries released_entry
         WHERE released_entry.idempotency_key = ${`reward:pending-release:${purchase.id}`})
  `);
  if (original || accrual) {
    await tx
      .insert(memberWalletAccounts)
      .values({
        memberId: plan.memberId,
        marketId: day.marketId,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing();
    const [wallet] = await tx
      .select()
      .from(memberWalletAccounts)
      .where(
        and(
          eq(memberWalletAccounts.memberId, plan.memberId),
          eq(memberWalletAccounts.marketId, day.marketId),
        ),
      )
      .for('update');
    if (!wallet)
      throw new Error('The member wallet could not be locked for settlement.');
    const {
      rows: [sequence],
    } = await tx.execute<{ nextSequence: string }>(sql`
      SELECT (COALESCE(MAX(entry_sequence), 0) + 1)::text AS "nextSequence"
        FROM member_wallet_entries WHERE wallet_account_id = ${wallet.id}
    `);
    let nextSequence = BigInt(sequence?.nextSequence ?? '1');
    const base = {
      walletAccountId: wallet.id,
      memberId: plan.memberId,
      marketId: day.marketId,
      actorId: 'SYSTEM',
      marketTimezone: day.marketTimezone,
      createdAt: now,
    };
    const pending = new Balance(wallet.pendingBalance).minus(
      original?.amount ?? '0',
    );
    if (pending.lt(0))
      throw new Error(
        'The pending balance does not cover the original purchase reservation.',
      );
    const available = new Balance(wallet.availableBalance).plus(amount);
    if (original) {
      await tx.insert(memberWalletEntries).values({
        ...base,
        entrySequence: nextSequence++,
        entryType: 'PENDING_RELEASE',
        amount: original.amount,
        balanceBefore: wallet.pendingBalance,
        balanceAfter: pending.toFixed(10),
        idempotencyKey: `reward:pending-release:${purchase.id}`,
        referenceType: 'TRANSACTION_REWARD_PENDING_RELEASE',
        referenceId: purchase.id,
        reason: 'TRANSACTION_REWARD_PENDING_RELEASE',
      });
    }
    if (accrual) {
      await tx.insert(memberWalletEntries).values({
        ...base,
        entrySequence: nextSequence,
        entryType: 'AVAILABLE',
        amount,
        balanceBefore: wallet.availableBalance,
        balanceAfter: available.toFixed(10),
        idempotencyKey: `reward:available:${plan.id}:${day.localBusinessDate}`,
        referenceType: 'DAILY_REWARD_ACCRUAL',
        referenceId: accrual.id,
        reason: 'DAILY_REWARD_ACCRUAL',
      });
    }
    await tx
      .update(memberWalletAccounts)
      .set({
        pendingBalance: pending.toFixed(10),
        availableBalance: available.toFixed(10),
        version: sql`${memberWalletAccounts.version} + 1`,
        updatedAt: now,
      })
      .where(eq(memberWalletAccounts.id, wallet.id));
  }
  await tx
    .update(rewardPlans)
    .set({
      status: newTotal.gte(purchase.cap) ? 'CAPPED' : 'ACTIVE',
      totalEarned: newTotal.toFixed(10),
      nextSettlementBusinessDate: sql`(${day.localBusinessDate}::date + 1)`,
      ...(firstSettlement ? { activatedAt: midnight } : {}),
      updatedAt: now,
    })
    .where(eq(rewardPlans.id, plan.id));
  return accrual;
}
