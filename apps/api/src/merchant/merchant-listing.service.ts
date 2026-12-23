import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service.js';
import { AuditService } from '../platform-access/audit.service.js';
import type { MerchantListingDto } from './dto/listing.dto.js';
import {
  merchantConflict,
  merchantErrorCodes,
  merchantNotFound,
} from './merchant.errors.js';
import {
  MerchantService,
  type MerchantRequestContext,
} from './merchant.service.js';

/** Why members cannot find a store. The first two only an Admin can change. */
export type MerchantListingReason =
  | 'NOT_LISTED_YET'
  | 'UNLISTED'
  | 'STORE_NOT_ACTIVE'
  | 'STORE_PAGE_NOT_APPROVED'
  | 'NO_ACTIVE_PACKAGE';

export interface MerchantListing {
  branch_id: string;
  is_listed: boolean;
  /** Listed, active and with a package in effect, as member search requires. */
  visible_to_members: boolean;
  /** Not listed yet, and every requirement for listing is met. */
  can_be_listed: boolean;
  /** Empty when members can find the store. */
  reasons: MerchantListingReason[];
}

/** Lists stores for members and takes them off the list again (D-098). */
@Injectable()
export class MerchantListingService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(MerchantService) private readonly merchants: MerchantService,
  ) {}

  get(branchId: string): Promise<MerchantListing> {
    return this.read(this.database.db, branchId);
  }

  set(
    marketId: string,
    branchId: string,
    adminUserId: string,
    input: MerchantListingDto,
    idempotencyKey: string,
    context: MerchantRequestContext,
  ): Promise<MerchantListing> {
    return this.merchants.idempotent(
      `admin.merchant.listing:${adminUserId}:${marketId}:${branchId}`,
      idempotencyKey,
      input,
      200,
      async (tx) => {
        // Status changes and store page reviews take the same lock.
        const branch = await tx.execute<{ market_id: string }>(sql`
          SELECT market_id FROM merchant_branches WHERE id = ${branchId} FOR UPDATE
        `);
        if (!branch.rows[0]) merchantNotFound();
        this.merchants.assertMarket(branch.rows[0].market_id, marketId);
        const before = await this.read(tx, branchId);
        if (before.is_listed === input.listed) return before;
        if (input.listed && !before.can_be_listed) {
          merchantConflict(
            merchantErrorCodes.listingRequirements,
            [
              'This store cannot be listed yet.',
              before.reasons.includes('STORE_NOT_ACTIVE') &&
                'The store is not active.',
              before.reasons.includes('STORE_PAGE_NOT_APPROVED') &&
                'Its store page has no approved content.',
            ]
              .filter(Boolean)
              .join(' '),
          );
        }
        await tx.execute(sql`
          UPDATE merchant_branches
             SET is_publicly_visible = ${input.listed},
                 version = version + 1, updated_at = now()
           WHERE id = ${branchId}
        `);
        const after = await this.read(tx, branchId);
        await this.audit.appendWithinTransaction(tx, {
          actor: { type: 'ADMIN_USER', id: adminUserId },
          action: input.listed ? 'merchant.list' : 'merchant.unlist',
          entity: { type: 'merchant_branch', id: branchId },
          marketId,
          before,
          after,
          reason: input.reason,
          result: 'SUCCESS',
          requestId: context.requestId,
          ipAddress: context.ipAddress,
          summary: input.listed
            ? 'Store listed for members.'
            : 'Store taken off the member list.',
        });
        return after;
      },
    );
  }

  private async read(
    db: Pick<DatabaseService['db'], 'execute'>,
    branchId: string,
  ): Promise<MerchantListing> {
    const result = await db.execute<{
      listed: boolean;
      listed_before: boolean;
      active: boolean;
      approved_page: boolean;
      active_package: boolean;
    }>(sql`
      SELECT b.is_publicly_visible AS listed,
             b.first_listed_at IS NOT NULL AS listed_before,
             b.status = 'ACTIVE' AS active,
             EXISTS (
               SELECT 1 FROM merchant_storefront_versions v
                WHERE v.branch_id = b.id AND v.status = 'PUBLISHED'
                  AND (v.expires_at IS NULL OR v.expires_at > now())
             ) AS approved_page,
             -- Member search skips stores without a package in effect.
             EXISTS (
               SELECT 1 FROM merchant_package_assignments a
                 JOIN service_fee_versions fee ON fee.id = a.service_fee_version_id
                 JOIN service_fee_profiles profile
                   ON profile.id = fee.service_fee_profile_id
                WHERE a.merchant_branch_id = b.id AND a.status = 'ACTIVE'
                  AND fee.status = 'ACTIVE' AND fee.effective_from <= now()
                  AND (fee.effective_to IS NULL OR fee.effective_to > now())
                  AND (fee.market_id IS NULL OR fee.market_id = b.market_id)
                  AND (profile.market_id IS NULL OR profile.market_id = b.market_id)
             ) AS active_package
        FROM merchant_branches b WHERE b.id = ${branchId}
    `);
    const store = result.rows[0];
    if (!store) merchantNotFound();
    const reasons: MerchantListingReason[] = [];
    if (!store.listed)
      reasons.push(store.listed_before ? 'UNLISTED' : 'NOT_LISTED_YET');
    if (!store.active) reasons.push('STORE_NOT_ACTIVE');
    // An approved page is needed to list a store, not to stay listed.
    if (!store.listed && !store.approved_page)
      reasons.push('STORE_PAGE_NOT_APPROVED');
    if (!store.active_package) reasons.push('NO_ACTIVE_PACKAGE');
    return {
      branch_id: branchId,
      is_listed: store.listed,
      visible_to_members: reasons.length === 0,
      can_be_listed: !store.listed && store.active && store.approved_page,
      reasons,
    };
  }
}
