/**
 * Finance approval of merchant sale refunds: HTTP and service evidence on a
 * real PostgreSQL database, with real authentication, RBAC and step-up checks.
 *
 * See sale-ledger.helpers.ts for the private database and reference amounts.
 */
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import {
  accounts,
  adminMfaFactors,
  adminStepUpGrants,
  markets,
  merchantAccountAccess,
  sessions,
} from '@ipoint/database';
import { eq } from 'drizzle-orm';
import supertest from 'supertest';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';
import { AUTH_RATE_LIMITER } from '../../auth/auth.constants.js';
import { AuthService } from '../../auth/auth.service.js';
import type { InMemoryRateLimiter } from '../../auth/rate-limit.port.js';
import { DatabaseService } from '../../database/database.service.js';
import { CompensationService } from '../../domain/commission/compensation.service.js';
import { TransactionCommissionOutboxWorker } from '../transaction-commission-outbox.worker.js';
import { TransactionCorrectionService } from '../transaction-correction.service.js';
import {
  sha256,
  startSaleTestbed,
  type Admin,
  type Market,
  type Sale,
  type SaleTestbed,
  type Shop,
} from './sale-ledger.helpers.js';

const PERMISSION = 'transaction.refund.review';

type Decision = 'approve' | 'reject';

describe('Sale refund decision (real PostgreSQL)', () => {
  let bed: SaleTestbed;
  let server: Server;
  let database: DatabaseService;
  let auth: AuthService;
  let rateLimiter: InMemoryRateLimiter;
  let corrections: TransactionCorrectionService;
  let worker: TransactionCommissionOutboxWorker;
  let shop: Shop;
  let approver: Admin;
  let createAdmin: SaleTestbed['createAdmin'];
  let createMarket: SaleTestbed['createMarket'];
  let processCommissions: SaleTestbed['processCommissions'];
  let rows: SaleTestbed['rows'];

  const sell = (daysAgo: number) => bed.sell(shop, daysAgo);
  const settle = (...daysAgo: number[]) => bed.settle(shop, ...daysAgo);
  const requestRefund = (sale: Sale, accountId?: string) =>
    bed.requestRefund(shop, sale, accountId);

  beforeAll(async () => {
    bed = await startSaleTestbed();
    ({
      auth,
      corrections,
      database,
      worker,
      createAdmin,
      createMarket,
      processCommissions,
      rows,
    } = bed);
    server = bed.app.getHttpServer() as Server;
    rateLimiter = bed.app.get(AUTH_RATE_LIMITER);
  });

  beforeEach(async () => {
    rateLimiter.clear();
    shop = await bed.createShop();
    approver = await createAdmin(shop.market);
  });

  afterEach(() => {
    CompensationService.testInjectRollbackAfterFirstCompensation = false;
  });

  afterAll(async () => {
    await bed?.stop();
  });

  describe('approval', () => {
    it('returns the fee, recovers only this sale’s points and offsets every commission', async () => {
      const sale = await sell(4);
      const otherSale = await sell(4);
      await settle(3, 2, 1);
      await processCommissions(sale, 3);
      await processCommissions(otherSale, 3);
      expect(await books(sale)).toMatchObject({
        mcp: '480.0000000000',
        pending: '0.0000000000',
        available: '0.3000000000',
        reversed: '0.0000000000',
        commissions: ['0.1000000000', '0.0500000000', '0.0500000000'],
      });
      const refundId = await requestRefund(sale);

      const response = await decideExpecting(201, refundId, 'approve');

      expect(response.body).toEqual({
        transactionNumber: sale.number,
        status: 'EXECUTED',
      });
      expect(await books(sale)).toEqual({
        sale: 'REFUNDED',
        request: 'EXECUTED',
        plan: 'REVERSED',
        mcp: '490.0000000000',
        mcpRefunds: ['10.0000000000'],
        pending: '0.0000000000',
        available: '0.1500000000',
        reversed: '0.1500000000',
        walletRefunds: ['0.1500000000'],
        commissions: [
          '0.1000000000',
          '0.0500000000',
          '0.0500000000',
          '-0.1000000000',
          '-0.0500000000',
          '-0.0500000000',
        ],
        executions: 1,
        decisions: ['SALE_REFUND_APPROVED'],
      });
      // Each offset belongs to the same person as the earning it cancels.
      const offsets = await rows(
        `SELECT sum(original.amount + offset_entry.amount)::text AS net,
                bool_and(original.beneficiary_id = offset_entry.beneficiary_id) AS "samePerson"
           FROM commission_ledger offset_entry
           JOIN commission_ledger original ON original.id = offset_entry.reversal_linkage
          WHERE offset_entry.source_reference = $1`,
        [sale.id],
      );
      expect(offsets).toEqual([{ net: '0.0000000000', samePerson: true }]);
      expect(await books(otherSale)).toMatchObject({
        sale: 'CONFIRMED',
        plan: 'ACTIVE',
        commissions: ['0.1000000000', '0.0500000000', '0.0500000000'],
      });

      // The refunded sale stops earning; the other sale continues.
      await settle(0);
      expect(await books(sale)).toMatchObject({
        plan: 'REVERSED',
        available: '0.2000000000',
      });
    });

    it('recovers a pending first day and leaves a later worker nothing to pay', async () => {
      const sale = await sell(0);
      expect(await books(sale)).toMatchObject({
        pending: '0.0500000000',
        available: '0.0000000000',
      });
      await decideExpecting(201, await requestRefund(sale), 'approve');
      await worker.processBatchOnce();
      expect(await books(sale)).toMatchObject({
        sale: 'REFUNDED',
        mcp: '500.0000000000',
        pending: '0.0000000000',
        available: '0.0000000000',
        reversed: '0.0500000000',
        commissions: [],
      });
    });

    it('rolls everything back when a late step fails, then succeeds on retry', async () => {
      const sale = await sell(2);
      await settle(1);
      await processCommissions(sale, 3);
      const refundId = await requestRefund(sale);
      const before = await books(sale);
      const key = randomUUID();

      CompensationService.testInjectRollbackAfterFirstCompensation = true;
      const failed = await decideExpecting(409, refundId, 'approve', { key });
      expectCode(failed.body, 'TRANSACTION_CORRECTION_EXECUTION_FAILED');
      expect(await books(sale)).toEqual(before);

      CompensationService.testInjectRollbackAfterFirstCompensation = false;
      await decideExpecting(201, refundId, 'approve', { key });
      expect(await books(sale)).toMatchObject({
        sale: 'REFUNDED',
        mcp: '500.0000000000',
        executions: 1,
      });
    });

    it('changes nothing while the member has too few points, and keeps the request open', async () => {
      const sale = await sell(4);
      await settle(3, 2, 1);
      await processCommissions(sale, 3);
      const refundId = await requestRefund(sale);
      await moveAvailable('REDEMPTION_DEBIT', '0.12');
      const before = await books(sale);
      expect(before).toMatchObject({
        available: '0.0300000000',
        mcp: '490.0000000000',
        request: 'REQUESTED',
      });

      const failed = await decideExpecting(409, refundId, 'approve');
      expectCode(failed.body, 'TRANSACTION_CORRECTION_EXECUTION_FAILED');
      expect(await books(sale)).toEqual(before);
      expect(await pendingIds()).toEqual([refundId]);

      await moveAvailable('REDEMPTION_REFUND', '0.12');
      await decideExpecting(201, refundId, 'approve');
      expect(await books(sale)).toMatchObject({
        available: '0.0000000000',
        reversed: '0.1500000000',
        mcp: '500.0000000000',
      });
    });
  });

  describe('rejection', () => {
    it('restores the sale, daily points and unpaid commissions', async () => {
      const sale = await sell(3);
      await settle(2);
      const refundId = await requestRefund(sale);
      // An undecided refund holds commissions that were not yet calculated.
      await worker.processBatchOnce();
      expect(await books(sale)).toMatchObject({
        sale: 'REFUND_REQUESTED',
        available: '0.0500000000',
        commissions: [],
      });

      const response = await decideExpecting(201, refundId, 'reject');
      expect(response.body).toEqual({
        transactionNumber: sale.number,
        status: 'REJECTED',
      });
      await settle(1);
      await processCommissions(sale, 3);
      expect(await books(sale)).toEqual({
        sale: 'CONFIRMED',
        request: 'REJECTED',
        plan: 'ACTIVE',
        mcp: '490.0000000000',
        mcpRefunds: [],
        pending: '0.0000000000',
        available: '0.1000000000',
        reversed: '0.0000000000',
        walletRefunds: [],
        commissions: ['0.1000000000', '0.0500000000', '0.0500000000'],
        executions: 0,
        decisions: ['SALE_REFUND_REJECTED'],
      });
    });

    // Current behaviour, pending a business decision on repeat requests.
    it('currently blocks another refund or reversal request for the sale', async () => {
      const sale = await sell(0);
      await decideExpecting(201, await requestRefund(sale), 'reject');
      await expect(requestRefund(sale)).rejects.toMatchObject({
        response: { code: 'TRANSACTION_REFUND_ALREADY_REQUESTED' },
      });
      await expect(
        corrections.requestCorrection(
          shop.ownerAccountId,
          sale.number,
          'REVERSAL',
          { reasonCode: 'CUSTOMER_REQUEST' },
          randomUUID(),
        ),
      ).rejects.toMatchObject({
        response: { code: 'TRANSACTION_CORRECTION_CONFLICT' },
      });
    });
  });

  describe('repeat and simultaneous decisions', () => {
    it.each<Decision>(['approve', 'reject'])(
      'replays the same %s without repeating its effects',
      async (decision) => {
        const sale = await sell(0);
        const refundId = await requestRefund(sale);
        const key = randomUUID();
        const first = await decideExpecting(201, refundId, decision, { key });
        const after = await books(sale);
        const replay = await decideExpecting(201, refundId, decision, { key });
        expect(replay.body).toEqual(first.body);
        expect(await books(sale)).toEqual(after);
        expect(after.decisions).toHaveLength(1);
      },
    );

    it('rejects a reused key with another reason, decision or approver, and a new key', async () => {
      const sale = await sell(0);
      const refundId = await requestRefund(sale);
      const key = randomUUID();
      const colleague = await createAdmin(shop.market);
      await decideExpecting(201, refundId, 'approve', { key });
      const after = await books(sale);
      for (const attempt of [
        decide(refundId, 'approve', { key, reason: 'Another reason' }),
        decide(refundId, 'reject', { key }),
        decide(refundId, 'approve', { key, admin: colleague }),
        decide(refundId, 'approve'),
      ]) {
        const response = await attempt;
        expect(response.status).toBe(409);
        expectCode(response.body, 'TRANSACTION_CORRECTION_CONFLICT');
      }
      expect(await books(sale)).toEqual(after);
    });

    it('executes once when the same submission arrives twice at the same time', async () => {
      const sale = await sell(0);
      const refundId = await requestRefund(sale);
      const key = randomUUID();
      const responses = await Promise.all([
        decide(refundId, 'approve', { key }),
        decide(refundId, 'approve', { key }),
      ]);
      expect(responses.map((response) => response.status)).toEqual([201, 201]);
      expect(await books(sale)).toMatchObject({
        mcp: '500.0000000000',
        mcpRefunds: ['10.0000000000'],
        walletRefunds: ['0.0500000000'],
        executions: 1,
        decisions: ['SALE_REFUND_APPROVED'],
      });
    });

    it.each<[Decision, Decision]>([
      ['approve', 'approve'],
      ['approve', 'reject'],
    ])(
      'accepts one of two simultaneous approvers (%s and %s)',
      async (one, two) => {
        const sale = await sell(0);
        const refundId = await requestRefund(sale);
        const colleague = await createAdmin(shop.market);
        const responses = await Promise.all([
          decide(refundId, one),
          decide(refundId, two, { admin: colleague }),
        ]);
        expect(responses.map((response) => response.status).sort()).toEqual([
          201, 409,
        ]);
        const approved =
          (responses[0].status === 201 ? one : two) === 'approve';
        expect(await books(sale)).toMatchObject({
          sale: approved ? 'REFUNDED' : 'CONFIRMED',
          mcp: approved ? '500.0000000000' : '490.0000000000',
          mcpRefunds: approved ? ['10.0000000000'] : [],
          executions: approved ? 1 : 0,
          decisions: [
            approved ? 'SALE_REFUND_APPROVED' : 'SALE_REFUND_REJECTED',
          ],
        });
      },
    );
  });

  describe('access', () => {
    let sale: Sale;
    let refundId: string;
    let before: Awaited<ReturnType<typeof books>>;

    beforeEach(async () => {
      sale = await sell(0);
      refundId = await requestRefund(sale);
      before = await books(sale);
    });

    afterEach(async () => {
      expect(await books(sale)).toEqual(before);
    });

    it('requires a signed-in administrator', async () => {
      await decideExpecting(401, refundId, 'approve', { token: null });
      const merchant = await signInAsMerchant();
      const denied = await supertest(server)
        .post(decisionPath(shop.market, refundId, 'approve'))
        .set('authorization', `Bearer ${merchant}`)
        .set('idempotency-key', randomUUID())
        .send({ reason: 'Merchant attempt' })
        .expect(403);
      expectCode(denied.body, 'PERMISSION_DENIED');
    });

    it.each(['SUPER_ADMIN', 'FINANCE_OPERATOR', 'OPERATIONS_ADMIN'])(
      'denies %s even with a matching verification',
      async (role) => {
        const admin = await createAdmin(shop.market, role);
        const denied = await decideExpecting(403, refundId, 'approve', {
          admin,
        });
        expectCode(denied.body, 'PERMISSION_DENIED');
        await listPending(admin).expect(403);
        await expectServiceDenied(admin);
      },
    );

    it('denies another market by address, by refund and in the pending list', async () => {
      const otherMarket = await createMarket();
      const outsider = await createAdmin(otherMarket);
      const byAddress = await decideExpecting(409, refundId, 'approve', {
        admin: outsider,
      });
      expectCode(byAddress.body, 'MARKET_CONTEXT_MISMATCH');
      await listPending(outsider).expect(409);
      const byRefund = await decideExpecting(404, refundId, 'approve', {
        admin: outsider,
        market: otherMarket,
      });
      expectCode(byRefund.body, 'TRANSACTION_CORRECTION_NOT_FOUND');
      const list = await listPending(outsider, otherMarket).expect(200);
      expect(list.body).toEqual([]);
      await expectServiceDenied(outsider);
    });

    it.each([
      [
        'role assignment',
        'UPDATE role_assignments SET revoked_at = now() WHERE admin_user_id = $1',
        401,
      ],
      [
        'market access',
        'UPDATE market_access SET revoked_at = now() WHERE admin_user_id = $1',
        403,
      ],
      [
        'administrator status',
        "UPDATE admin_users SET status = 'SUSPENDED' WHERE id = $1",
        401,
      ],
      [
        'session',
        `UPDATE sessions SET revoked_at = now() WHERE account_id =
           (SELECT account_id FROM admin_users WHERE id = $1)`,
        401,
      ],
    ])(
      'denies an approver whose %s was withdrawn',
      async (_, statement, status) => {
        await database.pool.query(statement, [approver.adminUserId]);
        const denied = await decide(refundId, 'approve');
        expect(denied.status).toBe(status);
        // The service repeats the check, covering a withdrawal that lands after
        // the request already passed the guard.
        await expectServiceDenied(approver);
      },
    );

    it('requires a fresh verification for this refund and this decision', async () => {
      const used = await verify(approver, refundId, 'approve');
      await database.pool.query(
        'UPDATE admin_step_up_grants SET used_at = now() WHERE admin_user_id = $1',
        [approver.adminUserId],
      );
      const colleague = await createAdmin(shop.market);
      for (const grant of [
        null,
        used,
        await verify(approver, refundId, 'reject'),
        await verify(approver, randomUUID(), 'approve'),
        await verify(colleague, refundId, 'approve'),
      ]) {
        const denied = await decideExpecting(403, refundId, 'approve', {
          grant,
        });
        expectCode(denied.body, 'MFA_STEP_UP_REQUIRED');
      }
    });

    it('requires a valid decision, reason and idempotency key', async () => {
      await decideExpecting(400, refundId, 'approve', { reason: '   ' });
      await decideExpecting(400, refundId, 'approve', { key: 'not-a-uuid' });
      await decideExpecting(400, refundId, 'cancel' as Decision);
    });
  });

  it('denies the person who requested the refund', async () => {
    const requester = await createAdmin(shop.market);
    await database.db.insert(merchantAccountAccess).values({
      accountId: requester.accountId,
      merchantGroupId: shop.groupId,
      accessType: 'OWNER',
    });
    const sale = await sell(0);
    const refundId = await requestRefund(sale, requester.accountId);
    const before = await books(sale);
    for (const decision of ['approve', 'reject'] as const) {
      const denied = await decideExpecting(403, refundId, decision, {
        admin: requester,
      });
      expectCode(denied.body, 'TRANSACTION_CORRECTION_ACCESS_DENIED');
    }
    expect(await books(sale)).toEqual(before);
    await decideExpecting(201, refundId, 'approve');
  });

  it('lists only undecided refunds of the market, oldest first', async () => {
    const [first, second, declined, reversal] = [
      await sell(0),
      await sell(0),
      await sell(0),
      await sell(0),
    ];
    const firstId = await requestRefund(first);
    const declinedId = await requestRefund(declined);
    const secondId = await requestRefund(second);
    await corrections.requestCorrection(
      shop.ownerAccountId,
      reversal.number,
      'REVERSAL',
      { reasonCode: 'CUSTOMER_REQUEST' },
      randomUUID(),
    );
    await decideExpecting(201, declinedId, 'reject');

    const response = await listPending(approver)
      .expect('cache-control', 'private, no-store')
      .expect(200);
    const list = response.body as Record<string, unknown>[];
    expect(list.map((item) => item['id'])).toEqual([firstId, secondId]);
    expect(list[0]).toEqual({
      id: firstId,
      transactionNumber: first.number,
      amount: '100.0000000000',
      currency: 'MYR',
      mcp: '10.0000000000',
      reason: 'CUSTOMER_REQUEST',
      requestedAt: expect.any(String) as string,
    });
  });

  // ─── Requests ─────────────────────────────────────────────────────────

  interface DecisionOptions {
    admin?: Admin;
    market?: Market;
    key?: string;
    reason?: string;
    /** Omit for a matching fresh grant; null sends no verification. */
    grant?: string | null;
    /** null sends no session. */
    token?: null;
  }

  function decisionPath(market: Market, refundId: string, decision: Decision) {
    return `/api/v1/admin/sale-refunds/markets/${market.id}/${refundId}/${decision}`;
  }

  async function decide(
    refundId: string,
    decision: Decision,
    options: DecisionOptions = {},
  ) {
    const admin = options.admin ?? approver;
    const market = options.market ?? shop.market;
    const grant =
      options.grant === undefined
        ? await verify(admin, refundId, decision, market)
        : options.grant;
    const headers: Record<string, string> = {
      'idempotency-key': options.key ?? randomUUID(),
    };
    if (options.token !== null)
      headers['authorization'] = `Bearer ${admin.token}`;
    if (grant) headers['x-step-up-token'] = grant;
    return supertest(server)
      .post(decisionPath(market, refundId, decision))
      .set(headers)
      .send({ reason: options.reason ?? 'Checked with the store' });
  }

  async function decideExpecting(
    status: number,
    refundId: string,
    decision: Decision,
    options: DecisionOptions = {},
  ) {
    const response = await decide(refundId, decision, options);
    expect(response.status, JSON.stringify(response.body)).toBe(status);
    return response;
  }

  /** Calls the service directly, as if the guard had already let it through. */
  async function expectServiceDenied(admin: Admin) {
    const [pending] = await rows<{ id: string }>(
      `SELECT id FROM correction_requests
        WHERE market_id = $1 AND status = 'REQUESTED'`,
      [shop.market.id],
    );
    await expect(
      corrections.decideRefund(
        shop.market.id,
        pending!.id,
        'approve',
        admin,
        'Direct service call',
        randomUUID(),
      ),
    ).rejects.toMatchObject({
      status: 403,
      response: { code: 'TRANSACTION_CORRECTION_ACCESS_DENIED' },
    });
  }

  function listPending(admin: Admin, market = shop.market) {
    return supertest(server)
      .get(`/api/v1/admin/sale-refunds/markets/${market.id}/pending`)
      .set('authorization', `Bearer ${admin.token}`);
  }

  async function pendingIds() {
    const list = await corrections.pendingRefunds(shop.market.id);
    return list.map((item) => item.id);
  }

  /** Stores a completed step-up check bound to one refund and one decision. */
  async function verify(
    admin: Admin,
    refundId: string,
    decision: Decision,
    market = shop.market,
  ): Promise<string> {
    const token = `stepup_${randomUUID()}`;
    const [factor] = await database.db
      .select({ id: adminMfaFactors.id })
      .from(adminMfaFactors)
      .where(eq(adminMfaFactors.adminUserId, admin.adminUserId));
    await database.db.insert(adminStepUpGrants).values({
      grantHash: sha256(token),
      sessionId: admin.sessionId,
      adminUserId: admin.adminUserId,
      factorId: factor!.id,
      actionClass: PERMISSION,
      marketId: market.id,
      targetHash: sha256(`${refundId}:${decision}`),
      issuedAt: new Date(),
      expiresAt: new Date(Date.now() + 9 * 60_000),
    });
    return token;
  }

  /** Posts a redemption movement so the wallet and its ledger stay in step. */
  async function moveAvailable(
    type: 'REDEMPTION_DEBIT' | 'REDEMPTION_REFUND',
    amount: string,
  ) {
    await database.pool.query(
      `WITH wallet AS (
         SELECT id, member_id, market_id, available_balance AS before,
                available_balance + $3::numeric AS after
           FROM member_wallet_accounts WHERE member_id = $1 AND market_id = $2
       ), entry AS (
         INSERT INTO member_wallet_entries (wallet_account_id, member_id, market_id,
           entry_sequence, entry_type, amount, balance_before, balance_after, idempotency_key)
         SELECT id, member_id, market_id,
           (SELECT max(entry_sequence) + 1 FROM member_wallet_entries e
             WHERE e.wallet_account_id = wallet.id),
           $4::member_wallet_entry_type, abs($3::numeric), before, after, $5
           FROM wallet
       )
       UPDATE member_wallet_accounts a SET available_balance = wallet.after
         FROM wallet WHERE a.id = wallet.id`,
      [
        shop.memberId,
        shop.market.id,
        type === 'REDEMPTION_DEBIT' ? `-${amount}` : amount,
        type,
        randomUUID(),
      ],
    );
  }

  /** Everything a decision may change; balances cover the shop and member. */
  async function books(sale: Sale) {
    const [state] = await rows<{
      sale: string;
      request: string | null;
      plan: string;
      mcp: string;
      mcpRefunds: string[];
      pending: string;
      available: string;
      reversed: string;
      walletRefunds: string[];
      commissions: string[];
      executions: number;
      decisions: string[];
    }>(
      `SELECT t.status::text AS sale, r.status::text AS request, p.status::text AS plan,
         mcp.available_balance::text AS mcp,
         ARRAY(SELECT amount::text FROM mcp_ledger_entries
           WHERE source_type = 'TRANSACTION_CORRECTION' AND source_id = r.id::text
             AND direction = 'CREDIT') AS "mcpRefunds",
         w.pending_balance::text AS pending, w.available_balance::text AS available,
         w.reversed_balance::text AS reversed,
         ARRAY(SELECT amount::text FROM member_wallet_entries
           WHERE reference_type = 'TRANSACTION_CORRECTION' AND reference_id = r.id::text
           ORDER BY entry_sequence) AS "walletRefunds",
         ARRAY(SELECT amount::text FROM commission_ledger
           WHERE source_reference = t.id::text
           ORDER BY amount < 0, abs(amount) DESC) AS commissions,
         (SELECT count(*)::int FROM correction_executions
           WHERE transaction_id = t.id) AS executions,
         ARRAY(SELECT action FROM audit_logs
           WHERE entity_type = 'transaction_correction' AND entity_id = r.id::text
             AND action LIKE 'SALE_REFUND_%' ORDER BY occurred_at) AS decisions
       FROM transactions t
       JOIN transaction_reward_links l ON l.transaction_id = t.id
       JOIN reward_plans p ON p.id = l.reward_plan_id
       JOIN mcp_accounts mcp ON mcp.merchant_branch_id = t.merchant_branch_id
       JOIN member_wallet_accounts w
         ON w.member_id = t.member_id AND w.market_id = t.market_id
       LEFT JOIN correction_requests r ON r.transaction_id = t.id
      WHERE t.id = $1`,
      [sale.id],
    );
    return state!;
  }

  async function signInAsMerchant(): Promise<string> {
    const password = `Synthetic-${randomUUID()}-Aa1!`;
    await auth.setPassword(shop.ownerAccountId, password);
    const [account] = await rows<{ email: string }>(
      'SELECT email FROM accounts WHERE id = $1',
      [shop.ownerAccountId],
    );
    return (await auth.login(account!.email, password)).accessToken;
  }
});

function expectCode(body: unknown, code: string): void {
  expect(body).toMatchObject({ error: { code } });
}
