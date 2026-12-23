import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { MerchantBusinessMode } from '@ipoint/types';
import { sql, type SQL } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service.js';
import { AuditService } from '../platform-access/audit.service.js';
import type {
  StoreDetailsDto,
  StoreDetailsReviewDto,
} from './dto/store-details.dto.js';
import {
  merchantConflict,
  merchantErrorCodes,
  merchantNotFound,
} from './merchant.errors.js';
import {
  MerchantService,
  type MerchantRequestContext,
} from './merchant.service.js';

/** Null where the merchant has not given the detail yet. */
export interface StoreDetails {
  category: { code: string; name: string } | null;
  business_mode: MerchantBusinessMode | null;
  coordinates: { latitude: number; longitude: number } | null;
}

export interface StoreDetailsRequest {
  id: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  details: StoreDetails;
  /** Why the request was rejected, for the merchant to read. */
  review_note: string | null;
  submitted_at: string;
  reviewed_at: string | null;
}

export interface MerchantStoreDetails {
  branch_id: string;
  /** What members see now. */
  approved: StoreDetails;
  latest_request: StoreDetailsRequest | null;
}

export interface StoreDetailsReviewItem {
  id: string;
  branch_id: string;
  branch_name: string;
  submitted_at: string;
  approved: StoreDetails;
  requested: StoreDetails;
}

type Executor = Pick<DatabaseService['db'], 'execute'>;

const detailsJson = (source: SQL, category: SQL) => sql`jsonb_build_object(
  'category', ${category},
  'business_mode', CASE
    WHEN ${source}.is_online AND ${source}.is_offline THEN 'both'
    WHEN ${source}.is_online THEN 'online'
    WHEN ${source}.is_offline THEN 'in_store' END,
  'coordinates', CASE WHEN ${source}.coordinates IS NOT NULL THEN
    jsonb_build_object('latitude', ${source}.coordinates[1],
                       'longitude', ${source}.coordinates[0]) END)`;

const approvedJson = detailsJson(
  sql`b`,
  sql`(SELECT jsonb_build_object('code', c.code, 'name', c.name)
         FROM merchant_branch_categories bc
         JOIN merchant_categories c ON c.id = bc.category_id
        WHERE bc.merchant_branch_id = b.id AND bc.is_primary)`,
);
const requestedJson = detailsJson(
  sql`r`,
  sql`(SELECT jsonb_build_object('code', c.code, 'name', c.name)
         FROM merchant_categories c WHERE c.id = r.category_id)`,
);

/** Category, way of selling and map location of a store, reviewed by an Admin (D-099). */
@Injectable()
export class MerchantStoreDetailsService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(MerchantService) private readonly merchants: MerchantService,
  ) {}

  get(branchId: string): Promise<MerchantStoreDetails> {
    return this.read(this.database.db, branchId);
  }

  submit(
    marketId: string,
    branchId: string,
    accountId: string,
    input: StoreDetailsDto,
    idempotencyKey: string,
    context: MerchantRequestContext,
  ): Promise<MerchantStoreDetails> {
    return this.merchants.idempotent(
      `merchant.store-details:${accountId}:${branchId}`,
      idempotencyKey,
      input,
      200,
      async (tx) => {
        // The branch lock also serializes reviews of this store.
        const branch = await tx.execute(sql`
          SELECT id FROM merchant_branches
           WHERE id = ${branchId} AND market_id = ${marketId} FOR UPDATE
        `);
        if (!branch.rows[0]) merchantNotFound();
        const pending = await tx.execute(sql`
          SELECT id FROM merchant_store_detail_requests
           WHERE merchant_branch_id = ${branchId} AND status = 'PENDING'
        `);
        if (pending.rows[0])
          merchantConflict(
            merchantErrorCodes.storeDetailsPending,
            'Store details are already waiting for review.',
          );
        const { coordinates } = input;
        const inserted = await tx.execute<{ id: string }>(sql`
          INSERT INTO merchant_store_detail_requests
            (merchant_branch_id, market_id, category_id, is_online, is_offline,
             coordinates, submitted_by_account_id, created_at)
          SELECT ${branchId}, ${marketId}, c.id,
                 ${input.business_mode !== 'in_store'},
                 ${input.business_mode !== 'online'},
                 ${coordinates ? sql`point(${coordinates.longitude}, ${coordinates.latitude})` : null},
                 ${accountId}, clock_timestamp()
            FROM merchant_categories c
           WHERE c.market_id = ${marketId} AND c.code = ${input.category}
             AND c.is_active
          RETURNING id
        `);
        const request = inserted.rows[0];
        if (!request)
          merchantConflict(
            merchantErrorCodes.storeCategoryUnavailable,
            'This category is not available in the market of the store.',
          );
        await this.audit.appendWithinTransaction(tx, {
          actor: { type: 'ACCOUNT', id: accountId },
          action: 'merchant.store_details.submit',
          entity: { type: 'merchant_branch', id: branchId },
          marketId,
          after: { requestId: request.id, ...input },
          result: 'SUCCESS',
          requestId: context.requestId,
          ipAddress: context.ipAddress,
          summary: 'Store details submitted for review.',
        });
        return this.read(tx, branchId);
      },
    );
  }

  /** Requests that wait for review, oldest first. */
  async list(marketId: string, offset: number) {
    const { rows } = await this.database.db.execute<{
      item: StoreDetailsReviewItem;
    }>(sql`
      SELECT jsonb_build_object(
               'id', r.id, 'branch_id', b.id, 'branch_name', b.name,
               'submitted_at', r.created_at,
               'approved', ${approvedJson}, 'requested', ${requestedJson}) AS item
        FROM merchant_store_detail_requests r
        JOIN merchant_branches b ON b.id = r.merchant_branch_id
       WHERE r.market_id = ${marketId} AND r.status = 'PENDING'
       ORDER BY r.created_at, r.id
       LIMIT 100 OFFSET ${Math.max(0, Math.min(1_000_000, offset))}
    `);
    const total = await this.database.db.execute<{ total: number }>(sql`
      SELECT count(*)::int AS total FROM merchant_store_detail_requests
       WHERE market_id = ${marketId} AND status = 'PENDING'
    `);
    return {
      items: rows.map(({ item }) => item),
      total: total.rows[0]?.total ?? 0,
    };
  }

  async review(
    marketId: string,
    requestId: string,
    adminUserId: string,
    input: StoreDetailsReviewDto,
    context: MerchantRequestContext,
  ): Promise<{ id: string; status: 'APPROVED' | 'REJECTED' }> {
    return this.database.db.transaction(async (tx) => {
      const found = await tx.execute<{ branch_id: string }>(sql`
        SELECT b.id AS branch_id FROM merchant_store_detail_requests r
          JOIN merchant_branches b ON b.id = r.merchant_branch_id
         WHERE r.id = ${requestId} AND r.market_id = ${marketId}
           FOR UPDATE OF b
      `);
      const branchId = found.rows[0]?.branch_id;
      if (!branchId)
        throw new NotFoundException({
          code: merchantErrorCodes.storeDetailsNotFound,
          message: 'Store details request not found.',
        });
      // Read after the lock, so an earlier decision is always seen.
      const current = await tx.execute<{ status: string }>(sql`
        SELECT status FROM merchant_store_detail_requests WHERE id = ${requestId}
      `);
      const status = input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
      if (current.rows[0]?.status === status) return { id: requestId, status };
      if (current.rows[0]?.status !== 'PENDING')
        merchantConflict(
          merchantErrorCodes.storeDetailsReviewed,
          'These store details already have another decision.',
        );
      const before = (await this.read(tx, branchId)).approved;
      await tx.execute(sql`
        UPDATE merchant_store_detail_requests
           SET status = ${status}, review_note = ${input.reason ?? null},
               reviewed_by_admin_user_id = ${adminUserId}, reviewed_at = now()
         WHERE id = ${requestId}
      `);
      if (status === 'APPROVED') {
        await tx.execute(sql`
          UPDATE merchant_branches b
             SET is_online = r.is_online, is_offline = r.is_offline,
                 coordinates = r.coordinates,
                 version = b.version + 1, updated_at = now()
            FROM merchant_store_detail_requests r
           WHERE r.id = ${requestId} AND b.id = r.merchant_branch_id
        `);
        await tx.execute(sql`
          DELETE FROM merchant_branch_categories
           WHERE merchant_branch_id = ${branchId}
        `);
        await tx.execute(sql`
          INSERT INTO merchant_branch_categories
            (merchant_branch_id, category_id, market_id, is_primary)
          SELECT merchant_branch_id, category_id, market_id, true
            FROM merchant_store_detail_requests WHERE id = ${requestId}
        `);
      }
      const after = await this.read(tx, branchId);
      await this.audit.appendWithinTransaction(tx, {
        actor: { type: 'ADMIN_USER', id: adminUserId },
        action:
          status === 'APPROVED'
            ? 'merchant.store_details.approve'
            : 'merchant.store_details.reject',
        entity: { type: 'merchant_branch', id: branchId },
        marketId,
        before,
        after: { requestId, ...after.approved },
        reason: input.reason,
        result: 'SUCCESS',
        requestId: context.requestId,
        ipAddress: context.ipAddress,
        summary:
          status === 'APPROVED'
            ? 'Store details approved.'
            : 'Store details rejected.',
      });
      return { id: requestId, status };
    });
  }

  private async read(
    db: Executor,
    branchId: string,
  ): Promise<MerchantStoreDetails> {
    const { rows } = await db.execute<{ store: MerchantStoreDetails }>(sql`
      SELECT jsonb_build_object(
               'branch_id', b.id, 'approved', ${approvedJson},
               'latest_request', (
                 SELECT jsonb_build_object(
                          'id', r.id, 'status', r.status,
                          'details', ${requestedJson},
                          'review_note', r.review_note,
                          'submitted_at', r.created_at,
                          'reviewed_at', r.reviewed_at)
                   FROM merchant_store_detail_requests r
                  WHERE r.merchant_branch_id = b.id
                  ORDER BY r.created_at DESC, r.id LIMIT 1)) AS store
        FROM merchant_branches b WHERE b.id = ${branchId}
    `);
    return rows[0]?.store ?? merchantNotFound();
  }
}
