import { merchantCorrectionRoles } from './transaction-correction.dto.js';
import { createHash, randomUUID } from 'node:crypto';
import { HttpException, Inject, Injectable } from '@nestjs/common';
import {
  correctionExecutions,
  correctionRequests,
  memberWalletAccounts,
  memberWalletEntries,
  rewardPlans,
  rewardSources,
  transactions,
} from '@ipoint/database';
import { Decimal } from 'decimal.js';
import { and, eq, ne, sql, type SQL } from 'drizzle-orm';
import {
  DatabaseService,
  isRetryableTransactionError,
  type DatabaseTransaction,
} from '../database/database.service.js';
import { CompensationService } from '../domain/commission/compensation.service.js';
import { AuditService } from '../platform-access/audit.service.js';
import type {
  PendingRefund,
  PendingRefundPage,
  TransactionCorrectionExecutionResponse,
  TransactionCorrectionHistory,
  TransactionCorrectionRequestDto,
  TransactionCorrectionResponse,
  TransactionCorrectionStatus,
  TransactionCorrectionType,
} from './transaction-correction.dto.js';
import {
  transactionConflict,
  transactionErrorCodes,
  transactionForbidden,
  transactionNotFound,
} from './transaction.errors.js';
import { TRANSACTION_EXECUTION_OPTIONS } from './transaction-reliability.js';

const PENDING_REFUND_PAGE_SIZE = 50;

interface CorrectionTransactionRow {
  [key: string]: unknown;
  id: string;
  transactionNumber: string;
  status: string;
  merchantBranchId: string;
  marketId: string;
  accessType: string | null;
}

interface CorrectionReadRow {
  [key: string]: unknown;
  transactionNumber: string;
  requestType: TransactionCorrectionType;
  status: TransactionCorrectionStatus;
  reasonCode: string;
  reasonNote: string | null;
  createdAt: Date | string;
  executedAt: Date | string | null;
  rejectedAt: Date | string | null;
  rejectionReason: string | null;
}

interface ExecutionRow {
  [key: string]: unknown;
  requestId: string;
  requestType: TransactionCorrectionType;
  requestStatus: string;
  transactionId: string;
  transactionNumber: string;
  transactionStatus: string;
  merchantBranchId: string;
  marketId: string;
  marketCode: string;
  memberId: string;
  marketTimezone: string;
  mcpAccountId: string;
  originalMcpEntryId: string;
  mcpAmount: string;
  rewardSourceId: string;
  rewardSourceConsumed: boolean;
  rewardPlanId: string;
  rewardPlanStatus: string;
}

interface McpPostingRow {
  [key: string]: unknown;
  entryId: string;
}

interface WalletCompensationRow {
  [key: string]: unknown;
  walletAccountId: string;
  pendingBalance: string;
  availableBalance: string;
}

@Injectable()
export class TransactionCorrectionService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(CompensationService)
    private readonly compensation: CompensationService,
  ) {}

  async requestCorrection(
    accountId: string,
    transactionNumber: string,
    requestType: TransactionCorrectionType,
    input: TransactionCorrectionRequestDto,
    idempotencyKey: string,
    requestContext: { requestId?: string; ipAddress?: string } = {},
  ): Promise<TransactionCorrectionResponse> {
    // Existing reversals stay readable and executable, but none may be added.
    if (requestType === 'REVERSAL')
      transactionConflict(
        transactionErrorCodes.reversalClosed,
        'Reversal requests are closed. Request a full refund instead.',
      );
    this.assertTransactionNumber(transactionNumber);
    const keyHash = sha256(idempotencyKey);
    const payloadHash = sha256(
      canonicalJson({
        transactionNumber,
        requestType,
        reasonCode: input.reasonCode,
        reasonNote: input.reasonNote ?? null,
      }),
    );

    return this.database.runTransaction(async (tx) => {
      const transactionResult = await tx.execute<CorrectionTransactionRow>(sql`
        SELECT
          confirmed_transaction.id,
          confirmed_transaction.transaction_number::text AS "transactionNumber",
          confirmed_transaction.status::text AS status,
          confirmed_transaction.merchant_branch_id AS "merchantBranchId",
          confirmed_transaction.market_id AS "marketId",
          merchant_access.access_type::text AS "accessType"
        FROM transactions confirmed_transaction
        JOIN merchant_branches branch
          ON branch.id = confirmed_transaction.merchant_branch_id
        LEFT JOIN merchant_account_access merchant_access
          ON merchant_access.merchant_group_id = branch.merchant_group_id
         AND merchant_access.account_id = ${accountId}
        WHERE confirmed_transaction.transaction_number = ${transactionNumber}::bigint
        LIMIT 1
        FOR UPDATE OF confirmed_transaction
      `);
      const transaction = transactionResult.rows[0];
      if (
        !transaction ||
        !merchantCorrectionRoles.includes(transaction.accessType ?? '')
      ) {
        transactionForbidden(
          transactionErrorCodes.correctionAccessDenied,
          'Only a Merchant Owner or Admin may request a transaction correction.',
        );
      }

      const priorByKey = await tx
        .select({
          id: correctionRequests.id,
          payloadHash: correctionRequests.payloadHash,
        })
        .from(correctionRequests)
        .where(
          and(
            eq(
              correctionRequests.merchantBranchId,
              transaction.merchantBranchId,
            ),
            eq(correctionRequests.requestType, requestType),
            eq(correctionRequests.keyHash, keyHash),
          ),
        )
        .limit(1);
      const replay = priorByKey[0];
      if (replay) {
        if (replay.payloadHash !== payloadHash) {
          transactionConflict(
            transactionErrorCodes.correctionConflict,
            'The Idempotency-Key was already used with a different correction payload.',
          );
        }
        const [current] = await this.readCorrections(
          tx,
          sql`correction.id = ${replay.id}`,
        );
        return current!;
      }

      if (
        transaction.status === 'REVERSED' ||
        transaction.status === 'REFUNDED' ||
        transaction.status === 'REJECTED' ||
        transaction.status === 'FAILED' ||
        transaction.status === 'EXPIRED'
      ) {
        transactionConflict(
          transactionErrorCodes.refundNotAllowed,
          'A refund is not allowed for this transaction state.',
        );
      }

      // Declined requests are kept but do not prevent a new one.
      const [undeclined] = await tx
        .select({ requestType: correctionRequests.requestType })
        .from(correctionRequests)
        .where(
          and(
            eq(correctionRequests.transactionId, transaction.id),
            ne(correctionRequests.status, 'REJECTED'),
          ),
        )
        .limit(1);
      if (undeclined) {
        transactionConflict(
          undeclined.requestType === 'REFUND'
            ? transactionErrorCodes.refundAlreadyRequested
            : transactionErrorCodes.correctionConflict,
          `A ${undeclined.requestType.toLowerCase()} request already exists for this transaction.`,
        );
      }
      if (transaction.status !== 'CONFIRMED') {
        transactionConflict(
          transactionErrorCodes.refundNotAllowed,
          'A refund may only be requested for a confirmed transaction.',
        );
      }

      const now = new Date();
      const response: TransactionCorrectionResponse = {
        transactionNumber: transaction.transactionNumber,
        requestType,
        status: 'REQUESTED',
        reasonCode: input.reasonCode,
        reasonNote: input.reasonNote ?? null,
        requestedAt: now.toISOString(),
        executedAt: null,
        rejectedAt: null,
        rejectionReason: null,
      };
      const inserted = await tx
        .insert(correctionRequests)
        .values({
          transactionId: transaction.id,
          merchantBranchId: transaction.merchantBranchId,
          marketId: transaction.marketId,
          requestType,
          status: 'REQUESTED',
          reasonCode: input.reasonCode,
          reasonNote: input.reasonNote ?? null,
          requestedByAccountId: accountId,
          keyHash,
          payloadHash,
          response,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: correctionRequests.id });
      const requestId = inserted[0]?.id;
      if (!requestId) {
        transactionConflict(
          transactionErrorCodes.correctionConflict,
          'The correction request could not be created.',
        );
      }

      await tx
        .update(transactions)
        .set({
          status: 'REFUND_REQUESTED',
        })
        .where(eq(transactions.id, transaction.id));

      await this.audit.appendWithinTransaction(tx, {
        actor: { type: 'ACCOUNT', id: accountId },
        action: 'TRANSACTION_REFUND_REQUESTED',
        entity: { type: 'transaction_correction', id: requestId },
        marketId: transaction.marketId,
        after: {
          transactionNumber: transaction.transactionNumber,
          requestType,
          reasonCode: input.reasonCode,
          reasonNote: input.reasonNote ?? null,
        },
        reason: input.reasonCode,
        result: 'SUCCESS',
        requestId: requestContext.requestId,
        ipAddress: requestContext.ipAddress,
        summary: `${requestType} requested for transaction ${transaction.transactionNumber}.`,
      });

      return response;
    }, TRANSACTION_EXECUTION_OPTIONS);
  }

  /** The latest request of one type. */
  async getCorrection(
    accountId: string,
    transactionNumber: string,
    requestType: TransactionCorrectionType,
  ): Promise<TransactionCorrectionResponse> {
    const history = await this.listCorrections(accountId, transactionNumber);
    const latest = history.items.find(
      (item) => item.requestType === requestType,
    );
    if (!latest) {
      transactionNotFound(
        transactionErrorCodes.correctionNotFound,
        'The correction request was not found.',
      );
    }
    return latest;
  }

  async listCorrections(
    accountId: string,
    transactionNumber: string,
  ): Promise<TransactionCorrectionHistory> {
    this.assertTransactionNumber(transactionNumber);
    const {
      rows: [sale],
    } = await this.database.pool.query<{ id: string; status: string }>(
      `SELECT sale.id, sale.status::text AS status
         FROM transactions sale
         JOIN merchant_branches branch ON branch.id = sale.merchant_branch_id
         JOIN merchant_account_access access
           ON access.merchant_group_id = branch.merchant_group_id
          AND access.account_id = $1::uuid
          AND access.access_type::text = ANY($3::text[])
        WHERE sale.transaction_number = $2::bigint
        LIMIT 1`,
      [accountId, transactionNumber, merchantCorrectionRoles],
    );
    if (!sale) {
      transactionNotFound(
        transactionErrorCodes.correctionNotFound,
        'The correction request was not found.',
      );
    }
    const items = await this.readCorrections(
      this.database.db,
      sql`correction.transaction_id = ${sale.id}`,
    );
    return {
      canRequestRefund:
        sale.status === 'CONFIRMED' &&
        items.every((item) => item.status === 'REJECTED'),
      items,
    };
  }

  private async readCorrections(
    executor: Pick<DatabaseTransaction, 'execute'>,
    condition: SQL,
  ): Promise<TransactionCorrectionResponse[]> {
    const result = await executor.execute<CorrectionReadRow>(sql`
      SELECT
        sale.transaction_number::text AS "transactionNumber",
        correction.request_type::text AS "requestType",
        correction.status::text AS status,
        correction.reason_code AS "reasonCode",
        correction.reason_note AS "reasonNote",
        correction.created_at AS "createdAt",
        correction.executed_at AS "executedAt",
        correction.rejected_at AS "rejectedAt",
        decision.reason AS "rejectionReason"
      FROM correction_requests correction
      JOIN transactions sale ON sale.id = correction.transaction_id
      LEFT JOIN LATERAL (
        SELECT audit.reason FROM audit_logs audit
         WHERE audit.entity_type = 'transaction_correction'
           AND audit.entity_id = correction.id::text
           AND audit.market_id = correction.market_id
           AND audit.action = 'SALE_REFUND_REJECTED'
           AND audit.result = 'SUCCESS'
         LIMIT 1
      ) decision ON correction.status = 'REJECTED'
      WHERE ${condition}
      ORDER BY correction.created_at DESC, correction.id DESC
    `);
    return result.rows.map(
      ({ createdAt, executedAt, rejectedAt, ...correction }) => ({
        ...correction,
        requestedAt: new Date(createdAt).toISOString(),
        executedAt: executedAt ? new Date(executedAt).toISOString() : null,
        rejectedAt: rejectedAt ? new Date(rejectedAt).toISOString() : null,
      }),
    );
  }

  /** Undecided refunds, oldest first; `after` is the previous page's cursor. */
  async pendingRefunds(
    marketId: string,
    after?: string,
  ): Promise<PendingRefundPage> {
    const { rows } = await this.database.db.execute<
      PendingRefund & Record<string, unknown>
    >(sql`
      SELECT r.id, t.transaction_number::text AS "transactionNumber",
             merchant.name AS "merchantName", branch.name AS "branchName",
             t.purchase_amount::text AS amount, t.currency, d.amount::text AS mcp,
             r.reason_code AS reason, r.reason_note AS "reasonNote",
             r.created_at AS "requestedAt",
             CASE
               WHEN mcp_account.status = 'CLOSED'
                 THEN ${transactionErrorCodes.refundMcpAccountClosed}
               WHEN wallet.available_balance < credited.available
                 THEN ${transactionErrorCodes.refundMemberPointsInsufficient}
             END AS "blockedBy"
        FROM correction_requests r
        JOIN transactions t ON t.id = r.transaction_id
         AND t.market_id = r.market_id AND t.merchant_branch_id = r.merchant_branch_id
        JOIN merchant_branches branch ON branch.id = t.merchant_branch_id
        JOIN merchant_groups merchant ON merchant.id = branch.merchant_group_id
        JOIN transaction_mcp_debits d ON d.transaction_id = t.id AND d.market_id = r.market_id
        JOIN mcp_accounts mcp_account ON mcp_account.id = d.mcp_account_id
        LEFT JOIN transaction_reward_links link ON link.transaction_id = t.id
        LEFT JOIN member_wallet_accounts wallet
          ON wallet.member_id = t.member_id AND wallet.market_id = t.market_id
        LEFT JOIN LATERAL (${saleWalletCredits({
          walletAccountId: sql`wallet.id`,
          memberId: sql`t.member_id`,
          marketId: sql`t.market_id`,
          rewardPlanId: sql`link.reward_plan_id`,
          transactionId: sql`t.id`,
        })}) credited ON true
       WHERE r.market_id = ${marketId} AND r.request_type = 'REFUND'
         AND r.status = 'REQUESTED' AND t.status = 'REFUND_REQUESTED'
         ${
           after
             ? sql`AND (r.created_at, r.id) > (
                 SELECT previous.created_at, previous.id FROM correction_requests previous
                  WHERE previous.id = ${after} AND previous.market_id = ${marketId})`
             : sql``
         }
       ORDER BY r.created_at, r.id LIMIT ${PENDING_REFUND_PAGE_SIZE + 1}`);
    const items = rows.slice(0, PENDING_REFUND_PAGE_SIZE).map((row) => ({
      ...row,
      requestedAt: new Date(row.requestedAt).toISOString(),
    }));
    return {
      items,
      nextCursor: rows.length > items.length ? items.at(-1)!.id : null,
    };
  }

  async decideRefund(
    marketId: string,
    requestId: string,
    decision: 'approve' | 'reject',
    actor: { adminUserId: string; accountId: string; sessionId: string },
    reason: string,
    key: string,
  ) {
    const action =
      decision === 'approve' ? 'SALE_REFUND_APPROVED' : 'SALE_REFUND_REJECTED';
    const keyHash = sha256(key);
    return this.database.runTransaction(async (tx) => {
      const access =
        await tx.execute(sql`SELECT 1 FROM sessions s JOIN accounts acct ON acct.id=s.account_id
        JOIN admin_users au ON au.account_id=acct.id JOIN role_assignments ra ON ra.admin_user_id=au.id
        JOIN roles role ON role.id=ra.role_id JOIN role_permissions rp ON rp.role_id=role.id
        JOIN permissions p ON p.id=rp.permission_id JOIN market_access ma ON ma.admin_user_id=au.id
        JOIN markets m ON m.id=ma.market_id WHERE s.id=${actor.sessionId} AND s.revoked_at IS NULL
        AND au.id=${actor.adminUserId} AND acct.id=${actor.accountId} AND au.status='ACTIVE' AND acct.status='ACTIVE'
        AND s.current_admin_market_id=m.id AND m.id=${marketId} AND m.status='ACTIVE' AND ma.revoked_at IS NULL
        AND role.code='FINANCE_APPROVER' AND role.archived_at IS NULL AND ra.revoked_at IS NULL
        AND p.code='transaction.refund.review' FOR SHARE OF s,acct,au,ra,role,rp,ma,m`);
      if (!access.rows.length)
        transactionForbidden(
          transactionErrorCodes.correctionAccessDenied,
          'Finance approval is unavailable for this market.',
        );
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${'transaction-correction:' + requestId}, 0))`,
      );
      const {
        rows: [row],
      } = await tx.execute<{
        id: string;
        number: string;
        requester: string;
        status: string;
        sale: string;
      }>(sql`
        SELECT t.id, t.transaction_number::text AS number, r.requested_by_account_id AS requester,
               r.status::text AS status, t.status::text AS sale
        FROM correction_requests r JOIN transactions t ON t.id=r.transaction_id
          AND t.market_id=r.market_id AND t.merchant_branch_id=r.merchant_branch_id
        WHERE r.id=${requestId} AND r.market_id=${marketId} AND r.request_type='REFUND' FOR UPDATE OF t,r`);
      if (!row)
        transactionNotFound(
          transactionErrorCodes.correctionNotFound,
          'Refund request not found.',
        );
      if (row.requester === actor.accountId)
        transactionForbidden(
          transactionErrorCodes.correctionAccessDenied,
          'The requester cannot decide this refund.',
        );
      const status = decision === 'approve' ? 'EXECUTED' : 'REJECTED';
      if (row.status !== 'REQUESTED' || row.sale !== 'REFUND_REQUESTED') {
        const prior =
          await tx.execute(sql`SELECT 1 FROM audit_logs WHERE market_id=${marketId}
          AND actor_type='ADMIN_USER' AND actor_id=${actor.adminUserId} AND entity_type='transaction_correction'
          AND entity_id=${requestId} AND action=${action} AND reason=${reason}
          AND request_id=${keyHash} AND result='SUCCESS'`);
        if (row.status === status && prior.rows.length === 1)
          return { transactionNumber: row.number, status };
        transactionConflict(
          transactionErrorCodes.correctionConflict,
          'This refund already has a decision. Refresh the queue.',
        );
      }
      if (decision === 'approve') {
        try {
          await this.executeInTransaction(tx, requestId, key);
        } catch (error) {
          if (
            error instanceof HttpException ||
            isRetryableTransactionError(error)
          )
            throw error;
          transactionConflict(
            transactionErrorCodes.correctionExecutionFailed,
            'The refund could not be executed. No compensation was committed.',
          );
        }
      } else {
        const now = new Date();
        await tx
          .update(correctionRequests)
          .set({ status: 'REJECTED', rejectedAt: now, updatedAt: now })
          .where(eq(correctionRequests.id, requestId));
        await tx
          .update(transactions)
          .set({ status: 'CONFIRMED' })
          .where(eq(transactions.id, row.id));
      }
      await this.audit.appendWithinTransaction(tx, {
        actor: { type: 'ADMIN_USER', id: actor.adminUserId },
        entity: { type: 'transaction_correction', id: requestId },
        marketId,
        action,
        requestId: keyHash,
        reason,
        before: { status: 'REQUESTED' },
        after: { status, transactionNumber: row.number },
        result: 'SUCCESS',
        summary:
          decision === 'approve'
            ? 'Full sale refund approved and executed.'
            : 'Sale refund declined; purchase remains confirmed.',
      });
      return { transactionNumber: row.number, status };
    }, TRANSACTION_EXECUTION_OPTIONS);
  }

  async executeCorrection(
    correctionRequestId: string,
    executionKey: string,
  ): Promise<TransactionCorrectionExecutionResponse> {
    try {
      return await this.database.runTransaction(
        (tx) =>
          this.executeInTransaction(tx, correctionRequestId, executionKey),
        TRANSACTION_EXECUTION_OPTIONS,
      );
    } catch (error) {
      if (error instanceof HttpException) throw error;
      transactionConflict(
        transactionErrorCodes.correctionExecutionFailed,
        'The correction execution failed and no compensating state was committed.',
      );
    }
  }

  private async executeInTransaction(
    tx: DatabaseTransaction,
    correctionRequestId: string,
    executionKey: string,
  ): Promise<TransactionCorrectionExecutionResponse> {
    const executionKeyHash = sha256(executionKey);
    const payloadHash = sha256(canonicalJson({ correctionRequestId }));
    // Global transaction-engine lock order:
    // advisory operation key -> transaction/correction -> MCP -> wallet.
    await tx.execute(sql`
      SELECT pg_advisory_xact_lock(
        hashtextextended(${'transaction-correction:' + correctionRequestId}, 0)
      )
    `);
    const executionResult = await tx.execute<ExecutionRow>(sql`
      SELECT
        correction.id AS "requestId",
        correction.request_type::text AS "requestType",
        correction.status::text AS "requestStatus",
        confirmed_transaction.id AS "transactionId",
        confirmed_transaction.transaction_number::text AS "transactionNumber",
        confirmed_transaction.status::text AS "transactionStatus",
        confirmed_transaction.merchant_branch_id AS "merchantBranchId",
        confirmed_transaction.market_id AS "marketId",
        market.code::text AS "marketCode",
        confirmed_transaction.member_id AS "memberId",
        confirmed_transaction.market_timezone AS "marketTimezone",
        mcp_debit.mcp_account_id AS "mcpAccountId",
        mcp_debit.mcp_ledger_entry_id AS "originalMcpEntryId",
        mcp_debit.amount AS "mcpAmount",
        reward_link.reward_source_id AS "rewardSourceId",
        reward_source.consumed AS "rewardSourceConsumed",
        reward_link.reward_plan_id AS "rewardPlanId",
        reward_plan.status::text AS "rewardPlanStatus"
      FROM correction_requests correction
      JOIN transactions confirmed_transaction
        ON confirmed_transaction.id = correction.transaction_id
      JOIN markets market
        ON market.id = confirmed_transaction.market_id
      JOIN transaction_mcp_debits mcp_debit
        ON mcp_debit.transaction_id = confirmed_transaction.id
      JOIN transaction_reward_links reward_link
        ON reward_link.transaction_id = confirmed_transaction.id
      JOIN reward_sources reward_source
        ON reward_source.id = reward_link.reward_source_id
      JOIN reward_plans reward_plan
        ON reward_plan.id = reward_link.reward_plan_id
      WHERE correction.id = ${correctionRequestId}
      FOR UPDATE OF correction, confirmed_transaction, reward_source, reward_plan
    `);
    const correction = executionResult.rows[0];
    if (!correction) {
      transactionNotFound(
        transactionErrorCodes.correctionNotFound,
        'The correction request was not found.',
      );
    }

    const priorExecutions = await tx
      .select({
        executionKeyHash: correctionExecutions.executionKeyHash,
        payloadHash: correctionExecutions.payloadHash,
        response: correctionExecutions.response,
      })
      .from(correctionExecutions)
      .where(eq(correctionExecutions.correctionRequestId, correctionRequestId))
      .limit(1);
    const prior = priorExecutions[0];
    if (prior) {
      if (
        prior.executionKeyHash !== executionKeyHash ||
        prior.payloadHash !== payloadHash
      ) {
        transactionConflict(
          transactionErrorCodes.correctionConflict,
          'The correction execution key or payload does not match the completed execution.',
        );
      }
      return prior.response as TransactionCorrectionExecutionResponse;
    }

    const requestedTransactionStatus =
      correction.requestType === 'REVERSAL'
        ? 'REVERSAL_REQUESTED'
        : 'REFUND_REQUESTED';
    if (
      correction.requestStatus !== 'REQUESTED' ||
      correction.transactionStatus !== requestedTransactionStatus
    ) {
      transactionConflict(
        transactionErrorCodes.correctionExecutionFailed,
        'The correction request is not executable.',
      );
    }
    if (
      !correction.rewardSourceConsumed ||
      correction.rewardPlanStatus === 'REVERSED'
    ) {
      transactionConflict(
        transactionErrorCodes.correctionExecutionFailed,
        'The reward entitlement is already compensated or is inconsistent.',
      );
    }

    const mcpAccount = await tx.execute<{ status: string }>(sql`
      SELECT status::text AS status FROM mcp_accounts
       WHERE id = ${correction.mcpAccountId} FOR UPDATE
    `);
    if (mcpAccount.rows[0]?.status === 'CLOSED') {
      transactionConflict(
        transactionErrorCodes.refundMcpAccountClosed,
        'The merchant MCP account is closed and cannot receive the refund. Nothing was changed.',
      );
    }

    const now = new Date();
    const mcpPayloadHash = sha256(
      canonicalJson({
        correctionRequestId,
        transactionId: correction.transactionId,
        originalMcpEntryId: correction.originalMcpEntryId,
        amount: correction.mcpAmount,
      }),
    );
    const mcpPostingResult = await tx.execute<McpPostingRow>(sql`
      SELECT entry_id AS "entryId"
      FROM append_mcp_ledger_entry(
        ${correction.mcpAccountId}::uuid,
        ${correction.requestType === 'REVERSAL' ? 'REVERSAL' : 'REFUND'}::mcp_entry_type,
        'CREDIT'::mcp_direction,
        ${correction.mcpAmount}::numeric,
        ${correction.mcpAmount}::numeric,
        ${correction.mcpAmount}::numeric,
        'TRANSACTION_CORRECTION',
        ${correctionRequestId},
        ${`transaction:correction:mcp:${correctionRequestId}`},
        ${mcpPayloadHash},
        'SYSTEM',
        NULL,
        ${`TRANSACTION_${correction.requestType}`},
        ${now},
        ${correction.originalMcpEntryId}::uuid,
        ${JSON.stringify({
          transactionId: correction.transactionId,
          requestType: correction.requestType,
        })}::jsonb
      )
    `);
    const mcpLedgerEntryId = mcpPostingResult.rows[0]?.entryId;
    if (!mcpLedgerEntryId) {
      throw new Error('The compensating MCP ledger entry was not created.');
    }

    await tx
      .update(rewardSources)
      .set({ consumed: false })
      .where(eq(rewardSources.id, correction.rewardSourceId));
    await tx
      .update(rewardPlans)
      .set({ status: 'REVERSED', reversedAt: now, updatedAt: now })
      .where(eq(rewardPlans.id, correction.rewardPlanId));

    const walletLedgerEntryId = await this.compensateWallet(
      tx,
      correction,
      now,
    );
    const finalStatus =
      correction.requestType === 'REVERSAL' ? 'REVERSED' : 'REFUNDED';
    const response: TransactionCorrectionExecutionResponse = {
      transactionNumber: correction.transactionNumber,
      requestType: correction.requestType,
      status: finalStatus,
      executedAt: now.toISOString(),
    };

    const correctionExecutionId = randomUUID();
    await tx.insert(correctionExecutions).values({
      id: correctionExecutionId,
      correctionRequestId,
      transactionId: correction.transactionId,
      executionKeyHash,
      payloadHash,
      mcpLedgerEntryId,
      walletLedgerEntryId,
      rewardSourceId: correction.rewardSourceId,
      rewardPlanId: correction.rewardPlanId,
      response,
      createdAt: now,
    });
    await tx
      .update(correctionRequests)
      .set({ status: 'EXECUTED', executedAt: now, updatedAt: now })
      .where(eq(correctionRequests.id, correctionRequestId));
    await tx
      .update(transactions)
      .set({ status: finalStatus })
      .where(eq(transactions.id, correction.transactionId));

    const compensationResult = await this.compensation.processWithinTransaction(
      tx,
      {
        correctionExecutionId,
        transactionId: correction.transactionId,
        market: correction.marketCode,
        compensationType: correction.requestType,
        correctionEffectiveTime: now.toISOString(),
      },
    );

    await this.audit.appendWithinTransaction(tx, {
      actor: { type: 'SYSTEM' },
      action:
        correction.requestType === 'REVERSAL'
          ? 'TRANSACTION_REVERSED'
          : 'TRANSACTION_REFUNDED',
      entity: { type: 'transaction_correction', id: correctionRequestId },
      marketId: correction.marketId,
      before: { status: requestedTransactionStatus },
      after: {
        status: finalStatus,
        transactionNumber: correction.transactionNumber,
        mcpCompensated: true,
        rewardCompensated: true,
        walletCompensated: walletLedgerEntryId !== null,
        commissionCompensationOutcome: compensationResult.completionOutcome,
        commissionCompensationEntries: compensationResult.entries.length,
      },
      result: 'SUCCESS',
      summary: `${correction.requestType} executed for transaction ${correction.transactionNumber}.`,
    });

    return response;
  }

  private async compensateWallet(
    tx: Parameters<Parameters<typeof this.database.db.transaction>[0]>[0],
    correction: ExecutionRow,
    now: Date,
  ): Promise<string | null> {
    const walletResult = await tx.execute<WalletCompensationRow>(sql`
      SELECT id AS "walletAccountId", pending_balance AS "pendingBalance",
             available_balance AS "availableBalance"
        FROM member_wallet_accounts
       WHERE member_id = ${correction.memberId} AND market_id = ${correction.marketId}
       FOR UPDATE
    `);
    const wallet = walletResult.rows[0];
    if (!wallet) return null;

    const {
      rows: [amounts],
    } = await tx.execute<{ pending: string; available: string }>(
      saleWalletCredits({
        walletAccountId: sql`${wallet.walletAccountId}::uuid`,
        memberId: sql`${correction.memberId}::uuid`,
        marketId: sql`${correction.marketId}::uuid`,
        rewardPlanId: sql`${correction.rewardPlanId}::uuid`,
        transactionId: sql`${correction.transactionId}::uuid`,
      }),
    );
    const Money = Decimal.clone({
      precision: 80,
      rounding: Decimal.ROUND_HALF_UP,
    });
    const pendingAmount = new Money(amounts?.pending ?? 0);
    const availableAmount = new Money(amounts?.available ?? 0);
    const total = pendingAmount.plus(availableAmount);
    if (total.isZero()) return null;
    const pending = new Money(wallet.pendingBalance).minus(pendingAmount);
    const available = new Money(wallet.availableBalance).minus(availableAmount);
    if (available.lt(0)) {
      transactionConflict(
        transactionErrorCodes.refundMemberPointsInsufficient,
        'The member has too few available iPoint to refund this sale. Nothing was changed.',
      );
    }
    if (pending.lt(0)) {
      throw new Error('The member wallet cannot fund the compensating entry.');
    }

    const sequence = await tx.execute<{ nextSequence: string }>(sql`
      SELECT (COALESCE(MAX(entry_sequence), 0) + 1)::text AS "nextSequence"
        FROM member_wallet_entries WHERE wallet_account_id = ${wallet.walletAccountId}
    `);
    let nextSequence = BigInt(sequence.rows[0]?.nextSequence ?? '1');
    const key = `transaction:correction:wallet:${correction.requestId}`;
    const balances = [
      { amount: pendingAmount, before: wallet.pendingBalance, after: pending },
      {
        amount: availableAmount,
        before: wallet.availableBalance,
        after: available,
      },
    ];
    let firstEntryId: string | null = null;
    for (const balance of balances) {
      if (balance.amount.isZero()) continue;
      const [entry]: { id: string }[] = await tx
        .insert(memberWalletEntries)
        .values({
          walletAccountId: wallet.walletAccountId,
          memberId: correction.memberId,
          marketId: correction.marketId,
          entrySequence: nextSequence++,
          entryType: 'COMPENSATION',
          amount: balance.amount.toFixed(10),
          balanceBefore: balance.before,
          balanceAfter: balance.after.toFixed(10),
          idempotencyKey: firstEntryId ? `${key}:available` : key,
          referenceType: 'TRANSACTION_CORRECTION',
          referenceId: correction.requestId,
          description: `${correction.requestType} compensation for transaction ${correction.transactionNumber}`,
          reason: `TRANSACTION_${correction.requestType}`,
          actorId: 'SYSTEM',
          marketTimezone: correction.marketTimezone,
          createdAt: now,
        })
        .returning({ id: memberWalletEntries.id });
      if (!entry)
        throw new Error(
          'The compensating wallet ledger entry was not created.',
        );
      firstEntryId ??= entry.id;
    }

    await tx
      .update(memberWalletAccounts)
      .set({
        pendingBalance: pending.toFixed(10),
        availableBalance: available.toFixed(10),
        reversedBalance: sql`${memberWalletAccounts.reversedBalance} + ${total.toFixed(10)}::numeric`,
        version: sql`${memberWalletAccounts.version} + 1`,
        updatedAt: now,
      })
      .where(eq(memberWalletAccounts.id, wallet.walletAccountId));
    return firstEntryId;
  }

  private assertTransactionNumber(transactionNumber: string): void {
    if (
      transactionNumber.length > 30 ||
      !/^[1-9]\d*$/u.test(transactionNumber)
    ) {
      transactionNotFound(
        transactionErrorCodes.correctionNotFound,
        'The correction request was not found.',
      );
    }
  }
}

/** iPoint a sale has put in the member's wallet, and a refund takes back. */
function saleWalletCredits(sale: {
  walletAccountId: SQL;
  memberId: SQL;
  marketId: SQL;
  rewardPlanId: SQL;
  transactionId: SQL;
}): SQL {
  return sql`
    SELECT
      COALESCE(SUM(entry.amount) FILTER (WHERE entry.entry_type = 'PENDING'), 0) AS pending,
      COALESCE(SUM(entry.amount) FILTER (WHERE entry.entry_type = 'AVAILABLE'), 0) AS available
    FROM member_wallet_entries entry
    LEFT JOIN reward_daily_accruals accrual ON entry.reference_type = 'DAILY_REWARD_ACCRUAL'
      AND entry.reference_id = accrual.id::text AND accrual.reward_plan_id = ${sale.rewardPlanId}
      AND accrual.market_id = ${sale.marketId} AND accrual.member_id = ${sale.memberId}
    WHERE entry.wallet_account_id = ${sale.walletAccountId}
      AND entry.member_id = ${sale.memberId} AND entry.market_id = ${sale.marketId}
      AND (accrual.id IS NOT NULL OR (
        entry.idempotency_key = 'reward:tx:' || ${sale.transactionId}
        AND entry.reference_type = 'TRANSACTION' AND entry.reference_id = ${sale.transactionId}::text
        AND NOT EXISTS (SELECT 1 FROM member_wallet_entries released
          WHERE released.idempotency_key = 'reward:pending-release:' || ${sale.transactionId})
      ))`;
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  return `{${Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
    .join(',')}}`;
}
