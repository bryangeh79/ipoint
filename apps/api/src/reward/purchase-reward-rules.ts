import type { Database } from '@ipoint/database';
import { Decimal } from 'decimal.js';
import { sql, type SQL } from 'drizzle-orm';

export const REWARD_PACKAGE_REFERENCE_MAX_RATE = {
  A: '0.0125',
  B: '0.025',
  C: '0.05',
  D: '0.05',
  E: '0.05',
  F: '0.05',
} as const;

export type RewardPackageReference =
  keyof typeof REWARD_PACKAGE_REFERENCE_MAX_RATE;

export interface PurchaseRewardRule {
  [key: string]: unknown;
  id: string;
  rewardRate: string;
  capType: 'NONE' | 'FLAT' | 'RATIO';
  capValue: string;
  minimumReward: string;
  /** Set for this branch or its package, not market-wide or global. */
  dedicated: boolean;
}

export async function findPurchaseRewardRules(
  database: Pick<Database, 'execute'>,
  marketId: string,
  merchantBranchId: string | null,
  packageReference: string | null,
  effectiveAt: Date,
): Promise<PurchaseRewardRule[]> {
  const result = await database.execute<PurchaseRewardRule>(
    purchaseRewardRuleQuery(
      sql`${marketId}::uuid`,
      sql`${merchantBranchId}::uuid`,
      sql`${packageReference}::text`,
      sql`${effectiveAt}::timestamptz`,
    ),
  );
  return result.rows;
}

export function purchaseRewardRuleQuery(
  marketId: SQL,
  merchantBranchId: SQL,
  packageReference: SQL,
  effectiveAt: SQL,
): SQL {
  return sql`
    SELECT id, reward_rate AS "rewardRate", cap_type AS "capType",
           cap_value AS "capValue", minimum_reward AS "minimumReward",
           (merchant_branch_id IS NOT NULL OR package_reference IS NOT NULL) AS dedicated
      FROM (
        SELECT DISTINCT ON (market_id, merchant_branch_id, package_reference)
               id, reward_rate, cap_type, cap_value, minimum_reward,
               market_id, merchant_branch_id, package_reference
          FROM reward_rule_versions
         WHERE archived_at IS NULL AND effective_from <= ${effectiveAt}
           AND (effective_to IS NULL OR effective_to > ${effectiveAt})
           AND ((market_id = ${marketId} AND (
             merchant_branch_id = ${merchantBranchId}
             OR (merchant_branch_id IS NULL AND (
               package_reference IS NULL OR package_reference = ${packageReference}
             ))
           )) OR (market_id IS NULL AND merchant_branch_id IS NULL AND package_reference IS NULL))
         ORDER BY market_id, merchant_branch_id, package_reference,
                  effective_from DESC, created_at DESC, id DESC
      ) effective_rules
     ORDER BY merchant_branch_id IS NOT NULL DESC,
              package_reference IS NOT NULL DESC, market_id IS NOT NULL DESC
  `;
}

const Financial = Decimal.clone({
  precision: 80,
  rounding: Decimal.ROUND_HALF_UP,
});

export function purchaseRewardAmount(
  principal: string,
  rule: Pick<PurchaseRewardRule, 'rewardRate' | 'minimumReward'>,
  remainingCap: string,
): string {
  const daily = new Financial(principal)
    .mul(rule.rewardRate)
    .div(100)
    .toDecimalPlaces(10);
  return Financial.min(
    Financial.max(daily, rule.minimumReward),
    remainingCap,
  ).toFixed(10);
}
