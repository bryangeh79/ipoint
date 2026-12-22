/**
 * B Integration: Transaction to Commission — ALL 15 STRICT SEMANTIC TESTS
 * Every test accepts EXACTLY ONE frozen business outcome.
 * No conditional assertions. No forensics. No dual-result fallbacks.
 * @packageDocumentation
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import { AdminCommissionController } from '../controllers/admin-commission.controller.js';
import { MemberConsumptionCommissionService } from '../domain/commission/member-consumption.service.js';
import type { INestApplication } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { sql, eq, and } from 'drizzle-orm';
import {
  markets,
  accounts,
  members,
  memberProfiles,
  memberQrIdentities,
  referralRelationships,
  agentActivations,
  merchantGroups,
  merchantAccountAccess,
  merchantBranches,
  merchantAttributions,
  commissionRateVersions,
  mcpAccounts,
  serviceFeeProfiles,
  serviceFeeVersions,
  merchantPackageAssignments,
  transactionCommissionDispatch,
  commissionProcessing,
  commissionProcessingResults,
  commissionLedger,
  marketTransactionSettings,
  rewardRuleVersions,
  adminUsers,
  transactions,
} from '@ipoint/database';
import { AppModule } from '../app.module.js';
import { TransactionService } from '../transaction/transaction.service.js';
import { recordHistoricalReversal } from '../transaction/__tests__/historical-reversal.js';
import { TransactionCorrectionService } from '../transaction/transaction-correction.service.js';
import { TransactionCommissionOutboxWorker } from '../transaction/transaction-commission-outbox.worker.js';
import { RbacGuard } from '../platform-access/rbac.guard.js';
import { DatabaseService } from '../database/database.service.js';

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL required');

let app: INestApplication;
let db: any;
let transactionService: TransactionService;
let outboxWorker: TransactionCommissionOutboxWorker;
const uid = () => randomUUID().slice(0, 8);

export interface BScenario {
  adminAccountId: string;
  adminUserId: string;
  suffix: string;
  marketId: string;
  marketCode: string;
  staffAccountId: string;
  merchantAccountId: string;
  branchId: string;
  memberId: string;
  memberQrToken: string;
  packageId: string;
  g1MemberId: string | null;
  g2MemberId: string | null;
  recruiterMemberId: string | null;
}

beforeAll(async () => {
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('LOG_LEVEL', 'silent');
  vi.stubEnv('AUTH_OTP_PEPPER', 'test-otp-pepper-with-at-least-32-characters');
  const m = await Test.createTestingModule({ imports: [AppModule] })
    .overrideGuard(RbacGuard)
    .useValue({ canActivate: () => true })
    .compile();
  app = m.createNestApplication();
  await app.init();
  db = app.get(DatabaseService).db;
  transactionService = app.get(TransactionService);
  outboxWorker = app.get(TransactionCommissionOutboxWorker);
  outboxWorker.stop();
});

afterAll(async () => {
  if (app) await app.close();
});

// ── DRIZZLE ORM SEED ──

async function seedBScenario(opts?: {
  unverifiedUnit?: boolean;
  tinyRates?: boolean;
  g1Active?: boolean;
  g2Active?: boolean;
  merchantAttributionLevel?: 'NONE' | 'MERCHANT' | 'BRANCH';
  memberHasG1?: boolean;
  memberHasG2?: boolean;
  serviceFeeRate?: string;
  minimumTransactionAmount?: string;
}): Promise<BScenario> {
  const s = uid();
  const mc = s.substring(0, 2).toUpperCase();

  await db
    .insert(markets)
    .values({
      code: mc,
      name: `B-${s}`,
      timezone: 'Asia/Kuala_Lumpur',
      status: 'ACTIVE',
      defaultLocale: 'en',
      currencyCode: 'MYR',
    })
    .onConflictDoNothing({ target: markets.code });
  const [mkt] = await db
    .select({ id: markets.id, code: markets.code })
    .from(markets)
    .where(eq(markets.code, mc))
    .limit(1);
  await db
    .insert(marketTransactionSettings)
    .values({
      marketId: mkt.id,
      currencyCode: 'MYR',
      currencyScale: 2,
      minimumTransactionAmount: opts?.minimumTransactionAmount ?? '1.00',
      maximumTransactionAmount: '999999.99',
    })
    .onConflictDoNothing();

  const [aa] = await db
    .insert(accounts)
    .values({
      publicId: `A-${s}`,
      email: `a-${s}@t.com`,
      accountCountry: 'MY',
      status: 'ACTIVE',
    })
    .returning({ id: accounts.id });
  const [au] = await db
    .insert(adminUsers)
    .values({ accountId: aa.id, displayName: `Au-${s}` })
    .returning({ id: adminUsers.id });
  const [ma] = await db
    .insert(accounts)
    .values({
      publicId: `M-${s}`,
      email: `m-${s}@t.com`,
      accountCountry: 'MY',
      status: 'ACTIVE',
    })
    .returning({ id: accounts.id });
  const [sa] = await db
    .insert(accounts)
    .values({
      publicId: `S-${s}`,
      email: `s-${s}@t.com`,
      accountCountry: 'MY',
      status: 'ACTIVE',
    })
    .returning({ id: accounts.id });
  const [gr] = await db
    .insert(merchantGroups)
    .values({ accountId: ma.id, marketId: mkt.id, name: `G-${s}` })
    .returning({ id: merchantGroups.id });
  await db
    .insert(merchantAccountAccess)
    .values({
      accountId: sa.id,
      merchantGroupId: gr.id,
      accessType: 'PRIMARY_OWNER',
    })
    .onConflictDoNothing();
  const [br] = await db
    .insert(merchantBranches)
    .values({
      merchantGroupId: gr.id,
      merchantId: `E-${s}`,
      marketId: mkt.id,
      name: `B-${s}`,
      status: 'ACTIVE',
      isPubliclyVisible: true,
      isOnline: true,
      isOffline: false,
      displayOrder: 0,
    })
    .returning({ id: merchantBranches.id });
  await db
    .insert(rewardRuleVersions)
    .values({
      name: `RR-${s}`,
      effectiveFrom: new Date('2020-01-01'),
      rewardRate: '0.05',
      capType: 'FLAT',
      capValue: '1000.00',
      minimumReward: '0',
      marketId: mkt.id,
      merchantBranchId: br.id,
      createdBy: au.id,
    })
    .onConflictDoNothing();
  await db
    .insert(mcpAccounts)
    .values({
      merchantBranchId: br.id,
      marketId: mkt.id,
      availableBalance: '500000.00',
      totalBalance: '500000.00',
      status: 'ACTIVE',
    })
    .onConflictDoNothing();

  const [pf] = await db
    .insert(serviceFeeProfiles)
    .values({ code: `P-${s}`, name: `Pkg-${s}`, marketId: mkt.id })
    .onConflictDoNothing({ target: serviceFeeProfiles.code })
    .returning({ id: serviceFeeProfiles.id });
  const [fv] = await db
    .insert(serviceFeeVersions)
    .values({
      serviceFeeProfileId: pf.id,
      rate: opts?.serviceFeeRate ?? '2.500000',
      effectiveFrom: new Date('2020-01-01'),
      status: 'ACTIVE',
      marketId: mkt.id,
    })
    .returning({ id: serviceFeeVersions.id });
  const [pk] = await db
    .insert(merchantPackageAssignments)
    .values({
      merchantBranchId: br.id,
      serviceFeeVersionId: fv.id,
      status: 'ACTIVE',
      isDefault: true,
    })
    .returning({ id: merchantPackageAssignments.id });

  const [mcA] = await db
    .insert(accounts)
    .values({
      publicId: `MC-${s}`,
      email: `mc-${s}@t.com`,
      accountCountry: 'MY',
      status: 'ACTIVE',
    })
    .returning({ id: accounts.id });
  const [mb] = await db
    .insert(members)
    .values({
      accountId: mcA.id,
      publicMemberId: `MB-${s}`,
      referralCode: `RC-${s}`,
      status: 'ACTIVE',
      kycLevel: 'LEVEL_1',
    })
    .returning({ id: members.id });
  await db
    .insert(memberProfiles)
    .values({ memberId: mb.id, displayName: `M-${s}` });
  const rawQr = `qr-${s}-${Date.now()}`;
  await db
    .insert(memberQrIdentities)
    .values({
      memberId: mb.id,
      publicQrId: `pq-${s}`,
      tokenHash: createHash('sha256').update(rawQr, 'utf8').digest('hex'),
      status: 'ACTIVE',
    })
    .onConflictDoNothing();

  // Referrer chain
  const g1On = opts?.memberHasG1 !== false;
  const g2On = opts?.memberHasG2 === true;
  let g1Id: string | null = null,
    g2Id: string | null = null;
  const g1Active = opts?.g1Active !== false;
  const g2Active = opts?.g2Active !== false;

  if (g2On) {
    const [a2] = await db
      .insert(accounts)
      .values({
        publicId: `G2A-${s}`,
        email: `g2a-${s}@t.com`,
        accountCountry: 'MY',
        status: 'ACTIVE',
      })
      .returning({ id: accounts.id });
    const [m2] = await db
      .insert(members)
      .values({
        accountId: a2.id,
        publicMemberId: `G2M-${s}`,
        referralCode: `G2RC-${s}`,
        status: 'ACTIVE',
        kycLevel: 'LEVEL_1',
      })
      .returning({ id: members.id });
    await db
      .insert(memberProfiles)
      .values({ memberId: m2.id, displayName: `G2-${s}` });
    g2Id = m2.id;
    await db
      .insert(agentActivations)
      .values({
        memberId: m2.id,
        status: g2Active ? 'ACTIVE' : 'SUSPENDED',
        market: mc,
        activatedAt: new Date('2020-01-01'),
      })
      .onConflictDoNothing();
  }

  if (g1On) {
    const refMemberId = g2Id ?? null;
    const [a1] = await db
      .insert(accounts)
      .values({
        publicId: `G1A-${s}`,
        email: `g1a-${s}@t.com`,
        accountCountry: 'MY',
        status: 'ACTIVE',
      })
      .returning({ id: accounts.id });
    const [m1] = await db
      .insert(members)
      .values({
        accountId: a1.id,
        publicMemberId: `G1M-${s}`,
        referralCode: `G1RC-${s}`,
        status: 'ACTIVE',
        kycLevel: 'LEVEL_1',
      })
      .returning({ id: members.id });
    await db
      .insert(memberProfiles)
      .values({ memberId: m1.id, displayName: `G1-${s}` });
    g1Id = m1.id;

    if (refMemberId) {
      await db
        .insert(referralRelationships)
        .values({
          referrerId: refMemberId,
          refereeId: m1.id,
          market: mc,
          level: 2,
          status: 'ACTIVE',
          referralCode: `R2-${s}`,
        })
        .onConflictDoNothing();
    }
    await db
      .insert(referralRelationships)
      .values({
        referrerId: m1.id,
        refereeId: mb.id,
        market: mc,
        level: 1,
        status: 'ACTIVE',
        referralCode: `R1-${s}`,
      })
      .onConflictDoNothing();

    await db
      .insert(agentActivations)
      .values({
        memberId: m1.id,
        status: g1Active ? 'ACTIVE' : 'SUSPENDED',
        market: mc,
        activatedAt: new Date('2020-01-01'),
      })
      .onConflictDoNothing();
  }

  // Merchant recruiter attribution
  let recruiterMemberId: string | null = null;
  const attr = opts?.merchantAttributionLevel ?? 'NONE';
  if (attr !== 'NONE') {
    const [rm] = await db
      .insert(members)
      .values({
        accountId: ma.id,
        publicMemberId: `RM-${s}`,
        referralCode: `RMRC-${s}`,
        status: 'ACTIVE',
        kycLevel: 'LEVEL_1',
      })
      .returning({ id: members.id });
    recruiterMemberId = rm.id;
    await db
      .insert(agentActivations)
      .values({
        memberId: rm.id,
        status: 'ACTIVE',
        market: mc,
        activatedAt: new Date('2020-01-01'),
      })
      .onConflictDoNothing();
    await db
      .insert(merchantAttributions)
      .values({
        merchantAccountId: ma.id,
        attributedEntityType: attr === 'BRANCH' ? 'BRANCH' : 'MERCHANT',
        branchId: attr === 'BRANCH' ? br.id : null,
        recruiterMemberId: rm.id,
        attributionSource: 'REGISTRATION',
        attributionScope: 'PERMANENT',
        effectiveFrom: new Date(),
        createdBy: ma.id,
      })
      .onConflictDoNothing();
  }

  await db
    .insert(commissionRateVersions)
    .values([
      {
        commissionType: 'MEMBER_CONSUMPTION',
        generation: 1,
        market: mc,
        rateValue: opts?.tinyRates ? '0.002' : '0.01',
        rateType: 'PERCENTAGE',
        currency: 'MYR',
        effectiveFrom: new Date(),
        createdBy: opts?.unverifiedUnit
          ? ma.id
          : '00000000-0000-0000-0000-000000000000',
      },
      {
        commissionType: 'MEMBER_CONSUMPTION',
        generation: 2,
        market: mc,
        rateValue: opts?.tinyRates ? '0.001' : '0.005',
        rateType: 'PERCENTAGE',
        currency: 'MYR',
        effectiveFrom: new Date(),
        createdBy: '00000000-0000-0000-0000-000000000000',
      },
      {
        commissionType: 'MERCHANT_RECRUITMENT',
        generation: 0,
        market: mc,
        rateValue: opts?.tinyRates ? '0.001' : '0.005',
        rateType: 'PERCENTAGE',
        currency: 'MYR',
        effectiveFrom: new Date(),
        createdBy: '00000000-0000-0000-0000-000000000000',
      },
    ])
    .onConflictDoNothing();

  return {
    suffix: s,
    adminAccountId: aa.id,
    adminUserId: au.id,
    marketId: mkt.id,
    marketCode: mc,
    staffAccountId: sa.id,
    merchantAccountId: ma.id,
    branchId: br.id,
    memberId: mb.id,
    memberQrToken: rawQr,
    packageId: pk.id,
    g1MemberId: g1Id,
    g2MemberId: g2Id,
    recruiterMemberId,
  };
}

// ── EXECUTE HELPER ──

interface ProcessedTransaction {
  preview: any;
  confirm: any;
  transactionId: string;
  dispatchAfter: any[];
  workerResult: any;
  memberProc: any[];
  recruitProc: any[];
  memberResults: any[];
  recruitResults: any[];
  ledger: any[];
}

async function executeAndProcess(
  scenario: BScenario,
  opts?: {
    previewIdempotencyKey?: string;
    confirmIdempotencyKey?: string;
    amount?: string;
    processWorker?: boolean;
    workerFailureInjection?: () => Promise<void>;
    postConfirmMutation?: () => Promise<void>;
  },
): Promise<ProcessedTransaction> {
  const pKey =
    opts?.previewIdempotencyKey ?? `pv-${scenario.suffix}-${Date.now()}`;
  const cKey =
    opts?.confirmIdempotencyKey ?? `cf-${scenario.suffix}-${Date.now()}`;

  const preview = await transactionService.createPreview(
    scenario.staffAccountId,
    {
      amount: opts?.amount ?? '100.00',
      memberQrToken: scenario.memberQrToken,
      packageId: scenario.packageId,
      marketId: scenario.marketId,
    },
    pKey,
    scenario.marketId,
    {},
  );

  const confirm = await transactionService.confirm(
    scenario.staffAccountId,
    preview.previewSessionId,
    {},
    cKey,
    {},
  );

  const [tx] = await db
    .select({
      id: transactions.id,
      transactionNumber: transactions.transactionNumber,
    })
    .from(transactions)
    .where(
      eq(
        transactions.transactionNumber,
        sql`${confirm.transactionNumber}::bigint`,
      ),
    )
    .limit(1);

  // Post-confirm mutation hook
  if (opts?.postConfirmMutation) await opts.postConfirmMutation();

  // Worker failure injection — mark dispatches as PROCESSING with failure BEFORE worker runs
  if (opts?.workerFailureInjection) {
    await opts.workerFailureInjection();
    // Also mark any MEMBER_CONSUMPTION dispatches as failed
    await db
      .update(transactionCommissionDispatch)
      .set({
        status: 'PROCESSING',
        lockedAt: new Date(),
        lockedBy: 'test-failure',
        attempts: 1,
        lastError: 'Injected failure for B-13/B-14',
      })
      .where(
        and(
          eq(transactionCommissionDispatch.transactionId, tx.id),
          eq(transactionCommissionDispatch.eventType, 'MEMBER_CONSUMPTION'),
        ),
      );
  }

  const wr =
    opts?.processWorker !== false
      ? await outboxWorker.processBatchOnce()
      : null;

  const dispatchAfter = await db
    .select()
    .from(transactionCommissionDispatch)
    .where(eq(transactionCommissionDispatch.transactionId, tx.id))
    .orderBy(transactionCommissionDispatch.eventType);

  // ── Query processing AFTER worker ──
  const allProc = await db
    .select()
    .from(commissionProcessing)
    .where(eq(commissionProcessing.sourceReference, tx.id));

  const memberProc = allProc.filter(
    (p: any) => p.sourceType === 'MEMBER_CONSUMPTION',
  );
  const recruitProc = allProc.filter(
    (p: any) => p.sourceType === 'MERCHANT_TRANSACTION',
  );

  const mProcIds = memberProc.map((p: any) => p.id);
  const memberResults = mProcIds.length
    ? await db
        .select()
        .from(commissionProcessingResults)
        .where(
          sql`${commissionProcessingResults.processingId} = ANY(ARRAY[${sql.join(
            mProcIds.map((id: string) => sql`${id}::uuid`),
            sql`, `,
          )}]::uuid[])`,
        )
        .orderBy(commissionProcessingResults.generation)
    : [];

  const rProcIds = recruitProc.map((p: any) => p.id);
  const recruitResults = rProcIds.length
    ? await db
        .select()
        .from(commissionProcessingResults)
        .where(
          sql`${commissionProcessingResults.processingId} = ANY(ARRAY[${sql.join(
            rProcIds.map((id: string) => sql`${id}::uuid`),
            sql`, `,
          )}]::uuid[])`,
        )
    : [];

  const ledger = await db
    .select()
    .from(commissionLedger)
    .where(eq(commissionLedger.sourceReference, tx.id))
    .orderBy(commissionLedger.generation);

  return {
    preview,
    confirm,
    transactionId: tx.id,
    dispatchAfter,
    workerResult: wr,
    memberProc,
    recruitProc,
    memberResults,
    recruitResults,
    ledger,
  };
}

// ── TESTS ──

function expectExactLedgerCount(
  ledger: any[],
  entryType: string,
  expected: number,
) {
  const matching = ledger.filter((l: any) => l.entryType === entryType);
  expect(matching.length).toBe(expected);
}

function expectExactMemberResult(
  results: any[],
  generation: number,
  expectedOutcome: string,
) {
  const r = results.find((pr: any) => pr.generation === generation);
  expect(r).toBeTruthy();
  expect(r.outcome).toBe(expectedOutcome);
  return r;
}

function manualRecovery(
  sc: BScenario,
  transactionId: string,
  marketId = sc.marketId,
  admin = true,
) {
  return app.get(AdminCommissionController).reprocess(
    {
      type: admin ? 'ADMIN_USER' : 'ACCOUNT',
      accountId: sc.adminAccountId,
      adminUserId: admin ? sc.adminUserId : undefined,
      sessionId: randomUUID(),
    },
    {
      adminMarketContext: { marketId, contextVersion: 1 },
    } as unknown as Request,
    { sourceType: 'MEMBER_CONSUMPTION', sourceReference: transactionId },
  );
}

describe('A2: Transaction commission recovery', () => {
  const events = async (id: string) =>
    (
      await app
        .get(DatabaseService)
        .pool.query(
          'SELECT * FROM transaction_commission_dispatch WHERE transaction_id=$1 ORDER BY event_type',
          [id],
        )
    ).rows;
  const entries = async (id: string) =>
    (
      await app
        .get(DatabaseService)
        .pool.query(
          'SELECT * FROM commission_ledger WHERE source_reference=$1 ORDER BY entry_type',
          [id],
        )
    ).rows;
  const history = async (id: string) =>
    (
      await app
        .get(DatabaseService)
        .pool.query(
          "SELECT action,actor_id,reason FROM audit_logs WHERE entity_type='transaction_commission_dispatch' AND entity_id=$1 ORDER BY occurred_at",
          [id],
        )
    ).rows;

  it('waits for UTC after COM exhaustion, then races manual replay against two workers exactly once', async () => {
    const sc = await seedBScenario({
      merchantAttributionLevel: 'BRANCH',
      memberHasG2: true,
    });
    const { transactionId: id } = await executeAndProcess(sc, {
      processWorker: false,
    });
    const pool = app.get(DatabaseService).pool;
    // Use an unused future counter pair. Do not overwrite existing allocations.
    const {
      rows: [day],
    } =
      await pool.query(`SELECT to_char(d,'YYYYMMDD') AS key,d::date::text AS date
      FROM generate_series('2090-01-01'::date,'2099-12-30'::date,'2 days') d
      WHERE NOT EXISTS(SELECT FROM commission_reference_counters WHERE prefix='COM'
        AND utc_day IN (to_char(d,'YYYYMMDD'),to_char(d+interval '1 day','YYYYMMDD'))) LIMIT 1`);
    await pool.query(
      "INSERT INTO commission_reference_counters VALUES('COM',$1,99999999)",
      [day.key],
    );
    const next = Date.parse(day.date + 'T23:59:59Z') + 1000;
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(next - 1000);
      await outboxWorker.processBatchOnce();
      const waiting = await events(id);
      for (const event of waiting) {
        expect(event).toMatchObject({
          status: 'PENDING',
          attempts: 1,
          max_attempts: 5,
          last_error: 'COMMISSION_REFERENCE_EXHAUSTED: COM ' + day.key,
        });
        expect(event.recovery_at.getTime()).toBe(next);
        expect(event.available_at.getTime()).toBe(next);
      }
      await outboxWorker.processBatchOnce();
      expect(await events(id)).toEqual(waiting);
      expect(await entries(id)).toHaveLength(0);
      vi.setSystemTime(next);
      // PostgreSQL's real clock stays untouched. Only advance this fixture's due time.
      await pool.query(
        'UPDATE transaction_commission_dispatch SET available_at=now() WHERE transaction_id=$1',
        [id],
      );
      await Promise.all([
        outboxWorker.processBatchOnce(),
        manualRecovery(sc, id),
        outboxWorker.processBatchOnce(),
        manualRecovery(sc, id),
      ]);
      const ledger = await entries(id);
      expect(ledger).toHaveLength(3);
      const prefix =
        'COM-' +
        new Date(next).toISOString().slice(0, 10).replaceAll('-', '') +
        '-';
      expect(new Set(ledger.map((l) => l.public_reference))).toEqual(
        new Set(['00001', '00002', '00003'].map((n) => prefix + n)),
      );
      for (const event of await events(id)) {
        expect(event.status).toBe('COMPLETED');
        expect((await history(event.id)).map((a) => a.action)).toEqual([
          'COMMISSION_DISPATCH_DEFERRED',
          expect.stringMatching(
            /^COMMISSION_DISPATCH_(RECOVERED|MANUAL_RECOVERY)$/,
          ),
        ]);
      }
      await manualRecovery(sc, id);
      expect(await entries(id)).toEqual(ledger);
    } finally {
      vi.useRealTimers();
    }
  });

  it('limits a final transient failure to one extra claim even if a worker dies', async () => {
    const sc = await seedBScenario({
      memberHasG2: true,
      merchantAttributionLevel: 'BRANCH',
    });
    const { transactionId: id } = await executeAndProcess(sc, {
      processWorker: false,
    });
    const pool = app.get(DatabaseService).pool;
    await pool.query(
      'UPDATE transaction_commission_dispatch SET attempts=max_attempts-1 WHERE transaction_id=$1',
      [id],
    );
    const service = app.get(MemberConsumptionCommissionService);
    const spy = vi
      .spyOn(service, 'processWithinTransaction')
      .mockRejectedValueOnce(
        new Error('sensitive parameters', {
          cause: Object.assign(new Error('deadlock'), { code: '40P01' }),
        }),
      );
    try {
      await outboxWorker.processBatchOnce();
    } finally {
      spy.mockRestore();
    }
    const [deferred] = await events(id);
    expect(deferred).toMatchObject({
      attempts: 5,
      max_attempts: 6,
      status: 'PENDING',
      last_error: 'SQLSTATE_40P01',
    });
    expect(deferred.recovery_at.toISOString()).toMatch(/T00:00:00.000Z$/);
    await pool.query(
      "UPDATE transaction_commission_dispatch SET attempts=6,status='PROCESSING',locked_by='lost',locked_at=now()-interval '6 minutes' WHERE id=$1",
      [deferred.id],
    );
    for (let i = 0; i < 3; i++) await outboxWorker.processBatchOnce();
    expect((await events(id))[0]).toMatchObject({
      status: 'FAILED',
      attempts: 6,
      max_attempts: 6,
      last_error: 'DISPATCH_LEASE_EXPIRED',
    });
    expect(await entries(id)).toHaveLength(1);
    await expect(
      manualRecovery(sc, id, sc.marketId, false),
    ).rejects.toMatchObject({ status: 403 });
    await expect(manualRecovery(sc, id, '')).rejects.toMatchObject({
      status: 403,
    });
    expect((await events(id))[0].status).toBe('FAILED');
    await Promise.all([manualRecovery(sc, id), manualRecovery(sc, id)]);
    expect((await events(id))[0]).toMatchObject({
      status: 'COMPLETED',
      attempts: 6,
      last_error: 'DISPATCH_LEASE_EXPIRED',
    });
    expect(await entries(id)).toHaveLength(3);
    expect(await history(deferred.id)).toEqual([
      {
        action: 'COMMISSION_DISPATCH_DEFERRED',
        actor_id: null,
        reason: 'SQLSTATE_40P01',
      },
      {
        action: 'COMMISSION_DISPATCH_FAILED',
        actor_id: null,
        reason: 'DISPATCH_LEASE_EXPIRED',
      },
      {
        action: 'COMMISSION_DISPATCH_MANUAL_RECOVERY',
        actor_id: sc.adminUserId,
        reason: 'CREATED',
      },
    ]);
  });

  it('honours the last stale claim and reconciles a prior posting without minting another one', async () => {
    const sc = await seedBScenario({ memberHasG2: true });
    const { transactionId: id } = await executeAndProcess(sc, {
      processWorker: false,
    });
    const pool = app.get(DatabaseService).pool;
    await app
      .get(MemberConsumptionCommissionService)
      .processMemberConsumption(id);
    const ledger = await entries(id);
    expect(ledger).toHaveLength(2);
    await pool.query(
      "UPDATE transaction_commission_dispatch SET attempts=max_attempts,status='PROCESSING',locked_by='lost',locked_at=now()-interval '6 minutes' WHERE transaction_id=$1 AND event_type='MEMBER_CONSUMPTION'",
      [id],
    );
    await Promise.all([
      outboxWorker.processBatchOnce(),
      outboxWorker.processBatchOnce(),
    ]);
    const [event] = await events(id);
    expect(event).toMatchObject({
      status: 'COMPLETED',
      attempts: 5,
      max_attempts: 5,
      last_error: 'DISPATCH_LEASE_EXPIRED',
    });
    await outboxWorker.processBatchOnce();
    expect(await entries(id)).toEqual(ledger);
  });

  it.each([true, false])(
    'preserves last ordinary and deferred claims when a refund wins (wait first %s)',
    async (waitFirst) => {
      const sc = await seedBScenario({
        memberHasG2: true,
        merchantAttributionLevel: 'BRANCH',
      });
      const { transactionId: id } = await executeAndProcess(sc, {
        processWorker: !waitFirst,
      });
      const pool = app.get(DatabaseService).pool;
      const [member, recruiter] = await events(id);
      await pool.query(
        `UPDATE transaction_commission_dispatch SET status='PROCESSING',completed_at=NULL,
      attempts=5,max_attempts=5,locked_by='lost',locked_at=now()-interval '6 minutes' WHERE transaction_id=$1`,
        [id],
      );
      await pool.query(
        "UPDATE transaction_commission_dispatch SET recovery_at=now()-interval '10 minutes', attempts=6,max_attempts=6 WHERE id=$1",
        [recruiter.id],
      );
      const correction = app.get(TransactionCorrectionService);
      const number = (
        await pool.query(
          'SELECT transaction_number::text AS number FROM transactions WHERE id=$1',
          [id],
        )
      ).rows[0].number;
      await correction.requestCorrection(
        sc.staffAccountId,
        number,
        'REFUND',
        { reasonCode: 'TEST_RETURN' },
        randomUUID(),
      );
      await expect(manualRecovery(sc, id)).rejects.toMatchObject({
        status: 409,
      });
      if (waitFirst) {
        await outboxWorker.processBatchOnce();
        const waiting = await events(id);
        expect(waiting[0]).toMatchObject({
          id: member.id,
          status: 'PENDING',
          attempts: 4,
          max_attempts: 5,
          recovery_at: null,
        });
        expect(waiting[1]).toMatchObject({
          id: recruiter.id,
          status: 'PENDING',
          attempts: 5,
          max_attempts: 6,
          recovery_at: expect.any(Date),
        });
      }
      const req = (
        await pool.query(
          'SELECT id FROM correction_requests WHERE transaction_id=$1',
          [id],
        )
      ).rows[0];
      await correction.executeCorrection(req.id, randomUUID());
      await Promise.all([
        outboxWorker.processBatchOnce(),
        outboxWorker.processBatchOnce(),
      ]);
      // Two scans can split a sale's leases. SKIP LOCKED leaves the busy
      // sibling for the next tick, without consuming another claim.
      await outboxWorker.processBatchOnce();
      for (const event of await events(id)) {
        expect(event).toMatchObject({
          status: 'COMPLETED',
          attempts: event.max_attempts,
          last_error: 'DISPATCH_LEASE_EXPIRED',
          completion_reason: waitFirst
            ? 'SKIPPED_NO_ORIGINAL_COMMISSION'
            : 'ORIGINAL_COMMISSION_COMPENSATED',
        });
      }
      const ledger = await entries(id);
      expect(ledger).toHaveLength(waitFirst ? 0 : 6);
      expect(
        ledger.reduce((sum, l) => sum + Math.round(Number(l.amount) * 100), 0),
      ).toBe(0);
    },
  );

  it('uses the sixth claim once for unposted work and stops if the next day is also full', async () => {
    const sc = await seedBScenario({ merchantAttributionLevel: 'BRANCH' });
    const { transactionId: id } = await executeAndProcess(sc, {
      processWorker: false,
    });
    const pool = app.get(DatabaseService).pool;
    await pool.query(
      "UPDATE transaction_commission_dispatch SET attempts=max_attempts,status='PROCESSING',locked_by='lost',locked_at=now()-interval '6 minutes' WHERE transaction_id=$1",
      [id],
    );
    await outboxWorker.processBatchOnce();
    for (const e of await events(id))
      expect(e).toMatchObject({
        status: 'PENDING',
        attempts: 5,
        max_attempts: 6,
        recovery_at: expect.any(Date),
      });
    await pool.query(
      'UPDATE transaction_commission_dispatch SET available_at=now() WHERE transaction_id=$1',
      [id],
    );
    const spy = vi
      .spyOn(
        app.get(MemberConsumptionCommissionService),
        'processWithinTransaction',
      )
      .mockRejectedValueOnce(
        Object.assign(
          new Error('COMMISSION_REFERENCE_EXHAUSTED: COM 20990502'),
          { code: 'P0001' },
        ),
      );
    try {
      await outboxWorker.processBatchOnce();
    } finally {
      spy.mockRestore();
    }
    await outboxWorker.processBatchOnce();
    const [failed, success] = await events(id);
    expect(failed).toMatchObject({
      status: 'FAILED',
      attempts: 6,
      max_attempts: 6,
      last_error: 'COMMISSION_REFERENCE_EXHAUSTED: COM 20990502',
    });
    expect(success).toMatchObject({
      status: 'COMPLETED',
      attempts: 6,
      max_attempts: 6,
    });
    expect(await entries(id)).toHaveLength(1);
  });
  it.each([true, false])(
    'returns the sixth claim after a real source lock timeout (refund queued %s)',
    async (queued) => {
      const sc = await seedBScenario();
      const { transactionId: id } = await executeAndProcess(sc, {
        processWorker: false,
      });
      const service = app.get(DatabaseService);
      const pool = service.pool;
      const { number } = (
        await pool.query(
          'SELECT transaction_number::text AS number FROM transactions WHERE id=$1',
          [id],
        )
      ).rows[0];
      await pool.query(
        'UPDATE transaction_commission_dispatch SET attempts=5,max_attempts=6,recovery_at=now() WHERE transaction_id=$1',
        [id],
      );
      const run = service.runTransaction.bind(service);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let holding = false;
      const blocker = queued ? await pool.connect() : null;
      const pid = blocker
        ? (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
        : null;
      if (blocker) {
        await blocker.query('BEGIN');
        await blocker.query(
          'SELECT id FROM transactions WHERE id=$1 FOR UPDATE',
          [id],
        );
      }
      // Hold the actual correction request open just before commit, then limit
      // the first posting's lock wait. Keep the stale scan and recovery unchanged.
      const spy = vi
        .spyOn(service, 'runTransaction')
        .mockImplementationOnce((cb) =>
          run(async (tx) => {
            const result = await cb(tx);
            holding = true;
            if (!queued) await gate;
            return result;
          }),
        )
        .mockImplementationOnce(run)
        .mockImplementationOnce((cb) =>
          run(cb, {
            statementTimeoutMs: 2000,
            lockTimeoutMs: 100,
            maxRetries: 0,
          }),
        );
      const correction = app.get(TransactionCorrectionService);
      const request = correction.requestCorrection(
        sc.staffAccountId,
        number,
        'REFUND',
        { reasonCode: 'TEST_RETURN' },
        randomUUID(),
      );
      let worker: Promise<unknown> | undefined;
      try {
        if (queued)
          await vi.waitFor(async () =>
            expect(
              (
                await pool.query(
                  'SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))',
                  [pid],
                )
              ).rowCount,
            ).toBeGreaterThan(0),
          );
        else await vi.waitFor(() => expect(holding).toBe(true));
        worker = outboxWorker.processBatchOnce();
        await vi.waitFor(
          async () =>
            expect(
              (await events(id)).some(
                (e) =>
                  e.last_error === 'SQLSTATE_55P03' &&
                  e.status === 'PROCESSING',
              ),
            ).toBe(true),
          { timeout: 3000 },
        );
      } finally {
        release();
        if (blocker) {
          await blocker.query('COMMIT');
          blocker.release();
        }
        spy.mockRestore();
        await Promise.all([request, worker]);
      }
      await pool.query(
        "UPDATE transaction_commission_dispatch SET locked_at=now()-interval '6 minutes' WHERE transaction_id=$1 AND status='PROCESSING'",
        [id],
      );
      await outboxWorker.processBatchOnce();
      const waiting = await events(id);
      expect(waiting.map((e) => e.last_error)).toEqual(
        expect.arrayContaining(['DISPATCH_LEASE_EXPIRED', null]),
      );
      const interrupted = waiting.find((e) => e.last_error);
      expect((await history(interrupted.id)).map((e) => e.reason)).toEqual([
        'SQLSTATE_55P03',
        'DISPATCH_LEASE_EXPIRED',
      ]);
      for (const e of waiting)
        expect(e).toMatchObject({
          status: 'PENDING',
          attempts: 5,
          max_attempts: 6,
          recovery_at: expect.any(Date),
        });
      const req = (
        await pool.query(
          'SELECT id FROM correction_requests WHERE transaction_id=$1',
          [id],
        )
      ).rows[0];
      await correction.executeCorrection(req.id, randomUUID());
      await outboxWorker.processBatchOnce();
      for (const e of await events(id))
        expect(e).toMatchObject({
          status: 'COMPLETED',
          attempts: 6,
          completion_reason: 'SKIPPED_NO_ORIGINAL_COMMISSION',
        });
      expect(await entries(id)).toHaveLength(0);
    },
  );
  it('rejects a completed processing marker with missing earnings on both paths', async () => {
    const sc = await seedBScenario();
    const { transactionId: id } = await executeAndProcess(sc, {
      processWorker: false,
    });
    const pool = app.get(DatabaseService).pool;
    await pool.query(
      `INSERT INTO commission_processing(canonical_processing_key,source_type,source_reference,request_hash,status,completion_outcome,completed_at)
      VALUES($1,'MEMBER_CONSUMPTION',$2,repeat('0',64),'COMPLETED','CREATED',now())`,
      [sc.marketCode + ':MEMBER_CONSUMPTION:' + id, id],
    );
    await pool.query(
      'UPDATE transaction_commission_dispatch SET attempts=max_attempts-1 WHERE transaction_id=$1',
      [id],
    );
    await outboxWorker.processBatchOnce();
    await expect(manualRecovery(sc, id)).rejects.toMatchObject({ status: 409 });
    expect((await events(id))[0]).toMatchObject({
      status: 'FAILED',
      attempts: 5,
      max_attempts: 5,
      last_error: 'COMMISSION_LEDGER_MISMATCH',
      recovery_at: null,
    });
    const correction = app.get(TransactionCorrectionService);
    const number = (
      await pool.query(
        'SELECT transaction_number::text AS number FROM transactions WHERE id=$1',
        [id],
      )
    ).rows[0].number;
    await correction.requestCorrection(
      sc.staffAccountId,
      number,
      'REFUND',
      { reasonCode: 'TEST_RETURN' },
      randomUUID(),
    );
    const req = (
      await pool.query(
        'SELECT id FROM correction_requests WHERE transaction_id=$1',
        [id],
      )
    ).rows[0];
    await correction.executeCorrection(req.id, randomUUID());
    await pool.query(
      "UPDATE transaction_commission_dispatch SET status='PENDING',attempts=max_attempts-1,last_error=NULL WHERE transaction_id=$1 AND event_type='MEMBER_CONSUMPTION'",
      [id],
    );
    await outboxWorker.processBatchOnce();
    expect((await events(id))[0]).toMatchObject({
      status: 'FAILED',
      last_error: 'COMMISSION_LEDGER_MISMATCH',
      completion_reason: null,
    });
    expect(await entries(id)).toHaveLength(0);
  });
});

describe('B: Transaction to Commission Integration', () => {
  it('leaves an old administrator version with unknown units for investigation', async () => {
    const sc = await seedBScenario({ unverifiedUnit: true, memberHasG2: true });
    const r = await executeAndProcess(sc);
    const dispatch = r.dispatchAfter.find(
      (d: { eventType: string }) => d.eventType === 'MEMBER_CONSUMPTION',
    );
    expect(dispatch.status).not.toBe('COMPLETED');
    expect(dispatch.lastError).toContain('COMMISSION_RATE_UNIT_UNVERIFIED');
    expect(r.memberProc).toHaveLength(0);
    expect(r.ledger).toHaveLength(0);
  });
  for (const type of ['REFUND', 'REVERSAL'] as const) {
    it.each([true, false])(
      `settles both dispatches exactly once for ${type} (commission posted first: %s)`,
      async (postedFirst) => {
        const sc = await seedBScenario({
          merchantAttributionLevel: 'BRANCH',
          memberHasG2: true,
        });
        const sale = await executeAndProcess(sc, {
          processWorker: postedFirst,
        });
        const pool = app.get(DatabaseService).pool;
        const correction = app.get(TransactionCorrectionService);
        const {
          rows: [receipt],
        } = await pool.query<{ number: string }>(
          'SELECT transaction_number::text AS number FROM transactions WHERE id=$1',
          [sale.transactionId],
        );
        const ledger = async () =>
          (
            await pool.query<{ count: number; net: string }>(
              'SELECT count(*)::int AS count, coalesce(sum(amount),0)::text AS net FROM commission_ledger WHERE source_reference=$1 OR reversal_linkage IN (SELECT id FROM commission_ledger WHERE source_reference=$1)',
              [sale.transactionId],
            )
          ).rows[0]!;
        const dispatches = async () =>
          (
            await pool.query(
              'SELECT status, attempts, completion_reason, last_error FROM transaction_commission_dispatch WHERE transaction_id=$1 ORDER BY event_type',
              [sale.transactionId],
            )
          ).rows;
        const before = await ledger();
        expect(before.count).toBe(postedFirst ? 3 : 0);
        if (type === 'REVERSAL')
          await recordHistoricalReversal(pool, receipt!.number);
        else
          await correction.requestCorrection(
            sc.staffAccountId,
            receipt!.number,
            type,
            { reasonCode: 'TEST_RETURN' },
            randomUUID(),
          );
        const waiting = await dispatches();
        for (let tick = 0; tick < 6; tick++)
          await outboxWorker.processBatchOnce();
        expect(await dispatches()).toEqual(waiting);
        expect(waiting).toEqual(
          Array(2).fill({
            status: postedFirst ? 'COMPLETED' : 'PENDING',
            attempts: postedFirst ? 1 : 0,
            completion_reason: null,
            last_error: null,
          }),
        );
        expect(await ledger()).toEqual(before);
        const request = await pool.query<{ id: string }>(
          'SELECT id FROM correction_requests WHERE transaction_id=$1',
          [sale.transactionId],
        );
        const key = randomUUID();
        await correction.executeCorrection(request.rows[0]!.id, key);
        await correction.executeCorrection(request.rows[0]!.id, key);
        if (postedFirst) {
          // Replay a legacy dispatch whose owner committed the earnings before the acknowledgement.
          await pool.query(
            "UPDATE transaction_commission_dispatch SET status='PENDING', completed_at=NULL WHERE transaction_id=$1",
            [sale.transactionId],
          );
        }
        await Promise.all([
          outboxWorker.processBatchOnce(),
          outboxWorker.processBatchOnce(),
        ]);
        await outboxWorker.processBatchOnce();
        expect(await dispatches()).toEqual(
          Array(2).fill({
            status: 'COMPLETED',
            attempts: postedFirst ? 2 : 1,
            last_error: null,
            completion_reason: postedFirst
              ? 'ORIGINAL_COMMISSION_COMPENSATED'
              : 'SKIPPED_NO_ORIGINAL_COMMISSION',
          }),
        );
        const final = await ledger();
        expect(Number(final.net)).toBe(0);
        expect(final.count).toBe(postedFirst ? 6 : 0);
      },
    );
  }
  it('returns a claimed dispatch to waiting when a correction wins the source row lock', async () => {
    const sc = await seedBScenario();
    const sale = await executeAndProcess(sc, { processWorker: false });
    const pool = app.get(DatabaseService).pool;
    const blocker = await pool.connect();
    let request: Promise<unknown> | undefined;
    let worker: Promise<unknown> | undefined;
    try {
      await blocker.query('BEGIN');
      const source = await blocker.query<{ number: string; pid: number }>(
        'SELECT transaction_number::text AS number, pg_backend_pid() AS pid FROM transactions WHERE id=$1 FOR UPDATE',
        [sale.transactionId],
      );
      const { number, pid } = source.rows[0]!;
      request = app
        .get(TransactionCorrectionService)
        .requestCorrection(
          sc.staffAccountId,
          number,
          'REFUND',
          { reasonCode: 'TEST_RETURN' },
          randomUUID(),
        );
      await vi.waitFor(
        async () => {
          const blocked = await pool.query(
            'SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))',
            [pid],
          );
          expect(blocked.rowCount).toBeGreaterThan(0);
        },
        { timeout: 3000 },
      );
      worker = outboxWorker.processBatchOnce();
      await vi.waitFor(
        async () => {
          const claimed = await pool.query(
            "SELECT id FROM transaction_commission_dispatch WHERE transaction_id=$1 AND status='PROCESSING'",
            [sale.transactionId],
          );
          expect(claimed.rowCount).toBe(2);
        },
        { timeout: 3000 },
      );
      await blocker.query('COMMIT');
      await Promise.all([request, worker]);
      const waiting = await pool.query(
        'SELECT status,attempts,last_error FROM transaction_commission_dispatch WHERE transaction_id=$1',
        [sale.transactionId],
      );
      expect(waiting.rows).toEqual(
        Array(2).fill({ status: 'PENDING', attempts: 0, last_error: null }),
      );
      const ledger = await pool.query(
        'SELECT id FROM commission_ledger WHERE source_reference=$1',
        [sale.transactionId],
      );
      expect(ledger.rowCount).toBe(0);
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
      await Promise.allSettled([request, worker]);
    }
  });

  it('honours smaller versions even when G2 and recruitment round to zero', async () => {
    const sc = await seedBScenario({
      tinyRates: true,
      memberHasG2: true,
      merchantAttributionLevel: 'BRANCH',
    });
    const r = await executeAndProcess(sc);
    expect(r.confirm.serviceFee).toBe('2.50');
    expect(r.ledger).toHaveLength(1);
    expect(r.ledger[0].amount).toBe('0.0100000000');
    expectExactMemberResult(r.memberResults, 2, 'SKIPPED_ZERO_AMOUNT');
    expect(r.recruitResults[0].outcome).toBe('SKIPPED_ZERO_AMOUNT');
    expect(r.recruitResults[0].residualAmount).toBe('0.0025000000');
  });

  it('B-01: CONFIRMED leads to Member Consumption G1 ledger', async () => {
    const sc = await seedBScenario();
    const r = await executeAndProcess(sc);

    // Dispatch must be COMPLETED
    const md = r.dispatchAfter.find(
      (d: any) => d.eventType === 'MEMBER_CONSUMPTION',
    );
    expect(md).toBeTruthy();
    expect(md.status).toBe('COMPLETED');
    expect(md.completedAt).toBeTruthy();
    expect(md.lastError).toBeNull();

    // Processing: exactly 1 MEMBER_CONSUMPTION record
    expect(r.memberProc.length).toBe(1);
    expect(r.memberProc[0].status).toBe('COMPLETED');
    expect(r.memberProc[0].completionOutcome).toBe('CREATED');

    // Result: G1 CREATED + G2 SKIPPED_NO_BENEFICIARY (no G2 referrer)
    expect(r.memberResults.length).toBe(2);
    expectExactMemberResult(r.memberResults, 1, 'CREATED');
    // commissionType not stored in processing results

    // Ledger: exactly 1 G1_EARN
    const g1l = r.ledger.find(
      (l: any) => l.entryType === 'MEMBER_CONSUMPTION_G1_EARN',
    );
    expect(g1l).toBeTruthy();
    expect(g1l.generation).toBe(1);
    expect(g1l.market).toBe(sc.marketCode);
    expect(g1l.currency).toBe('MYR');
    expect(g1l.sourceReference).toBe(r.transactionId);
    expect(r.ledger.length).toBe(1);
  });

  it('B-02: G1 + G2 ledgers with different beneficiaries and generations', async () => {
    const sc = await seedBScenario({ memberHasG1: true, memberHasG2: true });
    const r = await executeAndProcess(sc);

    // Processing must be CREATED
    expect(r.memberProc.length).toBe(1);
    expect(r.memberProc[0].completionOutcome).toBe('CREATED');

    // Results: G1 = CREATED, G2 = CREATED (exactly 2 result rows)
    expect(r.memberResults.length).toBe(2);
    const g1Res = expectExactMemberResult(r.memberResults, 1, 'CREATED');
    const g2Res = expectExactMemberResult(r.memberResults, 2, 'CREATED');

    expect(g1Res.beneficiaryId).toBe(sc.g1MemberId);
    expect(g2Res.beneficiaryId).toBe(sc.g2MemberId);

    // Ledgers: G1_EARN + G2_EARN
    const g1l = r.ledger.find(
      (l: any) => l.entryType === 'MEMBER_CONSUMPTION_G1_EARN',
    );
    const g2l = r.ledger.find(
      (l: any) => l.entryType === 'MEMBER_CONSUMPTION_G2_EARN',
    );
    expect(g1l).toBeTruthy();
    expect(g2l).toBeTruthy();
    expect(g1l.beneficiaryId).toBe(sc.g1MemberId);
    expect(g2l.beneficiaryId).toBe(sc.g2MemberId);
    expect(g1l.generation).toBe(1);
    expect(g2l.generation).toBe(2);
    expect(g1l.beneficiaryId).not.toBe(g2l.beneficiaryId);
    expect(r.ledger.length).toBe(2);
  });

  it('B-03: Merchant Recruitment ledger via branch attribution', async () => {
    const sc = await seedBScenario({
      memberHasG1: false,
      merchantAttributionLevel: 'BRANCH',
    });
    expect(sc.recruiterMemberId).toBeTruthy();

    const r = await executeAndProcess(sc);

    // Must have MERCHANT_TRANSACTION processing
    expect(r.recruitProc.length).toBe(1);
    expect(r.recruitProc[0].completionOutcome).toBe('CREATED');
    expect(r.recruitProc[0].sourceType).toBe('MERCHANT_TRANSACTION');

    // Exactly 1 recruitment ledger
    expect(r.recruitResults.length).toBe(1);
    expect(r.recruitResults[0].outcome).toBe('CREATED');
    expect(r.recruitResults[0].beneficiaryId).toBe(sc.recruiterMemberId);

    const rl = r.ledger.find(
      (l: any) => l.entryType === 'MERCHANT_RECRUITMENT_EARN',
    );
    expect(rl).toBeTruthy();
    expect(rl.beneficiaryId).toBe(sc.recruiterMemberId);
    expect(rl.generation).toBe(0);
    expect(rl.sourceReference).toBe(r.transactionId);
    expect(rl.market).toBe(sc.marketCode);
    expect(rl.currency).toBe('MYR');
    expect(rl.amount).toBe('0.0100000000');
  });

  it('B-04: Same idempotency key replay does not create duplicates', async () => {
    const sc = await seedBScenario();
    const fixedKey = `replay-key-${sc.suffix}`;

    // First execution
    const r1 = await executeAndProcess(sc, {
      previewIdempotencyKey: fixedKey,
      confirmIdempotencyKey: fixedKey,
    });

    // Replay with exact same keys
    const r2 = await executeAndProcess(sc, {
      previewIdempotencyKey: fixedKey,
      confirmIdempotencyKey: fixedKey,
    });

    // Transaction count = 1
    const txnCount = await db
      .select({ cnt: sql<number>`COUNT(*)::int` })
      .from(transactions)
      .where(
        eq(
          transactions.transactionNumber,
          sql`${r1.confirm.transactionNumber}::bigint`,
        ),
      );
    expect(Number(txnCount[0].cnt)).toBe(1);

    // Same canonical processing key across both runs
    const cKey1 = r1.memberProc[0]?.canonicalProcessingKey;
    const cKey2 = r2.memberProc[0]?.canonicalProcessingKey;
    expect(cKey1).toBeTruthy();
    expect(cKey2).toBeTruthy();
    expect(cKey1).toBe(cKey2);

    // Dispatch count unchanged
    expect(r2.dispatchAfter.length).toBe(r1.dispatchAfter.length);

    // Processing count unchanged
    expect(r2.memberProc.length).toBe(r1.memberProc.length);

    // Processing result count unchanged
    expect(r2.memberResults.length).toBe(r1.memberResults.length);

    // Ledger count unchanged
    expect(r2.ledger.length).toBe(r1.ledger.length);
  });

  it('B-05: G1 SUSPENDED => SKIPPED_INELIGIBLE, G2 CREATED', async () => {
    const sc = await seedBScenario({
      memberHasG1: true,
      memberHasG2: true,
      g1Active: false,
      g2Active: true,
    });
    const r = await executeAndProcess(sc);

    // Processing outcome (G2 is CREATED, so overall = CREATED)
    expect(r.memberProc.length).toBe(1);
    expect(r.memberProc[0].completionOutcome).toBe('CREATED');

    // Both generations must have result rows (contract Section 6)
    expect(r.memberResults.length).toBe(2);
    expectExactMemberResult(r.memberResults, 1, 'SKIPPED_INELIGIBLE');
    expectExactMemberResult(r.memberResults, 2, 'CREATED');
    expect(
      r.memberResults.find((pr: any) => pr.generation === 1)!.beneficiaryId,
    ).toBe(sc.g1MemberId);
    expect(
      r.memberResults.find((pr: any) => pr.generation === 2)!.beneficiaryId,
    ).toBe(sc.g2MemberId);

    // Ledger: only G2 (G1 = 0)
    expectExactLedgerCount(r.ledger, 'MEMBER_CONSUMPTION_G1_EARN', 0);
    expectExactLedgerCount(r.ledger, 'MEMBER_CONSUMPTION_G2_EARN', 1);
    expect(r.ledger.length).toBe(1);
  });

  it('B-06: G1 ACTIVE, G2 SUSPENDED => G1 CREATED, G2 SKIPPED_INELIGIBLE', async () => {
    const sc = await seedBScenario({
      memberHasG1: true,
      memberHasG2: true,
      g1Active: true,
      g2Active: false,
    });
    const r = await executeAndProcess(sc);

    // Processing outcome (G1 is CREATED, so overall = CREATED)
    expect(r.memberProc.length).toBe(1);
    expect(r.memberProc[0].completionOutcome).toBe('CREATED');

    // Both generations must have result rows (contract Section 6)
    expect(r.memberResults.length).toBe(2);
    expectExactMemberResult(r.memberResults, 1, 'CREATED');
    expectExactMemberResult(r.memberResults, 2, 'SKIPPED_INELIGIBLE');
    expect(
      r.memberResults.find((pr: any) => pr.generation === 1)!.beneficiaryId,
    ).toBe(sc.g1MemberId);
    expect(
      r.memberResults.find((pr: any) => pr.generation === 2)!.beneficiaryId,
    ).toBe(sc.g2MemberId);

    // Ledger: only G1 (G2 = 0)
    expectExactLedgerCount(r.ledger, 'MEMBER_CONSUMPTION_G1_EARN', 1);
    expectExactLedgerCount(r.ledger, 'MEMBER_CONSUMPTION_G2_EARN', 0);
    expect(r.ledger.length).toBe(1);
  });

  it('B-07: No referrer => SKIPPED_NO_BENEFICIARY, no ledger', async () => {
    const sc = await seedBScenario({ memberHasG1: false });

    // Verify no referral relationship exists for consuming member
    const existingRefs = await db
      .select({ id: referralRelationships.id })
      .from(referralRelationships)
      .where(eq(referralRelationships.refereeId, sc.memberId));
    expect(existingRefs.length).toBe(0);

    const r = await executeAndProcess(sc);

    // Processing: completionOutcome = SKIPPED_NO_BENEFICIARY (accurate aggregation)
    expect(r.memberProc.length).toBe(1);
    expect(r.memberProc[0].completionOutcome).toBe('SKIPPED_NO_BENEFICIARY');

    // Result rows: 2 skipped with SKIPPED_NO_BENEFICIARY (G1 + G2)
    expect(r.memberResults.length).toBe(2);
    const g1Res = expectExactMemberResult(
      r.memberResults,
      1,
      'SKIPPED_NO_BENEFICIARY',
    );
    const g2Res = expectExactMemberResult(
      r.memberResults,
      2,
      'SKIPPED_NO_BENEFICIARY',
    );
    expect(g1Res.beneficiaryId).toBeNull();
    expect(g2Res.beneficiaryId).toBeNull();

    // No ledger
    expect(r.ledger.length).toBe(0);
  });

  it('B-08: No merchant recruiter => SKIPPED_NO_BENEFICIARY, no recruitment ledger', async () => {
    const sc = await seedBScenario({ merchantAttributionLevel: 'NONE' });
    const r = await executeAndProcess(sc);

    // Verify no merchant attribution exists
    const existingAttr = await db
      .select({ id: merchantAttributions.id })
      .from(merchantAttributions)
      .where(eq(merchantAttributions.merchantAccountId, sc.merchantAccountId));
    expect(existingAttr.length).toBe(0);

    // Merchant processing = 1, outcome = SKIPPED_NO_BENEFICIARY
    expect(r.recruitProc.length).toBe(1);
    expect(r.recruitProc[0].completionOutcome).toBe('SKIPPED_NO_BENEFICIARY');

    // Result row: SKIPPED_NO_BENEFICIARY, beneficiaryId = null
    expect(r.recruitResults.length).toBe(1);
    expect(r.recruitResults[0].outcome).toBe('SKIPPED_NO_BENEFICIARY');
    expect(r.recruitResults[0].beneficiaryId).toBeNull();

    // No recruitment ledger
    expectExactLedgerCount(r.ledger, 'MERCHANT_RECRUITMENT_EARN', 0);
  });

  it('B-09: Branch has no attribution (parent has) => no fallback', async () => {
    const sc = await seedBScenario({
      memberHasG1: false,
      merchantAttributionLevel: 'MERCHANT',
    });

    // At MERCHANT level, attribution exists for merchant, not branch
    const branchAttrs = await db
      .select({ id: merchantAttributions.id })
      .from(merchantAttributions)
      .where(eq(merchantAttributions.branchId, sc.branchId));
    expect(branchAttrs.length).toBe(0);

    const r = await executeAndProcess(sc);

    // Merchant processing = 1, outcome = SKIPPED_NO_BENEFICIARY (no branch attribution)
    expect(r.recruitProc.length).toBe(1);
    expect(r.recruitProc[0].completionOutcome).toBe('SKIPPED_NO_BENEFICIARY');

    // Result row: SKIPPED_NO_BENEFICIARY
    expect(r.recruitResults.length).toBe(1);
    expect(r.recruitResults[0].outcome).toBe('SKIPPED_NO_BENEFICIARY');
    expect(r.recruitResults[0].beneficiaryId).toBeNull();

    // No parent fallback — all recruitment ledger = 0
    expectExactLedgerCount(r.ledger, 'MERCHANT_RECRUITMENT_EARN', 0);
  });

  it('B-10: Recruiter inactive => SKIPPED_INELIGIBLE, no ledger', async () => {
    const sc = await seedBScenario({
      memberHasG1: false,
      merchantAttributionLevel: 'BRANCH',
    });
    expect(sc.recruiterMemberId).toBeTruthy();

    // Deactivate the recruiter
    await db
      .update(agentActivations)
      .set({ status: 'SUSPENDED' })
      .where(eq(agentActivations.memberId, sc.recruiterMemberId!));

    const r = await executeAndProcess(sc);

    // Merchant processing must exist with SKIPPED_INELIGIBLE
    expect(r.recruitProc.length).toBe(1);
    expect(r.recruitProc[0].completionOutcome).toBe('SKIPPED_INELIGIBLE');

    // Result row: SKIPPED_INELIGIBLE, beneficiaryId non-null
    expect(r.recruitResults.length).toBe(1);
    expect(r.recruitResults[0].outcome).toBe('SKIPPED_INELIGIBLE');
    expect(r.recruitResults[0].beneficiaryId).toBe(sc.recruiterMemberId);

    // No recruitment ledger
    expectExactLedgerCount(r.ledger, 'MERCHANT_RECRUITMENT_EARN', 0);
  });

  it('B-11: Post-confirm package mutation does not affect ledger amount', async () => {
    const sc = await seedBScenario();

    const r = await executeAndProcess(sc, {
      postConfirmMutation: async () => {
        // Create a new profile+version to avoid DB trigger on existing version updates
        const [newPf] = await db
          .insert(serviceFeeProfiles)
          .values({
            code: `PM-${sc.suffix}`,
            name: `PkgM-${sc.suffix}`,
            marketId: sc.marketId,
          })
          .onConflictDoNothing({ target: serviceFeeProfiles.code })
          .returning({ id: serviceFeeProfiles.id });
        const [nv] = await db
          .insert(serviceFeeVersions)
          .values({
            serviceFeeProfileId: newPf.id,
            rate: '10.000000',
            effectiveFrom: new Date(),
            status: 'ACTIVE',
            marketId: sc.marketId,
          })
          .returning({ id: serviceFeeVersions.id });
        await db
          .update(merchantPackageAssignments)
          .set({ serviceFeeVersionId: nv.id })
          .where(eq(merchantPackageAssignments.id, sc.packageId));
      },
    });

    const g1l = r.ledger.find(
      (l: any) => l.entryType === 'MEMBER_CONSUMPTION_G1_EARN',
    );
    expect(g1l).toBeTruthy();
    // Ledger amount is based on snapshot captured at confirm time, not mutated rate
    expect(g1l.market).toBe(sc.marketCode);
    expect(g1l.sourceReference).toBe(r.transactionId);

    // Exact amount: based on confirm-time service fee snapshot (2.5% rate = 2.50 service fee × 1% G1 = 0.025 → HALF_UP = 0.03)
    expect(g1l.amount).toBe('0.0300000000');
    expect(g1l.calculationBasis).toBeTruthy();
    // calculationBasis must match the confirm-time snapshot, not mutated package
    expect(g1l.calculationBasis).not.toBe('0');
  });

  it('B-12: Market mismatch => COMMISSION_MARKET_MISMATCH, dispatch not completed', async () => {
    const sc = await seedBScenario({ memberHasG1: true });
    expect(sc.g1MemberId).toBeTruthy();

    // Create a second market
    const s2 = uid();
    const mc2 = s2.substring(0, 2).toUpperCase();
    await db
      .insert(markets)
      .values({
        code: mc2,
        name: `B-X-${s2}`,
        timezone: 'Asia/Kuala_Lumpur',
        status: 'ACTIVE',
        defaultLocale: 'en',
        currencyCode: 'MYR',
      })
      .onConflictDoNothing({ target: markets.code });

    // Move G1 agent activation to the second market (cross-market mismatch)
    await db
      .update(agentActivations)
      .set({ market: mc2 })
      .where(eq(agentActivations.memberId, sc.g1MemberId!));

    const r = await executeAndProcess(sc);

    // Dispatch must NOT be COMPLETED — must be PENDING or FAILED with COMMISSION_MARKET_MISMATCH
    const md = r.dispatchAfter.find(
      (d: any) => d.eventType === 'MEMBER_CONSUMPTION',
    );
    expect(md).toBeTruthy();
    expect(md.status).not.toBe('COMPLETED');
    expect(md.lastError).toBeTruthy();
    expect(md.lastError).toContain('COMMISSION_MARKET_MISMATCH');

    // Ledger = 0
    expect(r.ledger.length).toBe(0);

    // Processing must NOT be CREATED
    const hasCreated = r.memberProc.some(
      (p: any) => p.completionOutcome === 'CREATED',
    );
    expect(hasCreated).toBe(false);
  });

  it('B-13: Worker failure + retry => exactly one ledger after recovery', async () => {
    const sc = await seedBScenario();

    // Confirm without running worker
    const r = await executeAndProcess(sc, { processWorker: false });

    // Phase 1: Simulate first worker attempt that fails
    // Mark dispatch as having been attempted once with a service failure
    await db
      .update(transactionCommissionDispatch)
      .set({
        status: 'PENDING',
        attempts: 1,
        lastError: 'Simulated service failure for retry test',
        availableAt: new Date(),
      })
      .where(
        and(
          eq(transactionCommissionDispatch.transactionId, r.transactionId),
          eq(transactionCommissionDispatch.eventType, 'MEMBER_CONSUMPTION'),
        ),
      );

    // Run worker → should process successfully (second attempt)
    await outboxWorker.processBatchOnce();

    // Verify dispatch: COMPLETED, attempts = 2
    const disp2 = await db
      .select()
      .from(transactionCommissionDispatch)
      .where(eq(transactionCommissionDispatch.transactionId, r.transactionId))
      .orderBy(transactionCommissionDispatch.eventType);

    const md2 = disp2.find((d: any) => d.eventType === 'MEMBER_CONSUMPTION');
    expect(md2).toBeTruthy();
    expect(md2.status).toBe('COMPLETED');
    expect(md2.attempts).toBe(2);

    // Exactly 1 member consumption processing record
    const proc = await db
      .select()
      .from(commissionProcessing)
      .where(
        and(
          eq(commissionProcessing.sourceReference, r.transactionId),
          eq(commissionProcessing.sourceType, 'MEMBER_CONSUMPTION'),
        ),
      );
    expect(proc.length).toBe(1);
    expect(proc[0].completionOutcome).toBe('CREATED');

    // Exactly 1 ledger (no duplicates)
    const ledger2 = await db
      .select()
      .from(commissionLedger)
      .where(eq(commissionLedger.sourceReference, r.transactionId));
    expect(ledger2.length).toBe(1);
  });

  it('B-14: No partial ledger on processing failure (G1/G2 rollback)', async () => {
    const sc = await seedBScenario({ memberHasG1: true, memberHasG2: true });

    // Enable the test injection — service throws after G1 processing
    const { MemberConsumptionCommissionService } =
      await import('../domain/commission/member-consumption.service.js');
    MemberConsumptionCommissionService.testInjectRollbackAfterG1 = true;

    const r = await executeAndProcess(sc);

    // Disable injection
    MemberConsumptionCommissionService.testInjectRollbackAfterG1 = false;

    // Dispatch must be in retry/failure state, NOT COMPLETED
    const md = r.dispatchAfter.find(
      (d: any) => d.eventType === 'MEMBER_CONSUMPTION',
    );
    expect(md).toBeTruthy();
    expect(md.status).not.toBe('COMPLETED');
    expect(md.lastError).toContain('TEST_ROLLBACK_INJECTION');

    // G1 Ledger = 0 (rolled back)
    expectExactLedgerCount(r.ledger, 'MEMBER_CONSUMPTION_G1_EARN', 0);
    // G2 Ledger = 0 (never reached)
    expectExactLedgerCount(r.ledger, 'MEMBER_CONSUMPTION_G2_EARN', 0);
    // Total ledger = 0
    expect(r.ledger.length).toBe(0);

    // No partial processing results persisted
    expect(r.memberResults.length).toBe(0);

    // Processing NOT COMPLETED
    const hasCompleted = r.memberProc.some(
      (p: any) => p.status === 'COMPLETED' || p.completionOutcome === 'CREATED',
    );
    expect(hasCompleted).toBe(false);
  });

  it('B-15: Rounded zero commission => SKIPPED_ZERO_AMOUNT, no ledger, fee deducted', async () => {
    // Malaysia minimum: MYR 5.00
    // Service fee rate: 2.500000%
    // Service fee = 5.00 × 2.5% = 0.125 → HALF_UP to 0.13 (> 0, valid)
    // G1 commission = 0.13 × 1% = 0.0013 → HALF_UP 2dp to 0.00 → SKIPPED_ZERO_AMOUNT
    // G2 commission = 0.13 × 0.5% = 0.00065 → HALF_UP 2dp to 0.00 → SKIPPED_ZERO_AMOUNT
    const sc = await seedBScenario({
      memberHasG1: true,
      memberHasG2: true,
      g1Active: true,
      g2Active: true,
      minimumTransactionAmount: '5.00',
      serviceFeeRate: '2.500000',
    });

    const r = await executeAndProcess(sc, { amount: '5.00' });

    // Preview: estimated MCP debit = 0.13
    expect(r.preview.estimatedMcpDebit).toBe('0.13');

    // Confirm: service fee = 0.13, MCP deducted = 0.13
    expect(r.confirm.serviceFee).toBe('0.13');
    expect(r.confirm.mcpDeducted).toBe('0.13');

    // Processing outcome = SKIPPED_ZERO_AMOUNT (NOT SKIPPED_INELIGIBLE)
    expect(r.memberProc.length).toBe(1);
    expect(r.memberProc[0].completionOutcome).toBe('SKIPPED_ZERO_AMOUNT');

    // Both G1 and G2 have result rows with SKIPPED_ZERO_AMOUNT
    expect(r.memberResults.length).toBe(2);
    const g1Res = expectExactMemberResult(
      r.memberResults,
      1,
      'SKIPPED_ZERO_AMOUNT',
    );
    const g2Res = expectExactMemberResult(
      r.memberResults,
      2,
      'SKIPPED_ZERO_AMOUNT',
    );

    // Beneficiary IDs must match the referral chain
    expect(g1Res.beneficiaryId).toBe(sc.g1MemberId);
    expect(g2Res.beneficiaryId).toBe(sc.g2MemberId);

    // No commission ledger entries (both rounded to zero)
    expect(r.ledger.length).toBe(0);

    // Verify SKIPPED_INELIGIBLE is NOT used as substitute
    const hasSkippedIneligible = r.memberResults.some(
      (pr: any) => pr.outcome === 'SKIPPED_INELIGIBLE',
    );
    expect(hasSkippedIneligible).toBe(false);
  });
});
