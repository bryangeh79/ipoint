import { Inject, Injectable } from '@nestjs/common';
import { markets } from '@ipoint/database';
import { asc, eq, sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service.js';

export interface MerchantStore extends Record<string, unknown> {
  branch_id: string;
  market_id: string;
  name: string;
  merchant_id: string;
  market_name: string;
  status: string;
  /** `full` for the owner, `sales` for staff who only handle sales. */
  access: 'full' | 'sales';
}

/** Which stores a signed-in account can open (D-102). It grants nothing. */
@Injectable()
export class MerchantStoresService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
  ) {}

  /**
   * The same stores that `MerchantService.assertOwnership` (full) and the
   * transaction services (sales) let this account open. A store stays in the
   * list whatever its status, because those checks do not look at it either.
   */
  async list(accountId: string): Promise<MerchantStore[]> {
    const result = await this.database.db.execute<MerchantStore>(sql`
      SELECT branch.id AS branch_id,
             branch.market_id,
             branch.name,
             branch.merchant_id,
             market.name AS market_name,
             branch.status::text AS status,
             CASE WHEN access.access_type = 'PRIMARY_OWNER'
                  THEN 'full' ELSE 'sales' END AS access
        FROM merchant_account_access access
        JOIN merchant_branches branch
          ON branch.merchant_group_id = access.merchant_group_id
        JOIN markets market ON market.id = branch.market_id
       WHERE access.account_id = ${accountId}
         AND access.access_type::text IN (
           'PRIMARY_OWNER', 'OWNER', 'ADMIN', 'CASHIER'
         )
       ORDER BY branch.name, branch.merchant_id
    `);
    return result.rows;
  }

  /** Markets a new merchant can register in, without any other detail. */
  async registrationMarkets() {
    return this.database.db
      .select({ id: markets.id, code: markets.code, name: markets.name })
      .from(markets)
      .where(eq(markets.status, 'ACTIVE'))
      .orderBy(asc(markets.name), asc(markets.code));
  }
}
