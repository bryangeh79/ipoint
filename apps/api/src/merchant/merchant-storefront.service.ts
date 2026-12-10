import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service.js';
import { AuditService } from '../platform-access/audit.service.js';
import {
  commerceFile,
  type CommerceFile,
  type StorefrontDecision,
  type StorefrontDraft,
} from './merchant-commerce.dto.js';

const fields = sql`v.id, v.item_id AS "itemId", v.kind, v.title, v.description,
  v.status, v.reference_price::text AS "referencePrice", v.position, v.expires_at AS "expiresAt",
  v.review_note AS "reviewNote", v.branch_id AS "branchId", b.name AS "branchName"`;

@Injectable()
export class MerchantStorefrontService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async list(marketId: string, branchId?: string, offset = 0) {
    return (
      await this.database.db.execute(sql`
      SELECT ${fields} FROM merchant_storefront_versions v
      JOIN merchant_branches b ON b.id = v.branch_id
      WHERE b.market_id = ${marketId}
        AND ${branchId ? sql`b.id = ${branchId}` : sql`v.status IN ('PENDING', 'PUBLISHED')`}
        AND v.status <> 'ARCHIVED'
      ORDER BY (v.status = 'PENDING') DESC, (v.status = 'PUBLISHED') DESC,
        (v.status = 'DRAFT') DESC, v.created_at DESC, v.id LIMIT 100 OFFSET ${Math.max(0, Math.min(1000000, offset))}
    `)
    ).rows;
  }

  async draft(
    branchId: string,
    marketId: string,
    accountId: string,
    draft: StorefrontDraft,
    file: CommerceFile | undefined,
  ) {
    if (draft.expiresAt && Date.parse(draft.expiresAt) <= Date.now())
      throw new BadRequestException('Select a future promotion end date.');
    return this.database.db.transaction(async (tx) => {
      const branch = await tx.execute(sql`
        SELECT id FROM merchant_branches WHERE id = ${branchId} AND market_id = ${marketId} FOR UPDATE
      `);
      if (!branch.rows.length) throw new NotFoundException('Store not found.');
      const count = await tx.execute<{ count: number }>(sql`
        SELECT count(*)::int AS count FROM merchant_storefront_versions
        WHERE branch_id = ${branchId} AND status IN ('DRAFT','PENDING','PUBLISHED')
      `);
      if ((count.rows[0]?.count ?? 0) >= 50)
        throw new ConflictException(
          'Remove an item or draft before adding more content.',
        );
      const previous = draft.itemId
        ? (
            await tx.execute<{ image_bytes: Buffer; image_type: string }>(sql`
        SELECT image_bytes, image_type FROM merchant_storefront_versions
        WHERE branch_id = ${branchId} AND item_id = ${draft.itemId} AND kind = ${draft.kind}
        ORDER BY (status = 'PUBLISHED') DESC, created_at DESC LIMIT 1
      `)
          ).rows[0]
        : undefined;
      if (draft.itemId && !previous)
        throw new NotFoundException('Store item not found.');
      const { bytes, type } =
        file || !previous
          ? commerceFile(file)
          : { bytes: previous.image_bytes, type: previous.image_type };
      const id = randomUUID();
      await tx.execute(sql`
        INSERT INTO merchant_storefront_versions
          (id, item_id, branch_id, kind, status, title, description, reference_price, position, expires_at, image_type, image_bytes)
        VALUES (${id}, ${draft.itemId ?? id}, ${branchId}, ${draft.kind}, 'DRAFT',
          ${draft.title}, ${draft.description}, ${draft.referencePrice ?? null}, ${draft.position}, ${draft.expiresAt ?? null}, ${type}, ${bytes})
      `);
      await this.audit.appendWithinTransaction(tx, {
        actor: { type: 'ACCOUNT', id: accountId },
        action: 'MERCHANT_STOREFRONT_DRAFT',
        entity: { type: 'merchant_storefront', id },
        marketId,
        result: 'SUCCESS',
        summary: 'Storefront draft created.',
      });
      return { id, status: 'DRAFT' };
    });
  }

  async merchantAction(
    branchId: string,
    marketId: string,
    accountId: string,
    id: string,
    submit: boolean,
  ) {
    return this.database.db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT id FROM merchant_branches WHERE id = ${branchId} FOR UPDATE`,
      );
      const result = await tx.execute<{
        status: string;
        kind: string;
        item_id: string;
      }>(sql`
        SELECT status, kind, item_id FROM merchant_storefront_versions WHERE id = ${id} AND branch_id = ${branchId} FOR UPDATE
      `);
      const version = result.rows[0];
      if (!version) throw new NotFoundException('Store item not found.');
      const status = submit ? 'PENDING' : 'ARCHIVED';
      if (version.status === status) return { id, status };
      if (
        submit
          ? version.status !== 'DRAFT'
          : !['DRAFT', 'PUBLISHED', 'REJECTED', 'PENDING'].includes(
              version.status,
            )
      )
        throw new ConflictException(
          'This store item cannot change from its current status.',
        );
      if (submit) {
        const existing = await tx.execute(sql`
          SELECT id FROM merchant_storefront_versions WHERE branch_id = ${branchId} AND status = 'PENDING'
            AND (item_id = ${version.item_id} OR kind IN ('AVATAR','BANNER') AND kind = ${version.kind})
        `);
        if (existing.rows.length)
          throw new ConflictException(
            'A version is already waiting for review.',
          );
      }
      await tx.execute(
        sql`UPDATE merchant_storefront_versions SET status = ${status} WHERE id = ${id}`,
      );
      await this.audit.appendWithinTransaction(tx, {
        actor: { type: 'ACCOUNT', id: accountId },
        action: `MERCHANT_STOREFRONT_${status}`,
        entity: { type: 'merchant_storefront', id },
        marketId,
        result: 'SUCCESS',
        summary: 'Storefront status updated by the merchant.',
      });
      return { id, status };
    });
  }

  async review(
    marketId: string,
    adminId: string,
    id: string,
    input: StorefrontDecision,
  ) {
    return this.database.db.transaction(async (tx) => {
      const result = await tx.execute<{
        branch_id: string;
        item_id: string;
        kind: string;
        status: string;
        expires_at: Date | null;
      }>(sql`
        SELECT v.branch_id, v.item_id, v.kind, v.status, v.expires_at
        FROM merchant_storefront_versions v JOIN merchant_branches b ON b.id = v.branch_id
        WHERE v.id = ${id} AND b.market_id = ${marketId} FOR UPDATE OF b
      `);
      const version = result.rows[0];
      if (!version) throw new NotFoundException('Store item not found.');
      // The branch lock serializes merchant submission and every moderation action.
      const current = await tx.execute<{ status: string }>(sql`
        SELECT status FROM merchant_storefront_versions WHERE id = ${id}
      `);
      const status =
        input.decision === 'PUBLISH'
          ? 'PUBLISHED'
          : input.decision === 'REJECT'
            ? 'REJECTED'
            : 'ARCHIVED';
      if (current.rows[0]?.status === status) return { id, status };
      if (
        current.rows[0]?.status !==
        (input.decision === 'UNPUBLISH' ? 'PUBLISHED' : 'PENDING')
      )
        throw new ConflictException(
          'This store item is not awaiting that decision.',
        );
      if (input.decision === 'PUBLISH') {
        if (
          version.expires_at &&
          new Date(version.expires_at).getTime() <= Date.now()
        )
          throw new ConflictException('This promotion already expired.');
        await tx.execute(sql`
          UPDATE merchant_storefront_versions SET status = 'ARCHIVED'
          WHERE branch_id = ${version.branch_id} AND status = 'PUBLISHED'
            AND (item_id = ${version.item_id} OR kind IN ('AVATAR','BANNER') AND kind = ${version.kind})
        `);
      }
      await tx.execute(
        sql`UPDATE merchant_storefront_versions SET status = ${status}, review_note = ${input.reason ?? null} WHERE id = ${id}`,
      );
      await this.audit.appendWithinTransaction(tx, {
        actor: { type: 'ADMIN_USER', id: adminId },
        action: `MERCHANT_STOREFRONT_${status}`,
        entity: { type: 'merchant_storefront', id },
        marketId,
        result: 'SUCCESS',
        reason: input.reason,
        summary: 'Storefront moderation decision.',
      });
      return { id, status };
    });
  }

  async image(id: string, scope: { marketId: string; branchId?: string }) {
    const result = await this.database.db.execute<{
      image_type: string;
      image_bytes: Buffer;
    }>(sql`
      SELECT v.image_type, v.image_bytes FROM merchant_storefront_versions v
      JOIN merchant_branches b ON b.id = v.branch_id
      WHERE v.id = ${id} AND b.market_id = ${scope.marketId}
        AND ${scope.branchId ? sql`b.id = ${scope.branchId}` : sql`v.status IN ('PENDING', 'PUBLISHED')`}
    `);
    const image = result.rows[0];
    if (!image) throw new NotFoundException('Store image not found.');
    return { type: image.image_type, bytes: image.image_bytes };
  }
}
