import type { Database } from '@ipoint/database';
import { sql } from 'drizzle-orm';
import { storeOffersQuery } from '../merchant/store-offers.js';
import { purchaseRewardRuleQuery } from '../reward/purchase-reward-rules.js';

/**
 * The daily rate a new sale would get at each store, by branch. A store is left
 * out when checkout would refuse the sale: its default package has no rate of
 * its own (D-094), or no rule caps the reward. Without a default package, the
 * rate counts only if everything the store sells shares it.
 */
export async function readStoreRewardRates(
  database: Pick<Database, 'execute'>,
  branchIds: string[],
): Promise<Map<string, string>> {
  if (branchIds.length === 0) return new Map();
  const { rows } = await database.execute<{
    branchId: string;
    rate: string | null;
  }>(sql`
    SELECT b.id AS "branchId",
           (CASE
             WHEN bool_or(offer.is_default) THEN max(reward.rate) FILTER (WHERE offer.is_default)
             WHEN count(DISTINCT COALESCE(reward.rate, -1)) = 1 THEN max(reward.rate)
           END)::text AS rate
      FROM merchant_branches b
     CROSS JOIN LATERAL (${storeOffersQuery}) offer
     CROSS JOIN LATERAL (
       SELECT CASE WHEN (array_agg(rule.dedicated))[1] AND bool_or(rule."capType" <> 'NONE')
                THEN (array_agg(rule."rewardRate"))[1] END AS rate
         FROM (${purchaseRewardRuleQuery(
           sql`b.market_id`,
           sql`b.id`,
           sql`offer.code`,
           sql`now()`,
           sql`NULL::uuid`,
         )}) rule
     ) reward
     WHERE b.id IN (${sql.join(
       branchIds.map((id) => sql`${id}::uuid`),
       sql`, `,
     )})
     GROUP BY b.id
  `);
  return new Map(
    rows.flatMap(({ branchId, rate }) =>
      rate === null ? [] : [[branchId, rate]],
    ),
  );
}
