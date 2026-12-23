import { ForbiddenException } from '@nestjs/common';
import { type Database } from '@ipoint/database';
import { Decimal } from 'decimal.js';
import { sql } from 'drizzle-orm';
import { resolveLocalMidnight } from '../admin-reward/admin-reward.service.js';
import {
  purchaseRewardAmount,
  purchaseRewardRuleQuery,
  type PurchaseRewardRule,
} from './purchase-reward-rules.js';
import type { PurchaseRewardListQueryDto } from './reward.dto.js';
import type {
  MemberPurchaseReward,
  MemberPurchaseRewardsPage,
} from './reward.types.js';

const Points = Decimal.clone({ precision: 80 });

interface PurchaseRow {
  id: string;
  transactionNumber: string;
  merchantName: string;
  merchantId: string;
  purchaseDate: string;
  purchaseAmount: string;
  currency: string;
  status: MemberPurchaseReward['status'];
  totalEarned: string;
  capAmount: string;
  principal: string;
  packageReference: string | null;
  rewardRuleVersionId: string;
  nextDate: string | null;
  startDate: string;
  eligible: boolean;
  position: number;
  issued: string;
  unreconciled: boolean;
}

export async function readMemberPurchaseRewards(
  db: Database,
  memberId: string,
  { marketId, page, pageSize }: PurchaseRewardListQueryDto,
): Promise<MemberPurchaseRewardsPage> {
  const now = new Date();
  const offset = (page - 1) * pageSize;
  return db.transaction(
    async (tx) => {
      const {
        rows: [market],
      } = await tx.execute<{
        timezone: string;
        today: string;
      }>(sql`
      SELECT m.timezone, (${now}::timestamptz AT TIME ZONE m.timezone)::date::text AS today
      FROM markets m JOIN member_market_preferences preference ON preference.market_id = m.id
      WHERE m.id = ${marketId} AND preference.member_id = ${memberId} AND preference.is_enabled
    `);
      if (!market) {
        throw new ForbiddenException({
          code: 'REWARD_MARKET_ACCESS_DENIED',
          message: 'This market is not enabled for the member.',
        });
      }

      const {
        rows: [result],
      } = await tx.execute<{ total: number; purchases: PurchaseRow[] }>(sql`
      WITH purchases AS (
        SELECT plan.id, purchase.transaction_number::text AS "transactionNumber",
          branch.name AS "merchantName", plan.merchant_id AS "merchantId",
          (purchase.confirmed_at AT TIME ZONE ${market.timezone})::date::text AS "purchaseDate",
          purchase.purchase_amount::text AS "purchaseAmount", purchase.currency,
          plan.status, plan.total_earned::text AS "totalEarned",
          purchase.reward_cap::text AS "capAmount", purchase.reward_principal::text AS principal,
          COALESCE(purchase.merchant_package_snapshot->>'packageReference', profile.code) AS "packageReference",
          purchase.reward_rule_version_id AS "rewardRuleVersionId",
          plan.next_settlement_business_date::text AS "nextDate",
          purchase.reward_start_business_date::text AS "startDate",
          (plan.status IN ('SCHEDULED', 'ACTIVE')
            AND purchase.status IN ('CONFIRMED', 'REFUND_REQUESTED', 'REVERSAL_REQUESTED')) AS eligible,
          row_number() OVER (ORDER BY purchase.confirmed_at DESC, purchase.transaction_number DESC)::int AS position
        FROM reward_plans plan
        JOIN transactions purchase ON purchase.id = plan.source_id
          AND purchase.member_id = plan.member_id AND purchase.market_id = plan.market_id
          AND purchase.merchant_branch_id = plan.merchant_id
        JOIN merchant_branches branch ON branch.id = plan.merchant_id AND branch.market_id = plan.market_id
        LEFT JOIN service_fee_versions version ON
          version.id::text = purchase.merchant_package_snapshot->>'serviceFeeVersionId'
        LEFT JOIN service_fee_profiles profile ON profile.id = version.service_fee_profile_id
        WHERE plan.source_type = 'TRANSACTION' AND plan.member_id = ${memberId}
          AND plan.market_id = ${marketId}
      ), relevant AS (
        SELECT p.*, COALESCE(history.issued, '0') AS issued,
          COALESCE(history.unreconciled, false) AS unreconciled
        FROM purchases p
        LEFT JOIN LATERAL (
          SELECT SUM(accrual.amount) FILTER (WHERE accrual.ledger_entry_type = 'AVAILABLE')::text AS issued,
            BOOL_OR(accrual.ledger_entry_type = 'PENDING'
              OR accrual.market_local_date >= p."nextDate"::date) AS unreconciled
          FROM reward_daily_accruals accrual
          WHERE accrual.reward_plan_id = p.id AND accrual.member_id = ${memberId}
            AND accrual.market_id = ${marketId}
        ) history ON true
        WHERE p.eligible OR p.position BETWEEN ${offset + 1} AND ${offset + pageSize}
      )
      SELECT (SELECT count(*)::int FROM purchases) AS total,
        COALESCE(jsonb_agg(to_jsonb(relevant) ORDER BY position), '[]'::jsonb) AS purchases
      FROM relevant
    `);
      if (!result)
        throw new Error('Purchase reward summary could not be read.');

      const midnights = new Map<string, string>();
      const candidates = result.purchases.flatMap((purchase) => {
        const day = purchase.nextDate;
        if (
          !purchase.eligible ||
          !day ||
          day < market.today ||
          day < purchase.startDate ||
          day <= purchase.purchaseDate ||
          purchase.unreconciled
        )
          return [];
        let midnight = midnights.get(day);
        if (!midnight) {
          const resolved = resolveLocalMidnight(day, market.timezone);
          if (!resolved) return [];
          midnight = resolved.toISOString();
          midnights.set(day, midnight);
        }
        return [
          {
            id: purchase.id,
            merchant_id: purchase.merchantId,
            package_reference: purchase.packageReference,
            recorded_rule_id: purchase.rewardRuleVersionId,
            midnight,
          },
        ];
      });
      const rules = new Map<string, PurchaseRewardRule>();
      if (candidates.length > 0) {
        const { rows } = await tx.execute<
          PurchaseRewardRule & { planId: string }
        >(sql`
        SELECT candidate.id AS "planId", rule.*
        FROM jsonb_to_recordset(${JSON.stringify(candidates)}::jsonb)
          AS candidate(id uuid, merchant_id uuid, package_reference text, recorded_rule_id uuid, midnight timestamptz)
        CROSS JOIN LATERAL (
          ${purchaseRewardRuleQuery(
            sql`${marketId}::uuid`,
            sql`candidate.merchant_id`,
            sql`candidate.package_reference`,
            sql`candidate.midnight`,
            sql`candidate.recorded_rule_id`,
          )}
          LIMIT 1
        ) rule
      `);
        for (const row of rows) rules.set(row.planId, row);
      }

      let nextDate: string | null = null;
      let nextAmount = new Points(0);
      let estimatedRemaining = new Points(0);
      let awaitingEstimate = false;
      let firstUncertainDate: string | null = null;
      const items: MemberPurchaseReward[] = [];
      for (const purchase of result.purchases) {
        const rule = rules.get(purchase.id);
        const day = purchase.nextDate;
        const remaining = Points.max(
          0,
          new Points(purchase.capAmount).minus(purchase.issued),
        );
        if (purchase.eligible)
          estimatedRemaining = estimatedRemaining.plus(remaining);
        const amount = rule
          ? purchaseRewardAmount(
              purchase.principal,
              rule,
              remaining.toFixed(10),
            )
          : null;
        const nextCredit =
          day && rule && amount !== null
            ? { businessDate: day, dailyRate: rule.rewardRate, amount }
            : null;
        const awaiting = purchase.eligible && remaining.gt(0) && !nextCredit;
        awaitingEstimate ||= awaiting;
        if (
          awaiting &&
          day &&
          (!firstUncertainDate || day < firstUncertainDate)
        ) {
          firstUncertainDate = day;
        }
        if (nextCredit && new Points(nextCredit.amount).gt(0)) {
          if (!nextDate || nextCredit.businessDate < nextDate) {
            nextDate = nextCredit.businessDate;
            nextAmount = new Points(0);
          }
          if (nextCredit.businessDate === nextDate)
            nextAmount = nextAmount.plus(nextCredit.amount);
        }
        if (
          purchase.position <= offset ||
          purchase.position > offset + pageSize
        )
          continue;
        items.push({
          id: purchase.id,
          transactionNumber: purchase.transactionNumber,
          merchantName: purchase.merchantName,
          purchaseDate: purchase.purchaseDate,
          purchaseAmount: purchase.purchaseAmount,
          currency: purchase.currency,
          status: purchase.status,
          totalEarned: purchase.totalEarned,
          capAmount: purchase.capAmount,
          remainingToCap: remaining.toFixed(10),
          includedInRemainingEstimate: purchase.eligible,
          scheduledBusinessDate: purchase.eligible ? day : null,
          nextCredit,
          awaitingEstimate: awaiting,
        });
      }
      return {
        items,
        page,
        pageSize,
        total: result.total,
        totalPages: Math.ceil(result.total / pageSize),
        estimatedRemaining: estimatedRemaining.toFixed(10),
        nextCredit:
          nextDate && (!firstUncertainDate || firstUncertainDate >= nextDate)
            ? { businessDate: nextDate, amount: nextAmount.toFixed(10) }
            : null,
        awaitingEstimate,
      };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}
