import { sql } from 'drizzle-orm';

/**
 * What store `b` sells now, by the rules checkout uses to accept a package.
 * A special fee has no package, so its code and name are null. It has no dates
 * of its own and applies for as long as its assignment is active.
 */
export const STORE_OFFERS_SQL = `
  select a.id, a.is_default, profile.code, profile.name, profile.description, fee.rate
    from merchant_package_assignments a
    left join service_fee_versions fee on fee.id = a.service_fee_version_id
    left join service_fee_profiles profile on profile.id = fee.service_fee_profile_id
    left join special_percentages special on special.id = a.special_percentage_id
   where a.merchant_branch_id = b.id
     and a.status = 'ACTIVE'
     and ((fee.status = 'ACTIVE'
           and fee.effective_from <= now()
           and (fee.effective_to is null or fee.effective_to > now())
           and (fee.market_id is null or fee.market_id = b.market_id)
           and (profile.market_id is null or profile.market_id = b.market_id))
       or (special.id is not null
           and (special.market_id is null or special.market_id = b.market_id)))`;

export const storeOffersQuery = sql.raw(STORE_OFFERS_SQL);
