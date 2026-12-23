import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service.js';
import { AuditService } from '../platform-access/audit.service.js';
import {
  commerceFile,
  type BankDecision,
  type BankTopup,
  type BankVerification,
  type CommerceFile,
} from './merchant-commerce.dto.js';
import { bankAccountErrorCodes } from './mcp-bank-account.service.js';
import { MerchantService } from './merchant.service.js';

const fields = sql`t.id, t.branch_id AS "branchId", b.name AS "branchName", t.amount::text, t.currency,
  t.mcp_amount::text AS "mcpAmount", t.bank_reference AS "bankReference", t.status,
  d.bank_name AS "bankName", right(d.account_number, 4) AS "destinationLast4",
  t.review_note AS "reviewNote", t.ledger_entry_id AS "ledgerEntryId", t.created_at AS "createdAt"`;
const hash = (value: string | Buffer) =>
  createHash('sha256').update(value).digest('hex');
const normalizeReference = (value: string) =>
  value
    .normalize('NFKC')
    .toUpperCase()
    .replace(/[^\p{L}\p{N}]/gu, '');

type TopupRow = {
  id: string;
  branch_id: string;
  mcp_account_id: string;
  status: string;
  amount: string;
  mcp_amount: string;
  normalized_bank_reference: string;
  verified_by: string | null;
  reviewed_by: string | null;
  ledger_entry_id: string | null;
};

@Injectable()
export class McpBankTopupService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(MerchantService) private readonly merchants: MerchantService,
  ) {}

  async destination(marketId: string) {
    const result = await this.database.db.execute(sql`
      SELECT d.id, d.currency, d.bank_name AS "bankName", d.account_name AS "accountName",
        d.account_number AS "accountNumber", d.mcp_per_currency_unit::text AS "mcpPerCurrencyUnit"
      FROM mcp_bank_topup_destinations d JOIN markets m ON m.id = d.market_id
      JOIN market_transaction_settings s ON s.market_id = d.market_id AND s.currency_code = d.currency
      WHERE d.market_id = ${marketId} AND d.active AND m.status = 'ACTIVE' AND m.currency_code = d.currency
    `);
    return result.rows[0] ?? null;
  }

  async list(marketId: string, branchId?: string, offset = 0) {
    return (
      await this.database.db.execute(sql`
      SELECT ${fields} FROM mcp_bank_topups t JOIN merchant_branches b ON b.id = t.branch_id
      JOIN mcp_bank_topup_destinations d ON d.id = t.destination_id
      WHERE t.market_id = ${marketId} AND ${branchId ? sql`t.branch_id = ${branchId}` : sql`true`}
      ORDER BY ${branchId ? sql`t.created_at DESC` : sql`(t.status IN ('PENDING','VERIFIED')) DESC,t.created_at DESC`}
      , t.id LIMIT 100 OFFSET ${Math.max(0, Math.min(1000000, offset))}
    `)
    ).rows;
  }

  async submit(
    branchId: string,
    marketId: string,
    accountId: string,
    key: string,
    input: BankTopup,
    file: CommerceFile | undefined,
  ) {
    const { bytes, type } = commerceFile(file, true);
    const receiptHash = hash(bytes);
    const bankReference = normalizeReference(input.bankReference);
    const payloadHash = hash(
      JSON.stringify([
        input.destinationId,
        new Decimal(input.amount).toFixed(2),
        bankReference,
        receiptHash,
      ]),
    );
    return this.database.db.transaction(async (tx) => {
      const account = (
        await tx.execute<{ id: string; status: string }>(sql`
        SELECT a.id, b.status FROM mcp_accounts a JOIN merchant_branches b ON b.id = a.merchant_branch_id
        WHERE b.id = ${branchId} AND b.market_id = ${marketId} AND a.market_id = ${marketId}
        FOR UPDATE OF b
      `)
      ).rows[0];
      if (!account) throw new NotFoundException('MCP account not found.');
      const replay = (
        await tx.execute<{
          id: string;
          status: string;
          payload_hash: string;
        }>(sql`
        SELECT id, status, payload_hash FROM mcp_bank_topups WHERE mcp_account_id = ${account.id} AND idempotency_key = ${key}
      `)
      ).rows[0];
      if (replay) {
        if (replay.payload_hash !== payloadHash)
          throw new ConflictException('This request key is already in use.');
        return { id: replay.id, status: replay.status };
      }
      if (!['PENDING_MCP', 'ACTIVE'].includes(account.status))
        throw new ConflictException(
          'This store cannot request a top-up in its current status.',
        );
      const pending = (
        await tx.execute<{ count: number }>(sql`
        SELECT count(*)::int AS count FROM mcp_bank_topups WHERE branch_id = ${branchId} AND status IN ('PENDING','VERIFIED')
      `)
      ).rows[0];
      if ((pending?.count ?? 0) >= 10)
        throw new ConflictException('Wait for a pending top-up to finish.');
      const destination = (
        await tx.execute<{
          currency: string;
          currency_scale: number;
          mcp_amount: string;
        }>(sql`
        SELECT d.currency, s.currency_scale, round(${input.amount}::numeric * d.mcp_per_currency_unit, 10)::text AS mcp_amount
        FROM mcp_bank_topup_destinations d JOIN markets m ON m.id = d.market_id
        JOIN market_transaction_settings s ON s.market_id = d.market_id AND s.currency_code = d.currency
        WHERE d.market_id = ${marketId} AND d.id = ${input.destinationId} AND d.active
          AND m.status = 'ACTIVE' AND m.currency_code = d.currency
        FOR SHARE OF d
      `)
      ).rows[0];
      if (!destination)
        throw new ConflictException({
          code: bankAccountErrorCodes.changed,
          message:
            'The receiving account changed or is unavailable. Reload the instructions.',
        });
      if (
        new Decimal(input.amount).decimalPlaces() >
          destination.currency_scale ||
        new Decimal(destination.mcp_amount).lte(0)
      )
        throw new BadRequestException(
          'Enter a valid transfer amount for this currency.',
        );
      if (new Decimal(destination.mcp_amount).lt(100)) {
        const prior = await tx.execute(sql`SELECT 1 FROM mcp_ledger_entries
          WHERE mcp_account_id = ${account.id} AND entry_type = 'RECHARGE' AND direction = 'CREDIT' LIMIT 1`);
        if (!prior.rows.length)
          throw new BadRequestException(
            'The first top-up must provide at least 100 MCP.',
          );
      }
      const row = (
        await tx.execute<{ id: string; status: string }>(sql`
        INSERT INTO mcp_bank_topups
          (market_id, branch_id, mcp_account_id, destination_id, requested_by_account_id, amount,
           currency, mcp_amount, bank_reference, normalized_bank_reference, receipt_type, receipt_bytes,
           receipt_hash, idempotency_key, payload_hash)
        VALUES (${marketId},${branchId},${account.id},${input.destinationId},${accountId},${input.amount},
          ${destination.currency},${destination.mcp_amount},${input.bankReference},${bankReference},${type},${bytes},
          ${receiptHash},${key},${payloadHash}) RETURNING id,status
      `)
      ).rows[0]!;
      await this.audit.appendWithinTransaction(tx, {
        actor: { type: 'ACCOUNT', id: accountId },
        action: 'MCP_BANK_TOPUP_REQUESTED',
        entity: { type: 'mcp_bank_topup', id: row.id },
        marketId,
        result: 'SUCCESS',
        summary: 'Manual bank top-up requested.',
      });
      return row;
    });
  }

  async receipt(marketId: string, id: string, adminId: string) {
    const row = (
      await this.database.db.execute<{
        receipt_type: string;
        receipt_bytes: Buffer;
      }>(sql`
      SELECT receipt_type, receipt_bytes FROM mcp_bank_topups WHERE market_id = ${marketId} AND id = ${id}
    `)
    ).rows[0];
    if (!row) throw new NotFoundException('Top-up not found.');
    await this.audit.recordPrivilegedAction({
      actor: { type: 'ADMIN_USER', id: adminId },
      action: 'MCP_BANK_TOPUP_RECEIPT_READ',
      entity: { type: 'mcp_bank_topup', id },
      marketId,
      result: 'SUCCESS',
      summary: 'Finance accessed private top-up evidence.',
    });
    return {
      type: row.receipt_type,
      base64: row.receipt_bytes.toString('base64'),
    };
  }

  async verify(
    marketId: string,
    id: string,
    adminId: string,
    input: BankVerification,
  ) {
    try {
      return await this.database.db.transaction(async (tx) => {
        const row = (
          await tx.execute<TopupRow>(sql`
          SELECT * FROM mcp_bank_topups WHERE id = ${id} AND market_id = ${marketId} FOR UPDATE
        `)
        ).rows[0];
        if (!row) throw new NotFoundException('Top-up not found.');
        if (
          !new Decimal(row.amount).eq(input.amount) ||
          row.normalized_bank_reference !==
            normalizeReference(input.bankReference)
        )
          throw new ConflictException(
            'Bank amount or reference does not match the request.',
          );
        if (row.status === 'VERIFIED' && row.verified_by === adminId)
          return { id, status: row.status };
        if (row.status !== 'PENDING')
          throw new ConflictException(
            'This request is no longer awaiting bank verification.',
          );
        await tx.execute(sql`
          UPDATE mcp_bank_topups SET status='VERIFIED', verified_by=${adminId}, updated_at=now() WHERE id=${id}
        `);
        await this.audit.appendWithinTransaction(tx, {
          actor: { type: 'ADMIN_USER', id: adminId },
          action: 'MCP_BANK_TOPUP_VERIFIED',
          entity: { type: 'mcp_bank_topup', id },
          marketId,
          result: 'SUCCESS',
          reason: input.reason,
          summary: 'Finance matched the request to funds received.',
        });
        return { id, status: 'VERIFIED' };
      });
    } catch (error) {
      const cause = error as { cause?: { code?: string }; code?: string };
      if ((cause.cause?.code ?? cause.code) === '23505')
        throw new ConflictException(
          'This bank transfer or receipt was already used.',
        );
      throw error;
    }
  }

  async decide(
    marketId: string,
    id: string,
    adminId: string,
    input: BankDecision,
  ) {
    return this.database.db.transaction(async (tx) => {
      const row = (
        await tx.execute<TopupRow>(sql`
        SELECT * FROM mcp_bank_topups WHERE id = ${id} AND market_id = ${marketId} FOR UPDATE
      `)
      ).rows[0];
      if (!row) throw new NotFoundException('Top-up not found.');
      const status = {
        APPROVE: 'COMPLETED',
        REQUEST_INFO: 'NEEDS_INFO',
        REJECT: 'REJECTED',
      }[input.decision];
      if (row.status === status)
        return { id, status, ledgerEntryId: row.ledger_entry_id };
      if (
        (status === 'COMPLETED' && row.status !== 'VERIFIED') ||
        !['PENDING', 'VERIFIED'].includes(row.status)
      )
        throw new ConflictException(
          'This request is no longer awaiting that decision.',
        );
      if (row.verified_by === adminId)
        throw new ConflictException(
          'Use a different finance approver from the bank verifier.',
        );
      let ledgerEntryId: string | null = null;
      if (status === 'COMPLETED') {
        const branch = (
          await tx.execute<{ status: string }>(sql`
          SELECT status FROM merchant_branches WHERE id = ${row.branch_id} AND market_id = ${marketId} FOR UPDATE
        `)
        ).rows[0];
        if (!branch || !['PENDING_MCP', 'ACTIVE'].includes(branch.status))
          throw new ConflictException(
            'This store cannot receive a top-up in its current status.',
          );
        const posting = (
          await tx.execute<{ entry_id: string }>(sql`
          SELECT entry_id FROM append_mcp_ledger_entry(
            ${row.mcp_account_id}::uuid, 'RECHARGE'::mcp_entry_type, 'CREDIT'::mcp_direction,
            ${row.mcp_amount}::numeric, ${row.mcp_amount}::numeric, ${row.mcp_amount}::numeric,
            'BANK_TOPUP', ${id}, ${`bank-topup:${id}`}, ${hash(`${id}:${row.mcp_amount}`)},
            'ADMIN_USER', ${adminId}, ${input.reason}, now()
          )
        `)
        ).rows[0];
        if (!posting)
          throw new ConflictException('The ledger did not return a credit.');
        ledgerEntryId = posting.entry_id;
        if (branch.status === 'PENDING_MCP') {
          await this.merchants.reevaluateOperationalStatus(
            row.branch_id,
            { type: 'ADMIN_USER', id: adminId },
            'Bank top-up completion reevaluated activation.',
            {},
            tx,
          );
        }
      }
      await tx.execute(sql`
        UPDATE mcp_bank_topups
        SET status=${status}, reviewed_by=${adminId}, review_note=${input.reason}, ledger_entry_id=${ledgerEntryId}, updated_at=now()
        WHERE id=${id}
      `);
      await this.audit.appendWithinTransaction(tx, {
        actor: { type: 'ADMIN_USER', id: adminId },
        action: `MCP_BANK_TOPUP_${status}`,
        entity: { type: 'mcp_bank_topup', id },
        marketId,
        result: 'SUCCESS',
        reason: input.reason,
        after: { status, ledgerEntryId },
        summary: 'Manual bank top-up reviewed.',
      });
      return { id, status, ledgerEntryId };
    });
  }
}
