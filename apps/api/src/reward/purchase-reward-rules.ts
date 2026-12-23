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

const packageMaxRates = JSON.stringify(REWARD_PACKAGE_REFERENCE_MAX_RATE);

export type RewardPackageReference =
  keyof typeof REWARD_PACKAGE_REFERENCE_MAX_RATE;

/** The packages one store sells and the daily maximum they put on its rate. */
export interface StorePackageLimit {
  /** Package letters sold; null stands for a special fee, which has none. */
  packageReferences: Array<string | null>;
  /** The lowest maximum among them; null when no package limits the rate. */
  lowest: { packageReference: string; maxRatePerDay: string } | null;
}

export function packageMaxRate(packageReference: string | null): string | null {
  return packageReference !== null &&
    Object.hasOwn(REWARD_PACKAGE_REFERENCE_MAX_RATE, packageReference)
    ? REWARD_PACKAGE_REFERENCE_MAX_RATE[
        packageReference as RewardPackageReference
      ]
    : null;
}

/** Packages the store sells at that instant, by their fee version dates. */
export async function findStorePackageLimit(
  database: Pick<Database, 'execute'>,
  merchantBranchId: string,
  at: Date,
): Promise<StorePackageLimit> {
  const { rows } = await database.execute<{
    code: string | null;
    sold: boolean;
  }>(sql`
    SELECT profile.code,
           bool_or(assignment.special_percentage_id IS NOT NULL OR (
             version.status IN ('ACTIVE', 'SCHEDULED')
             AND version.effective_from <= ${at}::timestamptz
             AND (version.effective_to IS NULL OR version.effective_to > ${at}::timestamptz)
           )) AS sold
      FROM merchant_package_assignments assignment
      LEFT JOIN service_fee_versions version ON version.id = assignment.service_fee_version_id
      LEFT JOIN service_fee_profiles profile ON profile.id = version.service_fee_profile_id
     WHERE assignment.merchant_branch_id = ${merchantBranchId}::uuid
       AND assignment.status = 'ACTIVE'
     GROUP BY profile.code
     ORDER BY profile.code
  `);
  // With nothing on sale by then, the packages assigned today still limit it.
  const sold = rows.some((row) => row.sold)
    ? rows.filter((row) => row.sold)
    : rows;
  const packageReferences = sold.map((row) => row.code);
  let lowest: StorePackageLimit['lowest'] = null;
  for (const packageReference of packageReferences) {
    const maxRatePerDay = packageMaxRate(packageReference);
    if (
      packageReference !== null &&
      maxRatePerDay !== null &&
      (!lowest || new Decimal(maxRatePerDay).lt(lowest.maxRatePerDay))
    )
      lowest = { packageReference, maxRatePerDay };
  }
  return { packageReferences, lowest };
}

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
  recordedRuleId: string | null = null,
): Promise<PurchaseRewardRule[]> {
  const result = await database.execute<PurchaseRewardRule>(
    purchaseRewardRuleQuery(
      sql`${marketId}::uuid`,
      sql`${merchantBranchId}::uuid`,
      sql`${packageReference}::text`,
      sql`${effectiveAt}::timestamptz`,
      sql`${recordedRuleId}::uuid`,
    ),
  );
  return result.rows;
}

/**
 * Rules in effect at that instant, for a new sale or for one day of a recorded
 * sale, which follows rate changes (D-097). A store rate above the maximum of
 * the package sold is skipped (D-096), so the package's own rate comes first.
 * If the package has none, a recorded sale uses the rule it was recorded with,
 * within the same maximum, so its daily credit does not fail. A new sale has
 * no recorded rule.
 */
export function purchaseRewardRuleQuery(
  marketId: SQL,
  merchantBranchId: SQL,
  packageReference: SQL,
  effectiveAt: SQL,
  recordedRuleId: SQL,
): SQL {
  return sql`
    SELECT rule.id,
           CASE WHEN effective.over_maximum
             THEN LEAST(rule.reward_rate, (${packageMaxRates}::jsonb ->> ${packageReference})::numeric)::numeric(38, 10)
             ELSE rule.reward_rate END AS "rewardRate", rule.cap_type AS "capType",
           rule.cap_value AS "capValue", rule.minimum_reward AS "minimumReward",
           (effective.merchant_branch_id IS NOT NULL
             OR effective.package_reference IS NOT NULL) AS dedicated
      FROM (
        SELECT DISTINCT ON (market_id, merchant_branch_id, package_reference)
               id, market_id, merchant_branch_id, package_reference,
               COALESCE(merchant_branch_id IS NOT NULL AND reward_rate >
                 (${packageMaxRates}::jsonb ->> ${packageReference})::numeric, false) AS over_maximum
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
      ) effective
      JOIN reward_rule_versions rule ON rule.id = CASE
        WHEN effective.over_maximum THEN ${recordedRuleId} ELSE effective.id END
     ORDER BY (effective.merchant_branch_id IS NOT NULL
                AND NOT effective.over_maximum) DESC,
              effective.package_reference IS NOT NULL DESC,
              effective.over_maximum DESC,
              effective.market_id IS NOT NULL DESC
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
