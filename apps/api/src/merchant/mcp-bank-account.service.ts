import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import {
  DatabaseService,
  type DatabaseTransaction,
} from '../database/database.service.js';
import { AuditService } from '../platform-access/audit.service.js';
import type {
  BankAccountChangeDto,
  BankAccountReviewDto,
} from './dto/bank-account.dto.js';
import {
  MerchantService,
  type MerchantRequestContext,
} from './merchant.service.js';

export const bankAccountErrorCodes = {
  /** The merchant sent a top-up for an account that is no longer in use. */
  changed: 'MCP_BANK_ACCOUNT_CHANGED',
  changePending: 'MCP_BANK_ACCOUNT_CHANGE_PENDING',
  changeNotFound: 'MCP_BANK_ACCOUNT_CHANGE_NOT_FOUND',
  changeReviewed: 'MCP_BANK_ACCOUNT_CHANGE_ALREADY_REVIEWED',
  ownChange: 'MCP_BANK_ACCOUNT_OWN_CHANGE',
  currencyMismatch: 'MCP_BANK_ACCOUNT_CURRENCY_MISMATCH',
  saleLimitsMissing: 'MCP_BANK_ACCOUNT_SALE_LIMITS_MISSING',
} as const;

export interface BankAccountDetails {
  currency: string;
  bank_name: string;
  account_name: string;
  account_number: string;
  mcp_per_currency_unit: string;
}

interface Person {
  id: string;
  name: string;
}

export interface BankAccountChange {
  id: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  account: BankAccountDetails;
  reason: string;
  requested_by: Person;
  requested_at: string;
  review_reason: string | null;
  reviewed_by: Person | null;
  reviewed_at: string | null;
  /** Merchants see this account now. */
  in_use: boolean;
}

export interface MarketBankAccount {
  /** What merchants transfer to now, or null while top-ups are closed. */
  current: (BankAccountDetails & { id: string }) | null;
  pending: BankAccountChange | null;
  /** Decided changes, newest first. */
  history: BankAccountChange[];
  history_total: number;
}

const accountFields = sql`
  currency, bank_name, account_name, account_number,
  trim_scale(mcp_per_currency_unit)::text AS mcp_per_currency_unit`;

/** The bank account that receives merchant MCP top-ups of a market (D-100). */
@Injectable()
export class McpBankAccountService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(MerchantService) private readonly merchants: MerchantService,
  ) {}

  async get(marketId: string, offset: number): Promise<MarketBankAccount> {
    const [current, pending, history, total] = await Promise.all([
      this.current(this.database.db, marketId),
      this.changes(marketId, true, 0),
      this.changes(marketId, false, Math.max(0, Math.min(1_000_000, offset))),
      this.database.db.execute<{ total: number }>(sql`
        SELECT count(*)::int AS total FROM mcp_bank_account_changes
         WHERE market_id = ${marketId} AND status <> 'PENDING'`),
    ]);
    return {
      current,
      pending: pending[0] ?? null,
      history,
      history_total: total.rows[0]!.total,
    };
  }

  /** Asks for a change. Merchants keep the current account until it is approved. */
  propose(
    marketId: string,
    adminUserId: string,
    input: BankAccountChangeDto,
    idempotencyKey: string,
    context: MerchantRequestContext,
  ): Promise<{ id: string; status: 'PENDING' }> {
    return this.merchants.idempotent(
      `admin.mcp-bank-account:${marketId}:${adminUserId}`,
      idempotencyKey,
      input,
      201,
      async (tx) => {
        await this.lockMarket(tx, marketId, input.currency);
        const pending = await tx.execute(sql`
          SELECT id FROM mcp_bank_account_changes
           WHERE market_id = ${marketId} AND status = 'PENDING'`);
        if (pending.rows[0])
          throw new ConflictException({
            code: bankAccountErrorCodes.changePending,
            message: 'Another change is waiting for approval.',
          });
        const { rows } = await tx.execute<{ id: string }>(sql`
          INSERT INTO mcp_bank_account_changes
            (market_id, currency, bank_name, account_name, account_number,
             mcp_per_currency_unit, reason, requested_by_admin_user_id)
          VALUES (${marketId}, ${input.currency}, ${input.bank_name},
                  ${input.account_name}, ${input.account_number},
                  ${input.mcp_per_currency_unit}, ${input.reason}, ${adminUserId})
          RETURNING id`);
        const { id } = rows[0]!;
        await this.audit.appendWithinTransaction(tx, {
          actor: { type: 'ADMIN_USER', id: adminUserId },
          action: 'MCP_BANK_ACCOUNT_CHANGE_REQUESTED',
          entity: { type: 'mcp_bank_account_change', id },
          marketId,
          before: masked(await this.current(tx, marketId)),
          after: masked(input),
          reason: input.reason,
          result: 'SUCCESS',
          requestId: context.requestId,
          ipAddress: context.ipAddress,
          summary: 'Change of the receiving bank account requested.',
        });
        return { id, status: 'PENDING' as const };
      },
    );
  }

  /** Decides on another person's change. Approval replaces the account at once. */
  review(
    marketId: string,
    changeId: string,
    adminUserId: string,
    input: BankAccountReviewDto,
    context: MerchantRequestContext,
  ): Promise<{ id: string; status: 'APPROVED' | 'REJECTED' }> {
    const status = input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    return this.database.db.transaction(async (tx) => {
      const { rows } = await tx.execute<
        BankAccountDetails & {
          status: string;
          requested_by: string;
          reviewed_by: string | null;
          [key: string]: unknown;
        }
      >(sql`
        SELECT ${accountFields}, status,
               requested_by_admin_user_id AS requested_by,
               reviewed_by_admin_user_id AS reviewed_by
          FROM mcp_bank_account_changes
         WHERE id = ${changeId} AND market_id = ${marketId} FOR UPDATE`);
      const change = rows[0];
      if (!change)
        throw new NotFoundException({
          code: bankAccountErrorCodes.changeNotFound,
          message: 'This change was not found.',
        });
      if (change.requested_by === adminUserId)
        throw new ForbiddenException({
          code: bankAccountErrorCodes.ownChange,
          message: 'Another person must decide on this change.',
        });
      if (change.status !== 'PENDING') {
        if (change.status === status && change.reviewed_by === adminUserId)
          return { id: changeId, status };
        throw new ConflictException({
          code: bankAccountErrorCodes.changeReviewed,
          message: 'This change was already decided.',
        });
      }
      const before = await this.current(tx, marketId);
      let destinationId: string | null = null;
      if (status === 'APPROVED') {
        await this.lockMarket(tx, marketId, change.currency);
        await tx.execute(sql`
          UPDATE mcp_bank_topup_destinations SET active = false
           WHERE market_id = ${marketId} AND active`);
        const created = await tx.execute<{ id: string }>(sql`
          INSERT INTO mcp_bank_topup_destinations
            (market_id, currency, bank_name, account_name, account_number,
             mcp_per_currency_unit, active)
          SELECT market_id, currency, bank_name, account_name, account_number,
                 mcp_per_currency_unit, true
            FROM mcp_bank_account_changes WHERE id = ${changeId}
          RETURNING id`);
        destinationId = created.rows[0]!.id;
      }
      await tx.execute(sql`
        UPDATE mcp_bank_account_changes
           SET status = ${status}, review_reason = ${input.reason},
               reviewed_by_admin_user_id = ${adminUserId}, reviewed_at = now(),
               destination_id = ${destinationId}
         WHERE id = ${changeId}`);
      await this.audit.appendWithinTransaction(tx, {
        actor: { type: 'ADMIN_USER', id: adminUserId },
        action: `MCP_BANK_ACCOUNT_CHANGE_${status}`,
        entity: { type: 'mcp_bank_account_change', id: changeId },
        marketId,
        before: masked(before),
        after: { ...masked(change), status, destination_id: destinationId },
        reason: input.reason,
        result: 'SUCCESS',
        requestId: context.requestId,
        ipAddress: context.ipAddress,
        summary: `Change of the receiving bank account ${status.toLowerCase()}.`,
      });
      return { id: changeId, status };
    });
  }

  /**
   * Serializes changes of one market and checks that merchants could use the
   * account: top-ups follow the market currency and its sale limits.
   */
  private async lockMarket(
    tx: DatabaseTransaction,
    marketId: string,
    currency: string,
  ): Promise<void> {
    const { rows } = await tx.execute<{
      currency: string;
      limits_currency: string | null;
    }>(sql`
      SELECT m.currency_code AS currency, s.currency_code AS limits_currency
        FROM markets m
        LEFT JOIN market_transaction_settings s ON s.market_id = m.id
       WHERE m.id = ${marketId} FOR NO KEY UPDATE OF m`);
    const market = rows[0];
    if (market?.currency !== currency)
      throw new ConflictException({
        code: bankAccountErrorCodes.currencyMismatch,
        message: 'The account must use the currency of the market.',
      });
    if (market.limits_currency !== currency)
      throw new ConflictException({
        code: bankAccountErrorCodes.saleLimitsMissing,
        message: 'Set the sale limits of the market first.',
      });
  }

  private async current(
    executor: Pick<DatabaseService['db'], 'execute'>,
    marketId: string,
  ): Promise<MarketBankAccount['current']> {
    const { rows } = await executor.execute(sql`
      SELECT id, ${accountFields} FROM mcp_bank_topup_destinations
       WHERE market_id = ${marketId} AND active`);
    return (rows[0] as MarketBankAccount['current'] | undefined) ?? null;
  }

  private async changes(
    marketId: string,
    pending: boolean,
    offset: number,
  ): Promise<BankAccountChange[]> {
    const { rows } = await this.database.db.execute<{
      change: BankAccountChange;
    }>(sql`
      SELECT jsonb_build_object(
               'id', c.id,
               'status', c.status,
               'account', jsonb_build_object(
                 'currency', c.currency,
                 'bank_name', c.bank_name,
                 'account_name', c.account_name,
                 'account_number', c.account_number,
                 'mcp_per_currency_unit', trim_scale(c.mcp_per_currency_unit)::text),
               'reason', c.reason,
               'requested_by',
                 jsonb_build_object('id', maker.id, 'name', maker.display_name),
               'requested_at', c.requested_at,
               'review_reason', c.review_reason,
               'reviewed_by', CASE WHEN checker.id IS NOT NULL THEN
                 jsonb_build_object('id', checker.id, 'name', checker.display_name) END,
               'reviewed_at', c.reviewed_at,
               'in_use', coalesce(d.active, false)) AS change
        FROM mcp_bank_account_changes c
        JOIN admin_users maker ON maker.id = c.requested_by_admin_user_id
        LEFT JOIN admin_users checker ON checker.id = c.reviewed_by_admin_user_id
        LEFT JOIN mcp_bank_topup_destinations d ON d.id = c.destination_id
       WHERE c.market_id = ${marketId} AND (c.status = 'PENDING') = ${pending}
       ORDER BY c.reviewed_at DESC, c.id LIMIT 100 OFFSET ${offset}`);
    return rows.map((row) => row.change);
  }
}

/** Account details for the audit log, which never holds the full number. */
function masked(account: BankAccountDetails | null) {
  if (!account) return null;
  const { currency, bank_name, account_name, mcp_per_currency_unit } = account;
  const last4 = account.account_number.replace(/[^0-9A-Za-z]/gu, '').slice(-4);
  return {
    currency,
    bank_name,
    account_name,
    account_number: `****${last4}`,
    mcp_per_currency_unit,
  };
}
