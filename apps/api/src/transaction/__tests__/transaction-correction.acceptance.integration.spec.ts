import { createHash, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  accounts,
  adminUsers,
  auditLogs,
  marketAccess,
  marketTransactionSettings,
  markets,
  mcpAccounts,
  memberProfiles,
  memberQrIdentities,
  members,
  merchantAccountAccess,
  merchantBranches,
  merchantGroups,
  merchantPackageAssignments,
  migrate,
  rewardRuleVersions,
  roleAssignments,
  roles,
  serviceFeeProfiles,
  serviceFeeVersions,
  sessions,
  transactionAuditReferences,
} from '@ipoint/database';
import { seedFoundation } from '@ipoint/database/seeds/foundation';
import { eq } from 'drizzle-orm';
import type { Server } from 'node:http';
import supertest from 'supertest';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { AppModule } from '../../app.module.js';
import type { AuditTransactionSummary } from '../../admin-audit-ops/audit-transaction-summary.js';
import { configureApplication } from '../../app.setup.js';
import { AUTH_RATE_LIMITER } from '../../auth/auth.constants.js';
import { AuthService } from '../../auth/auth.service.js';
import type { InMemoryRateLimiter } from '../../auth/rate-limit.port.js';
import { DatabaseService } from '../../database/database.service.js';
import { JobService } from '../../daily-job/job.service.js';
import { JobSchedulerService } from '../../daily-job/job-scheduler.service.js';
import { recordHistoricalReversal } from './historical-reversal.js';
import { TransactionCorrectionService } from '../transaction-correction.service.js';

const databaseUrl = process.env['DATABASE_URL'];
const password = 'Transaction-Correction-Test-123!';

interface Fixture {
  marketId: string;
  branchId: string;
  groupId: string;
  ownerToken: string;
  adminToken: string;
  cashierToken: string;
  outsiderToken: string;
  memberToken: string;
  qrToken: string;
  transactionId: string;
  transactionNumber: string;
}

describe.skipIf(!databaseUrl)('P4-S6 transaction correction acceptance', () => {
  let app: INestApplication;
  let server: Server;
  let database: DatabaseService;
  let auth: AuthService;
  let rateLimiter: InMemoryRateLimiter;
  let corrections: TransactionCorrectionService;
  let fixture: Fixture;

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', databaseUrl ?? '');
    vi.stubEnv(
      'REDIS_URL',
      process.env['REDIS_URL'] ?? 'redis://127.0.0.1:56379',
    );
    vi.stubEnv(
      'AUTH_OTP_PEPPER',
      'transaction-correction-test-pepper-32-characters',
    );
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('LOG_LEVEL', 'silent');
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    configureApplication(app, {
      enableShutdownHooks: false,
      scanSwaggerRoutes: false,
    });
    await app.init();
    server = app.getHttpServer() as Server;
    database = app.get(DatabaseService);
    auth = app.get(AuthService);
    rateLimiter = app.get(AUTH_RATE_LIMITER);
    corrections = app.get(TransactionCorrectionService);
    await migrate(database.pool);
    await seedFoundation(database.db);
  });

  beforeEach(async () => {
    rateLimiter.clear();
    fixture = await createFixture();
  });

  afterAll(async () => {
    await app?.close();
    vi.unstubAllEnvs();
  });

  it('1. refuses every new reversal request', async () => {
    for (const token of [fixture.ownerToken, fixture.adminToken]) {
      const response = await request('REVERSAL', token).expect(409);
      expectCode(response.body, 'TRANSACTION_REVERSAL_CLOSED');
    }
    expect(await correctionCount()).toBe(0);
    expect((await financialState()).transactionStatus).toBe('CONFIRMED');
  });

  it('3. denies Cashier correction requests', async () => {
    const response = await request('REFUND', fixture.cashierToken).expect(403);
    expectCode(response.body, 'TRANSACTION_CORRECTION_ACCESS_DENIED');
  });

  it('4. allows Merchant Owner to request refund', async () => {
    await request('REFUND', fixture.ownerToken).expect(201);
  });

  it('5. allows Merchant Admin to request refund', async () => {
    await request('REFUND', fixture.adminToken).expect(201);
  });

  it('6. rejects cross-merchant correction requests', async () => {
    const response = await request('REFUND', fixture.outsiderToken).expect(403);
    expectCode(response.body, 'TRANSACTION_CORRECTION_ACCESS_DENIED');
  });

  it('7. rejects an invalid reason code', async () => {
    const response = await request('REFUND', fixture.ownerToken, {
      reasonCode: '',
    }).expect(400);
    expectCode(response.body, 'TRANSACTION_CORRECTION_REASON_INVALID');
  });

  it('8. rejects a reason note longer than 500 characters', async () => {
    const response = await request('REFUND', fixture.ownerToken, {
      reasonCode: 'CUSTOMER_REQUEST',
      reasonNote: 'x'.repeat(501),
    }).expect(400);
    expectCode(response.body, 'TRANSACTION_CORRECTION_REASON_INVALID');
  });

  it('9. rejects partial amount input', async () => {
    const response = await request('REFUND', fixture.ownerToken, {
      reasonCode: 'CUSTOMER_REQUEST',
      amount: '1.00',
    }).expect(400);
    expectCode(response.body, 'TRANSACTION_CORRECTION_REASON_INVALID');
  });

  it('11. replays duplicate refund with the same key and payload', async () => {
    const key = randomUUID();
    const first = await request('REFUND', fixture.ownerToken, undefined, key);
    const replay = await request('REFUND', fixture.ownerToken, undefined, key);
    expect(replay.status).toBe(201);
    expect(replay.body).toEqual(first.body);
  });

  it('12. rejects the same key with a different payload', async () => {
    const key = randomUUID();
    await request('REFUND', fixture.ownerToken, undefined, key).expect(201);
    const response = await request(
      'REFUND',
      fixture.ownerToken,
      { reasonCode: 'DUPLICATE_CHARGE' },
      key,
    ).expect(409);
    expectCode(response.body, 'TRANSACTION_CORRECTION_CONFLICT');
  });

  it('13. refuses a reversal while a refund is open', async () => {
    await request('REFUND', fixture.ownerToken).expect(201);
    const response = await request('REVERSAL', fixture.ownerToken).expect(409);
    expectCode(response.body, 'TRANSACTION_REVERSAL_CLOSED');
    expect(await correctionCount()).toBe(1);
  });

  it('14. rejects refund after a reversal request', async () => {
    await recordHistoricalReversal(database.pool, fixture.transactionNumber);
    const response = await request('REFUND', fixture.ownerToken).expect(409);
    expectCode(response.body, 'TRANSACTION_CORRECTION_CONFLICT');
  });

  it('15. rejects a non-CONFIRMED transaction', async () => {
    await setTransactionStatus('REVERSAL_REQUESTED');
    const response = await request('REFUND', fixture.ownerToken).expect(409);
    expectCode(response.body, 'TRANSACTION_REFUND_NOT_ALLOWED');
  });

  it('16. rejects an already REVERSED transaction', async () => {
    await recordHistoricalReversal(database.pool, fixture.transactionNumber);
    await corrections.executeCorrection(await correctionId(), randomUUID());
    const response = await request('REFUND', fixture.ownerToken).expect(409);
    expectCode(response.body, 'TRANSACTION_REFUND_NOT_ALLOWED');
  });

  it('17. rejects an already REFUNDED transaction', async () => {
    await request('REFUND', fixture.ownerToken).expect(201);
    await corrections.executeCorrection(await correctionId(), randomUUID());
    const response = await request('REFUND', fixture.ownerToken).expect(409);
    expectCode(response.body, 'TRANSACTION_REFUND_NOT_ALLOWED');
  });

  it('19. serializes simultaneous refund requests', async () => {
    const responses = await Promise.all([
      request('REFUND', fixture.ownerToken),
      request('REFUND', fixture.ownerToken),
    ]);
    expect(
      responses.filter((response) => response.status === 201),
    ).toHaveLength(1);
    expect(await correctionCount()).toBe(1);
  });

  it('20. accepts only the refund when both kinds arrive together', async () => {
    const [reversal, refund] = await Promise.all([
      request('REVERSAL', fixture.ownerToken),
      request('REFUND', fixture.ownerToken),
    ]);
    expect([reversal.status, refund.status]).toEqual([409, 201]);
    expect(await correctionCount()).toBe(1);
  });

  it('21. reads the merchant own correction request', async () => {
    await recordHistoricalReversal(database.pool, fixture.transactionNumber);
    const response = await read('REVERSAL', fixture.ownerToken).expect(200);
    expect((response.body as Record<string, unknown>)['requestType']).toBe(
      'REVERSAL',
    );
  });

  it('22. hides a correction request from another merchant', async () => {
    await request('REFUND', fixture.ownerToken).expect(201);
    const response = await read('REFUND', fixture.outsiderToken).expect(404);
    expectCode(response.body, 'TRANSACTION_CORRECTION_NOT_FOUND');
  });

  it('23. does not expose internal UUIDs in correction responses', async () => {
    await request('REFUND', fixture.ownerToken).expect(201);
    const response = await read('REFUND', fixture.ownerToken).expect(200);
    expect(JSON.stringify(response.body)).not.toMatch(
      /[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/iu,
    );
  });

  it('24. gives members no correction workflow', async () => {
    const response = await request('REFUND', fixture.memberToken).expect(403);
    expectCode(response.body, 'TRANSACTION_CORRECTION_ACCESS_DENIED');
  });

  it('25. restores MCP exactly once with a compensating entry', async () => {
    await recordHistoricalReversal(database.pool, fixture.transactionNumber);
    await corrections.executeCorrection(await correctionId(), randomUUID());
    const state = await financialState();
    expect(state.mcpBalance).toBe('500.0000000000');
    expect(state.mcpCompensations).toBe('1');
  });

  it('26. compensates Reward Source and Reward Plan exactly once', async () => {
    await request('REFUND', fixture.ownerToken).expect(201);
    await corrections.executeCorrection(await correctionId(), randomUUID());
    const state = await financialState();
    expect(state.rewardConsumed).toBe(false);
    expect(state.rewardPlanStatus).toBe('REVERSED');
  });

  it('27. appends one Wallet compensation and preserves original entry', async () => {
    await request('REFUND', fixture.ownerToken).expect(201);
    await corrections.executeCorrection(await correctionId(), randomUUID());
    const state = await financialState();
    expect(state.walletEntries).toBe('2');
    expect(state.walletCompensations).toBe('1');
  });

  it('settles a scheduled purchase once per eligible midnight, caps it and refunds only its released points', async () => {
    const jobs = app.get(JobService);
    const timezone = 'Asia/Kuala_Lumpur';
    const start = Date.now() - 6 * 86_400_000;
    const day = (offset: number) =>
      new Date(start + offset * 86_400_000).toISOString().slice(0, 10);
    const midnight = (offset: number) =>
      new Date(`${day(offset)}T00:00:00+08:00`);
    const run = (offset: number) =>
      jobs.processDailyAccruals({
        marketId: fixture.marketId,
        localBusinessDate: day(offset),
        marketTimezone: timezone,
      });

    fixture = await createFixture({
      purchaseAt: new Date(midnight(0).getTime() + 3_600_000),
      capValue: '0.06',
    });
    const readSummary = await supportSaleSummary();
    const awaiting = await readSummary();
    expect(awaiting).toMatchObject({
      transactionNumber: fixture.transactionNumber,
      mcpDeducted: '10.0000000000',
      credited: { status: 'NOT_POSTED', amount: null },
      recovered: { status: 'NOT_RECOVERED', amount: null },
      refundStatus: 'NONE',
    });
    const [marketRule] = await database.db
      .select()
      .from(rewardRuleVersions)
      .where(eq(rewardRuleVersions.marketId, fixture.marketId));
    await database.db.insert(rewardRuleVersions).values([
      {
        name: 'First-day merchant rule',
        marketId: fixture.marketId,
        merchantBranchId: fixture.branchId,
        createdBy: marketRule!.createdBy,
        effectiveFrom: midnight(1),
        rewardRate: '0.025',
      },
      {
        name: 'Next-day merchant rule',
        marketId: fixture.marketId,
        merchantBranchId: fixture.branchId,
        createdBy: marketRule!.createdBy,
        effectiveFrom: midnight(2),
        rewardRate: '0.05',
      },
    ]);

    await confirmPurchase(
      fixture.marketId,
      fixture.ownerToken,
      fixture.qrToken,
      new Date(midnight(4).getTime() + 3_600_000),
    );

    const scheduler = app.get(JobSchedulerService);
    await scheduler.ensureQueueSchema();
    const staleData = {
      marketId: fixture.marketId,
      localBusinessDate: day(1),
      marketTimezone: timezone,
    };
    await database.pool.query(
      "INSERT INTO ipoint_jobs.job_queue(name, data, state) VALUES ('daily-reward-accrual',$1,'active')",
      [staleData],
    );
    await scheduler.enqueueDailyAccrualJobs();
    const queued = await database.pool.query(
      `SELECT data->>'localBusinessDate' AS date
       FROM ipoint_jobs.job_queue WHERE data->>'marketId' = $1 AND state = 'created'`,
      [fixture.marketId],
    );
    expect(queued.rows).toEqual(
      expect.arrayContaining([{ date: day(1) }, { date: day(5) }]),
    );

    expect(await run(0)).toMatchObject({ processedCount: 0, failedCount: 0 });
    expect(await run(2)).toMatchObject({ processedCount: 0, failedCount: 1 });
    const sameDay = await Promise.all([run(1), run(1)]);
    expect(
      sameDay.reduce((sum, result) => sum + result.processedCount, 0),
    ).toBe(1);
    expect(await financialState()).toMatchObject({
      rewardPlanStatus: 'ACTIVE',
    });
    expect(await run(2)).toMatchObject({ processedCount: 1, failedCount: 0 });
    expect(await run(3)).toMatchObject({ processedCount: 0, failedCount: 0 });
    const accruals = await database.pool.query(
      `SELECT a.market_local_date::text AS date,
      a.applied_rate, a.amount FROM reward_daily_accruals a
      JOIN reward_plans p ON p.id = a.reward_plan_id WHERE p.source_id = $1
      ORDER BY a.market_local_date`,
      [fixture.transactionId],
    );
    expect(accruals.rows).toEqual([
      { date: day(1), applied_rate: '0.0250000000', amount: '0.0250000000' },
      { date: day(2), applied_rate: '0.0500000000', amount: '0.0350000000' },
    ]);
    const balances = async () =>
      (
        await database.pool.query(
          `SELECT pending_balance,available_balance,reversed_balance
       FROM member_wallet_accounts WHERE market_id = $1`,
          [fixture.marketId],
        )
      ).rows[0];
    expect(await balances()).toMatchObject({
      pending_balance: '0.0500000000',
      available_balance: '0.0600000000',
    });
    expect(await financialState()).toMatchObject({
      rewardPlanStatus: 'CAPPED',
    });

    await request('REFUND', fixture.ownerToken).expect(201);
    expect(await readSummary()).toMatchObject({
      credited: { status: 'POSTED', amount: '0.0600000000' },
      recovered: { status: 'NOT_RECOVERED', amount: null },
      refundStatus: 'REQUESTED',
    });
    const id = await correctionId();
    const key = randomUUID();
    await corrections.executeCorrection(id, key);
    await corrections.executeCorrection(id, key);
    expect(await balances()).toEqual({
      pending_balance: '0.0500000000',
      available_balance: '0.0000000000',
      reversed_balance: '0.0600000000',
    });
    expect(await financialState()).toMatchObject({
      rewardPlanStatus: 'REVERSED',
      walletCompensations: '1',
    });
    const refunded = await readSummary();
    expect(refunded).toEqual({
      transactionNumber: fixture.transactionNumber,
      mcpDeducted: awaiting.mcpDeducted,
      credited: { status: 'POSTED', amount: '0.0600000000' },
      recovered: { status: 'RECOVERED', amount: '0.0600000000' },
      refundStatus: 'REFUNDED',
    });
    expect(await run(4)).toMatchObject({ processedCount: 0, failedCount: 0 });
  });

  it('D2 distinguishes refund before settlement and a confirmation with missing evidence', async () => {
    const readSummary = await supportSaleSummary();
    await request('REFUND', fixture.ownerToken).expect(201);
    await corrections.executeCorrection(await correctionId(), randomUUID());
    expect(await readSummary()).toMatchObject({
      credited: { status: 'NOT_POSTED', amount: null },
      recovered: { status: 'RECOVERED', amount: '0' },
      refundStatus: 'REFUNDED',
    });

    const [legacy] = await database.db
      .insert(auditLogs)
      .values({
        marketId: fixture.marketId,
        actorType: 'SYSTEM',
        entityType: 'transaction',
        entityId: fixture.transactionId,
        action: 'TRANSACTION_CONFIRMED',
        after: { transactionNumber: fixture.transactionNumber },
        result: 'SUCCESS',
      })
      .returning({ id: auditLogs.id });
    expect(await readSummary(legacy!.id)).toEqual({
      transactionNumber: null,
      mcpDeducted: null,
      credited: { status: 'UNAVAILABLE', amount: null },
      recovered: { status: 'UNAVAILABLE', amount: null },
      refundStatus: 'UNAVAILABLE',
    });
  });

  it('D2 reports the latest refund request after an earlier one was declined', async () => {
    const readSummary = await supportSaleSummary();
    const decline = async () => {
      await database.pool.query(
        "UPDATE correction_requests SET status = 'REJECTED', rejected_at = now() WHERE transaction_id = $1 AND status = 'REQUESTED'",
        [fixture.transactionId],
      );
      await setTransactionStatus('CONFIRMED');
    };
    await request('REFUND', fixture.ownerToken).expect(201);
    await decline();
    expect(await readSummary()).toMatchObject({ refundStatus: 'REJECTED' });
    await request('REFUND', fixture.ownerToken).expect(201);
    expect(await readSummary()).toMatchObject({ refundStatus: 'REQUESTED' });
    await decline();
    expect(await readSummary()).toMatchObject({ refundStatus: 'REJECTED' });
  });

  it('D2 reports a completed zero-credit settlement as zero without a refund', async () => {
    const localDate = (offset: number) =>
      new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const settlementDay = localDate(-2);
    fixture = await createFixture({
      purchaseAt: new Date(`${localDate(-3)}T01:00:00+08:00`),
    });
    const [base] = await database.db
      .select()
      .from(rewardRuleVersions)
      .where(eq(rewardRuleVersions.marketId, fixture.marketId));
    await database.db.insert(rewardRuleVersions).values({
      name: 'Synthetic zero-day branch reward',
      marketId: fixture.marketId,
      merchantBranchId: fixture.branchId,
      createdBy: base!.createdBy,
      effectiveFrom: new Date(`${settlementDay}T00:00:00+08:00`),
      rewardRate: '0',
    });
    await app.get(JobService).processDailyAccruals({
      marketId: fixture.marketId,
      localBusinessDate: settlementDay,
      marketTimezone: 'Asia/Kuala_Lumpur',
    });
    const readSummary = await supportSaleSummary();
    expect(await readSummary()).toMatchObject({
      credited: { status: 'POSTED', amount: '0' },
      refundStatus: 'NONE',
    });
  });

  async function supportSaleSummary() {
    const accountId = await insertAccount();
    const [support] = await database.db
      .insert(adminUsers)
      .values({
        accountId,
        displayName: 'Synthetic Support',
        status: 'ACTIVE',
      })
      .returning({ id: adminUsers.id });
    const [role] = await database.db
      .select({ id: roles.id })
      .from(roles)
      .where(eq(roles.code, 'SUPPORT_READONLY_AUDITOR'));
    await database.db
      .insert(roleAssignments)
      .values({ adminUserId: support!.id, roleId: role!.id });
    await database.db
      .insert(marketAccess)
      .values({ adminUserId: support!.id, marketId: fixture.marketId });
    const session = await auth.createAdminSession(accountId, support!.id, {
      ipAddress: '127.0.0.1',
      userAgent: 'vitest',
    });
    await database.db
      .update(sessions)
      .set({
        currentAdminMarketId: fixture.marketId,
        currentAdminMarketSelectedAt: new Date(),
        marketContextVersion: 1,
      })
      .where(eq(sessions.accountId, accountId));
    const [confirmation] = await database.db
      .select({ id: transactionAuditReferences.auditLogId })
      .from(transactionAuditReferences)
      .where(
        eq(transactionAuditReferences.transactionId, fixture.transactionId),
      );
    const baseUrl = `/api/v1/admin/audit-ops/markets/${fixture.marketId}/entries`;
    await supertest(server)
      .get(`${baseUrl}/${confirmation!.id}`)
      .set('authorization', `Bearer ${session.accessToken}`)
      .expect(200);
    return async (entryId = confirmation!.id) => {
      const response = await supertest(server)
        .get(`${baseUrl}/${entryId}/transaction`)
        .set('authorization', `Bearer ${session.accessToken}`)
        .expect('cache-control', 'private, no-store')
        .expect(200);
      return response.body as AuditTransactionSummary;
    };
  }

  it('28. leaves transaction, package, fee and reward snapshots unchanged', async () => {
    const before = await immutableSnapshot();
    await recordHistoricalReversal(database.pool, fixture.transactionNumber);
    await corrections.executeCorrection(await correctionId(), randomUUID());
    const after = await immutableSnapshot();
    expect(after).toEqual(before);
  });

  it('29. records request and execution audit trail', async () => {
    await request('REFUND', fixture.ownerToken).expect(201);
    await corrections.executeCorrection(await correctionId(), randomUUID());
    const result = await database.pool.query<{ action: string }>(
      `SELECT action FROM audit_logs
       WHERE entity_type = 'transaction_correction'
         AND action IN ('TRANSACTION_REFUND_REQUESTED', 'TRANSACTION_REFUNDED')
       ORDER BY occurred_at`,
    );
    expect(result.rows.map((row) => row.action)).toEqual(
      expect.arrayContaining([
        'TRANSACTION_REFUND_REQUESTED',
        'TRANSACTION_REFUNDED',
      ]),
    );
  });

  it('30. rolls back the whole execution chain on failure', async () => {
    await request('REFUND', fixture.ownerToken).expect(201);
    await database.pool.query(
      `UPDATE reward_sources SET consumed = false WHERE source_id = $1`,
      [fixture.transactionId],
    );
    await expect(
      corrections.executeCorrection(await correctionId(), randomUUID()),
    ).rejects.toBeInstanceOf(Error);
    const state = await financialState();
    expect(state.mcpCompensations).toBe('0');
    expect(state.walletCompensations).toBe('0');
    expect(state.transactionStatus).toBe('REFUND_REQUESTED');
  });

  it('31. replays repeated execution with the same key', async () => {
    await recordHistoricalReversal(database.pool, fixture.transactionNumber);
    const id = await correctionId();
    const key = randomUUID();
    const first = await corrections.executeCorrection(id, key);
    const replay = await corrections.executeCorrection(id, key);
    expect(replay).toEqual(first);
    expect((await financialState()).mcpCompensations).toBe('1');
  });

  it('32. executes a concurrent correction exactly once', async () => {
    await request('REFUND', fixture.ownerToken).expect(201);
    const id = await correctionId();
    const key = randomUUID();
    const results = await Promise.all([
      corrections.executeCorrection(id, key),
      corrections.executeCorrection(id, key),
    ]);
    expect(results[0]).toEqual(results[1]);
    expect((await financialState()).mcpCompensations).toBe('1');
  });

  it('33. preserves the P4-S1-S5 confirmation chain', async () => {
    const state = await financialState();
    expect(state.transactionStatus).toBe('CONFIRMED');
    expect(state.mcpDebits).toBe('1');
    expect(state.rewardLinks).toBe('1');
  });

  it('34. preserves Phase 3 reward and wallet ledger invariants', async () => {
    const state = await financialState();
    expect(state.rewardConsumed).toBe(true);
    expect(state.rewardPlanStatus).toBe('SCHEDULED');
    expect(state.walletEntries).toBe('1');
  });

  it('35. applies migration/checksum schema without drift-visible omissions', async () => {
    const result = await database.pool.query<{
      requestTable: string | null;
      executionTable: string | null;
      migration: string | null;
    }>(
      `SELECT
        to_regclass('correction_requests')::text AS "requestTable",
        to_regclass('correction_executions')::text AS "executionTable",
        (SELECT filename FROM database_migrations
          WHERE filename = '0017_phase_4_s6_correction_requests.sql') AS migration`,
    );
    expect(result.rows[0]).toEqual({
      requestTable: 'correction_requests',
      executionTable: 'correction_executions',
      migration: '0017_phase_4_s6_correction_requests.sql',
    });
  });

  async function createFixture(
    options: { purchaseAt?: Date; capValue?: string } = {},
  ): Promise<Fixture> {
    const marketId = await insertMarket();
    const adminAccountId = await insertAccount();
    const adminRows = await database.db
      .insert(adminUsers)
      .values({
        accountId: adminAccountId,
        displayName: 'Correction Rule Admin',
        status: 'ACTIVE',
      })
      .returning({ id: adminUsers.id });
    const ownerAccountId = await insertAccount();
    const merchantAdminAccountId = await insertAccount();
    const cashierAccountId = await insertAccount();
    const outsiderAccountId = await insertAccount();
    const memberAccountId = await insertAccount();
    for (const accountId of [
      ownerAccountId,
      merchantAdminAccountId,
      cashierAccountId,
      outsiderAccountId,
      memberAccountId,
    ]) {
      await auth.setPassword(accountId, password);
    }

    const groupRows = await database.db
      .insert(merchantGroups)
      .values({
        accountId: ownerAccountId,
        marketId,
        name: 'Correction Merchant Group',
      })
      .returning({ id: merchantGroups.id });
    const groupId = groupRows[0]?.id ?? '';
    await database.db.insert(merchantAccountAccess).values([
      {
        accountId: ownerAccountId,
        merchantGroupId: groupId,
        accessType: 'PRIMARY_OWNER',
      },
      {
        accountId: merchantAdminAccountId,
        merchantGroupId: groupId,
        accessType: 'ADMIN',
      },
      {
        accountId: cashierAccountId,
        merchantGroupId: groupId,
        accessType: 'CASHIER',
      },
    ]);
    const branchRows = await database.db
      .insert(merchantBranches)
      .values({
        merchantGroupId: groupId,
        merchantId: `OF${randomUUID().replaceAll('-', '').slice(0, 12)}`,
        marketId,
        name: 'Correction Merchant',
        status: 'ACTIVE',
      })
      .returning({ id: merchantBranches.id });
    const branchId = branchRows[0]?.id ?? '';
    await database.db.insert(mcpAccounts).values({
      merchantBranchId: branchId,
      marketId,
      availableBalance: '500',
      totalBalance: '500',
      status: 'ACTIVE',
    });
    await insertPackage(branchId, marketId, options.purchaseAt);

    const memberRows = await database.db
      .insert(members)
      .values({
        accountId: memberAccountId,
        publicMemberId: `MEM${randomUUID().replaceAll('-', '').slice(0, 12)}`,
        referralCode: randomUUID().replaceAll('-', '').slice(0, 10),
        status: 'ACTIVE',
        kycLevel: 'LEVEL_1',
      })
      .returning({ id: members.id });
    const memberId = memberRows[0]?.id ?? '';
    await database.db.insert(memberProfiles).values({
      memberId,
      displayName: 'Correction Member',
    });
    const qrToken = `qr-${randomUUID()}`;
    await database.db.insert(memberQrIdentities).values({
      memberId,
      publicQrId: `qr-public-${randomUUID()}`,
      tokenHash: createHash('sha256').update(qrToken).digest('hex'),
      status: 'ACTIVE',
      expiresAt: new Date(Date.now() + 5 * 60 * 1000),
    });
    const rewardRule = {
      name: 'Correction Reward Rule',
      effectiveFrom: new Date(
        (options.purchaseAt?.getTime() ?? Date.now()) - 60_000,
      ),
      rewardRate: '0.05',
      capType: 'FLAT' as const,
      capValue: options.capValue ?? '1000',
      minimumReward: '0',
      marketId,
      createdBy: adminRows[0]?.id ?? '',
    };
    // The market rule supplies the cap; the store has its own rate.
    await database.db.insert(rewardRuleVersions).values([
      rewardRule,
      {
        ...rewardRule,
        name: 'Correction Store Rate',
        merchantBranchId: branchId,
        capType: 'NONE',
        capValue: '0',
      },
    ]);

    const tokens = await Promise.all(
      [
        ownerAccountId,
        merchantAdminAccountId,
        cashierAccountId,
        outsiderAccountId,
        memberAccountId,
      ].map(async (accountId) => {
        return (await auth.login(await accountEmail(accountId), password))
          .accessToken;
      }),
    );
    const transactionNumber = await confirmPurchase(
      marketId,
      tokens[0] ?? '',
      qrToken,
      options.purchaseAt,
    );
    const transactionResult = await database.pool.query<{ id: string }>(
      'SELECT id FROM transactions WHERE transaction_number = $1::bigint',
      [transactionNumber],
    );
    return {
      marketId,
      branchId,
      groupId,
      ownerToken: tokens[0] ?? '',
      adminToken: tokens[1] ?? '',
      cashierToken: tokens[2] ?? '',
      outsiderToken: tokens[3] ?? '',
      memberToken: tokens[4] ?? '',
      qrToken,
      transactionId: transactionResult.rows[0]?.id ?? '',
      transactionNumber,
    };
  }

  async function confirmPurchase(
    marketId: string,
    token: string,
    qrToken: string,
    purchaseAt?: Date,
  ): Promise<string> {
    if (purchaseAt)
      vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(purchaseAt);
    try {
      const preview = await supertest(server)
        .post('/api/v1/merchant/transactions/preview')
        .set('authorization', `Bearer ${token}`)
        .set('idempotency-key', randomUUID())
        .set('x-market-id', marketId)
        .send({ amount: '100.00', memberQrToken: qrToken, marketId })
        .expect(201);
      const confirmation = await supertest(server)
        .post(
          `/api/v1/merchant/transactions/${String(
            (preview.body as Record<string, unknown>)['previewSessionId'],
          )}/confirm`,
        )
        .set('authorization', `Bearer ${token}`)
        .set('idempotency-key', randomUUID())
        .send({})
        .expect(201);
      return String(
        (confirmation.body as Record<string, unknown>)['transactionNumber'],
      );
    } finally {
      if (purchaseAt) vi.useRealTimers();
    }
  }

  async function insertMarket(): Promise<string> {
    const code =
      `C${randomUUID().replaceAll('-', '').slice(0, 7)}`.toUpperCase();
    const rows = await database.db
      .insert(markets)
      .values({
        code,
        name: `${code} Correction Market`,
        status: 'ACTIVE',
        currencyCode: 'MYR',
        timezone: 'Asia/Kuala_Lumpur',
        defaultLocale: 'en-MY',
      })
      .returning({ id: markets.id });
    const marketId = rows[0]?.id ?? '';
    await database.db.insert(marketTransactionSettings).values({
      marketId,
      currencyCode: 'MYR',
      currencyScale: 2,
      minimumTransactionAmount: '1',
      maximumTransactionAmount: '10000',
    });
    return marketId;
  }

  async function insertAccount(): Promise<string> {
    const rows = await database.db
      .insert(accounts)
      .values({
        publicId: `acct_${randomUUID()}`,
        email: `${randomUUID()}@example.com`,
        accountCountry: 'MY',
        status: 'ACTIVE',
      })
      .returning({ id: accounts.id });
    return rows[0]?.id ?? '';
  }

  async function accountEmail(accountId: string): Promise<string> {
    const rows = await database.db
      .select({ email: accounts.email })
      .from(accounts)
      .where(eq(accounts.id, accountId));
    return rows[0]?.email ?? '';
  }

  async function insertPackage(
    branchId: string,
    marketId: string,
    purchaseAt?: Date,
  ): Promise<void> {
    const profileRows = await database.db
      .insert(serviceFeeProfiles)
      .values({
        code: `PKG_${randomUUID().replaceAll('-', '').slice(0, 12)}`,
        name: 'Correction Package',
        marketId,
      })
      .returning({ id: serviceFeeProfiles.id });
    const versionRows = await database.db
      .insert(serviceFeeVersions)
      .values({
        serviceFeeProfileId: profileRows[0]?.id ?? '',
        rate: '10',
        effectiveFrom: new Date((purchaseAt?.getTime() ?? Date.now()) - 60_000),
        status: 'ACTIVE',
        marketId,
      })
      .returning({ id: serviceFeeVersions.id });
    await database.db.insert(merchantPackageAssignments).values({
      merchantBranchId: branchId,
      serviceFeeVersionId: versionRows[0]?.id ?? '',
      status: 'ACTIVE',
      isDefault: true,
    });
  }

  function request(
    type: 'REVERSAL' | 'REFUND',
    token: string,
    body: Record<string, unknown> = { reasonCode: 'CUSTOMER_REQUEST' },
    key: string = randomUUID(),
  ) {
    const suffix =
      type === 'REVERSAL' ? 'reversal-requests' : 'refund-requests';
    return supertest(server)
      .post(
        `/api/v1/merchant/transactions/${fixture.transactionNumber}/${suffix}`,
      )
      .set('authorization', `Bearer ${token}`)
      .set('idempotency-key', key)
      .send(body);
  }

  function read(type: 'REVERSAL' | 'REFUND', token: string) {
    const suffix = type === 'REVERSAL' ? 'reversal-request' : 'refund-request';
    return supertest(server)
      .get(
        `/api/v1/merchant/transactions/${fixture.transactionNumber}/${suffix}`,
      )
      .set('authorization', `Bearer ${token}`);
  }

  async function correctionId(): Promise<string> {
    const result = await database.pool.query<{ id: string }>(
      'SELECT id FROM correction_requests WHERE transaction_id = $1',
      [fixture.transactionId],
    );
    return result.rows[0]?.id ?? '';
  }

  async function correctionCount(): Promise<number> {
    const result = await database.pool.query<{ count: string }>(
      'SELECT count(*) FROM correction_requests WHERE transaction_id = $1',
      [fixture.transactionId],
    );
    return Number(result.rows[0]?.count ?? '0');
  }

  async function setTransactionStatus(
    status: 'CONFIRMED' | 'REVERSAL_REQUESTED',
  ): Promise<void> {
    await database.pool.query(
      'UPDATE transactions SET status = $1 WHERE id = $2',
      [status, fixture.transactionId],
    );
  }

  async function financialState() {
    const result = await database.pool.query<{
      transactionStatus: string;
      mcpBalance: string;
      mcpDebits: string;
      mcpCompensations: string;
      rewardLinks: string;
      rewardConsumed: boolean;
      rewardPlanStatus: string;
      walletEntries: string;
      walletCompensations: string;
    }>(
      `SELECT
        transaction.status::text AS "transactionStatus",
        mcp_account.available_balance AS "mcpBalance",
        (SELECT count(*) FROM transaction_mcp_debits
          WHERE transaction_id = transaction.id) AS "mcpDebits",
        (SELECT count(*) FROM mcp_ledger_entries
          WHERE source_type = 'TRANSACTION_CORRECTION'
            AND source_id IN (
              SELECT id::text FROM correction_requests
              WHERE transaction_id = transaction.id
            )) AS "mcpCompensations",
        (SELECT count(*) FROM transaction_reward_links
          WHERE transaction_id = transaction.id) AS "rewardLinks",
        reward_source.consumed AS "rewardConsumed",
        reward_plan.status::text AS "rewardPlanStatus",
        (SELECT count(*) FROM member_wallet_entries
          WHERE (reference_type = 'TRANSACTION' AND reference_id = transaction.id::text)
             OR (reference_type = 'TRANSACTION_CORRECTION' AND reference_id IN (
               SELECT id::text FROM correction_requests
               WHERE transaction_id = transaction.id
             ))) AS "walletEntries",
        (SELECT count(*) FROM member_wallet_entries
          WHERE reference_type = 'TRANSACTION_CORRECTION'
            AND reference_id IN (
              SELECT id::text FROM correction_requests
              WHERE transaction_id = transaction.id
            )) AS "walletCompensations"
       FROM transactions transaction
       JOIN mcp_accounts mcp_account
         ON mcp_account.merchant_branch_id = transaction.merchant_branch_id
       JOIN transaction_reward_links reward_link
         ON reward_link.transaction_id = transaction.id
       JOIN reward_sources reward_source
         ON reward_source.id = reward_link.reward_source_id
       JOIN reward_plans reward_plan
         ON reward_plan.id = reward_link.reward_plan_id
       WHERE transaction.id = $1`,
      [fixture.transactionId],
    );
    return result.rows[0]!;
  }

  async function immutableSnapshot() {
    const result = await database.pool.query<{
      transaction: unknown;
      fee: unknown;
      rewardSource: unknown;
      rewardPlanSnapshot: unknown;
    }>(
      `SELECT
        to_jsonb(transaction) - 'status' AS transaction,
        to_jsonb(fee) AS fee,
        to_jsonb(reward_source) - 'consumed' AS "rewardSource",
        reward_plan.snapshot AS "rewardPlanSnapshot"
       FROM transactions transaction
       JOIN transaction_service_fees fee ON fee.transaction_id = transaction.id
       JOIN transaction_reward_links reward_link
         ON reward_link.transaction_id = transaction.id
       JOIN reward_sources reward_source
         ON reward_source.id = reward_link.reward_source_id
       JOIN reward_plans reward_plan
         ON reward_plan.id = reward_link.reward_plan_id
       WHERE transaction.id = $1`,
      [fixture.transactionId],
    );
    return result.rows[0]!;
  }

  function expectCode(body: unknown, code: string): void {
    expect(body).toMatchObject({ error: { code } });
  }
});
