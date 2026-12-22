/**
 * A small working shop on a private PostgreSQL database for ledger tests.
 *
 * Each testbed creates its own uniquely named database next to DATABASE_URL and
 * drops it afterwards, so background workers and role edits belonging to other
 * suites cannot change its ledgers or permissions.
 *
 * Reference sale: RM100 at 10% -> 10 MCP fee, 0.05 iPoint per day, and
 * commissions of 0.10 (G1), 0.05 (G2) and 0.05 (merchant recruiter).
 */
import { createHash, randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import {
  accounts,
  adminMfaFactors,
  adminUsers,
  agentActivations,
  commissionRateVersions,
  marketAccess,
  marketTransactionSettings,
  markets,
  mcpAccounts,
  memberProfiles,
  memberQrIdentities,
  members,
  merchantAccountAccess,
  merchantAttributions,
  merchantBranches,
  merchantGroups,
  merchantPackageAssignments,
  migrate,
  referralRelationships,
  rewardRuleVersions,
  roleAssignments,
  roles,
  serviceFeeProfiles,
  serviceFeeVersions,
  sessions,
} from '@ipoint/database';
import { seedFoundation } from '@ipoint/database/seeds/foundation';
import { eq } from 'drizzle-orm';
import { Pool } from 'pg';
import { expect, vi } from 'vitest';
import { AppModule } from '../../app.module.js';
import { configureApplication } from '../../app.setup.js';
import { AuthService } from '../../auth/auth.service.js';
import { JobService } from '../../daily-job/job.service.js';
import { DatabaseService } from '../../database/database.service.js';
import { TransactionCommissionOutboxWorker } from '../transaction-commission-outbox.worker.js';
import { TransactionCorrectionService } from '../transaction-correction.service.js';
import { TransactionService } from '../transaction.service.js';

const LONG_AGO = new Date('2020-01-01T00:00:00.000Z');
// Marks a rate version whose unit was verified by the original seed.
const SEED_ACTOR = '00000000-0000-0000-0000-000000000000';
const TIMEZONE = 'Asia/Kuala_Lumpur';

export interface Admin {
  accountId: string;
  adminUserId: string;
  sessionId: string;
  token: string;
}

export interface Market {
  id: string;
  code: string;
}

export interface Sale {
  id: string;
  number: string;
}

export interface Shop {
  market: Market;
  ownerAccountId: string;
  groupId: string;
  branchId: string;
  ruleAuthorId: string;
  memberId: string;
  packageId: string;
  qrToken: string;
}

export type SaleTestbed = Awaited<ReturnType<typeof startSaleTestbed>>;

export async function startSaleTestbed() {
  const databaseName = `ipoint_sale_${suffix().toLowerCase()}`;
  const sourceUrl = process.env['DATABASE_URL'] ?? '';
  let marketSequence = 0;
  await onSourceDatabase(`CREATE DATABASE "${databaseName}"`);
  const url = new URL(sourceUrl);
  url.pathname = `/${databaseName}`;
  vi.stubEnv('DATABASE_URL', url.toString());
  vi.stubEnv(
    'REDIS_URL',
    process.env['REDIS_URL'] ?? 'redis://127.0.0.1:56379',
  );
  vi.stubEnv('AUTH_OTP_PEPPER', 'sale-refund-decision-pepper-32-characters');
  vi.stubEnv('REDEMPTION_VOUCHER_ENCRYPTION_KEY', '0'.repeat(64));
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('LOG_LEVEL', 'silent');
  const pool = new Pool({ connectionString: url.toString() });
  await migrate(pool);
  await pool.end();
  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  const app = moduleFixture.createNestApplication();
  configureApplication(app, {
    enableShutdownHooks: false,
    scanSwaggerRoutes: false,
  });
  await app.init();
  const worker = app.get(TransactionCommissionOutboxWorker);
  worker.stop();

  const database = app.get(DatabaseService);
  const auth = app.get(AuthService);
  const corrections = app.get(TransactionCorrectionService);
  const sales = app.get(TransactionService);
  const jobs = app.get(JobService);
  await seedFoundation(database.db);

  async function stop() {
    await app.close();
    vi.unstubAllEnvs();
    await onSourceDatabase(
      `DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`,
    );
  }

  async function requestRefund(
    shop: Shop,
    sale: Sale,
    accountId = shop.ownerAccountId,
  ) {
    await corrections.requestCorrection(
      accountId,
      sale.number,
      'REFUND',
      { reasonCode: 'CUSTOMER_REQUEST' },
      randomUUID(),
    );
    const [request] = await rows<{ id: string }>(
      `SELECT id FROM correction_requests
        WHERE transaction_id = $1 AND status = 'REQUESTED'`,
      [sale.id],
    );
    return request!.id;
  }

  // ─── Business steps ───────────────────────────────────────────────────

  /** Local calendar date in the test market, a number of days ago. */
  function localDate(daysAgo: number): string {
    return new Date(Date.now() + 8 * 3_600_000 - daysAgo * 86_400_000)
      .toISOString()
      .slice(0, 10);
  }

  /** Confirms an RM100 purchase just after midnight on an earlier day, or now. */
  async function sell(shop: Shop, daysAgo: number): Promise<Sale> {
    if (daysAgo > 0)
      vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(
        new Date(`${localDate(daysAgo)}T01:00:00+08:00`),
      );
    try {
      const preview = await sales.createPreview(
        shop.ownerAccountId,
        {
          amount: '100.00',
          memberQrToken: shop.qrToken,
          packageId: shop.packageId,
          marketId: shop.market.id,
        },
        randomUUID(),
        shop.market.id,
        {},
      );
      const confirmed = await sales.confirm(
        shop.ownerAccountId,
        preview.previewSessionId,
        {},
        randomUUID(),
        {},
      );
      const [sale] = await rows<Sale>(
        `SELECT id, transaction_number::text AS number FROM transactions
          WHERE transaction_number = $1::bigint`,
        [confirmed.transactionNumber],
      );
      return sale!;
    } finally {
      vi.useRealTimers();
    }
  }

  async function settle(shop: Shop, ...daysAgo: number[]) {
    for (const days of daysAgo) {
      const run = await jobs.processDailyAccruals({
        marketId: shop.market.id,
        localBusinessDate: localDate(days),
        marketTimezone: TIMEZONE,
      });
      expect(run.failedCount).toBe(0);
    }
  }

  async function processCommissions(sale: Sale, expected: number) {
    await worker.processBatchOnce();
    const posted = await rows(
      'SELECT id FROM commission_ledger WHERE source_reference = $1',
      [sale.id],
    );
    expect(posted).toHaveLength(expected);
  }

  // ─── Synthetic records ────────────────────────────────────────────────

  async function createShop(): Promise<Shop> {
    const market = await createMarket();
    const ruleAuthor = await createAdmin(market, 'SUPER_ADMIN');
    await database.db.insert(commissionRateVersions).values(
      (
        [
          ['MEMBER_CONSUMPTION', 1, '0.01'],
          ['MEMBER_CONSUMPTION', 2, '0.005'],
          ['MERCHANT_RECRUITMENT', 0, '0.005'],
          ['AGENT_UPGRADE', 1, '88'],
          ['AGENT_UPGRADE', 2, '38'],
        ] as const
      ).map(([commissionType, generation, rateValue]) => ({
        commissionType,
        generation,
        rateValue,
        market: market.code,
        rateType:
          commissionType === 'AGENT_UPGRADE'
            ? ('FIXED' as const)
            : ('PERCENTAGE' as const),
        currency: 'MYR',
        effectiveFrom: LONG_AGO,
        createdBy: SEED_ACTOR,
      })),
    );

    const ownerAccountId = await createAccount();
    const group = one(
      await database.db
        .insert(merchantGroups)
        .values({
          accountId: ownerAccountId,
          marketId: market.id,
          name: 'Refund Group',
        })
        .returning({ id: merchantGroups.id }),
    );
    await database.db.insert(merchantAccountAccess).values({
      accountId: ownerAccountId,
      merchantGroupId: group.id,
      accessType: 'PRIMARY_OWNER',
    });
    const branch = one(
      await database.db
        .insert(merchantBranches)
        .values({
          merchantGroupId: group.id,
          merchantId: `OF${suffix()}`,
          marketId: market.id,
          name: 'Refund Store',
          status: 'ACTIVE',
        })
        .returning({ id: merchantBranches.id }),
    );
    await database.db.insert(rewardRuleVersions).values({
      name: 'Refund decision reward',
      marketId: market.id,
      merchantBranchId: branch.id,
      effectiveFrom: LONG_AGO,
      rewardRate: '0.05',
      capType: 'FLAT',
      capValue: '1000',
      minimumReward: '0',
      createdBy: ruleAuthor.adminUserId,
    });
    await database.db.insert(mcpAccounts).values({
      merchantBranchId: branch.id,
      marketId: market.id,
      availableBalance: '500',
      totalBalance: '500',
      status: 'ACTIVE',
    });
    const profile = one(
      await database.db
        .insert(serviceFeeProfiles)
        .values({
          code: `PKG_${suffix()}`,
          name: 'Ten percent',
          marketId: market.id,
        })
        .returning({ id: serviceFeeProfiles.id }),
    );
    const version = one(
      await database.db
        .insert(serviceFeeVersions)
        .values({
          serviceFeeProfileId: profile.id,
          rate: '10',
          effectiveFrom: LONG_AGO,
          status: 'ACTIVE',
          marketId: market.id,
        })
        .returning({ id: serviceFeeVersions.id }),
    );
    const assignment = one(
      await database.db
        .insert(merchantPackageAssignments)
        .values({
          merchantBranchId: branch.id,
          serviceFeeVersionId: version.id,
          status: 'ACTIVE',
          isDefault: true,
        })
        .returning({ id: merchantPackageAssignments.id }),
    );

    const secondGeneration = await createMember(market, { agent: true });
    const firstGeneration = await createMember(market, {
      agent: true,
      referrerId: secondGeneration,
    });
    const recruiter = await createMember(market, { agent: true });
    const memberId = await createMember(market, {
      referrerId: firstGeneration,
    });
    await database.db.insert(merchantAttributions).values({
      merchantAccountId: ownerAccountId,
      attributedEntityType: 'BRANCH',
      branchId: branch.id,
      recruiterMemberId: recruiter,
      attributionSource: 'REGISTRATION',
      attributionScope: 'PERMANENT',
      effectiveFrom: LONG_AGO,
      createdBy: ownerAccountId,
    });
    const qrToken = `qr-${randomUUID()}`;
    await database.db.insert(memberQrIdentities).values({
      memberId,
      publicQrId: `qr-public-${randomUUID()}`,
      tokenHash: sha256(qrToken),
      status: 'ACTIVE',
    });
    return {
      market,
      ownerAccountId,
      groupId: group.id,
      branchId: branch.id,
      ruleAuthorId: ruleAuthor.adminUserId,
      memberId,
      packageId: assignment.id,
      qrToken,
    };
  }

  async function createMarket(): Promise<Market> {
    // Commission tables hold two-character market codes.
    const index = marketSequence++;
    const code = String.fromCharCode(
      65 + Math.floor(index / 26),
      65 + (index % 26),
    );
    const market = one(
      await database.db
        .insert(markets)
        .values({
          code,
          name: `${code} Refund Market`,
          status: 'ACTIVE',
          currencyCode: 'MYR',
          timezone: TIMEZONE,
          defaultLocale: 'en-MY',
        })
        .returning({ id: markets.id }),
    );
    await database.db.insert(marketTransactionSettings).values({
      marketId: market.id,
      currencyCode: 'MYR',
      currencyScale: 2,
      minimumTransactionAmount: '1',
      maximumTransactionAmount: '10000',
    });
    return { id: market.id, code };
  }

  async function createAccount(): Promise<string> {
    return one(
      await database.db
        .insert(accounts)
        .values({
          publicId: `acct_${randomUUID()}`,
          email: `${randomUUID()}@example.com`,
          accountCountry: 'MY',
          status: 'ACTIVE',
        })
        .returning({ id: accounts.id }),
    ).id;
  }

  async function createMember(
    market: Market,
    options: { agent?: boolean; referrerId?: string },
  ): Promise<string> {
    const { id } = one(
      await database.db
        .insert(members)
        .values({
          accountId: await createAccount(),
          publicMemberId: `MEM${suffix()}`,
          referralCode: suffix(),
          status: 'ACTIVE',
          kycLevel: 'LEVEL_1',
        })
        .returning({ id: members.id }),
    );
    await database.db
      .insert(memberProfiles)
      .values({ memberId: id, displayName: 'Refund Member' });
    if (options.referrerId)
      await database.db.insert(referralRelationships).values({
        referrerId: options.referrerId,
        refereeId: id,
        createdAt: LONG_AGO,
      });
    if (options.agent)
      await database.db.insert(agentActivations).values({
        memberId: id,
        status: 'ACTIVE',
        market: market.code,
        activatedAt: LONG_AGO,
      });
    return id;
  }

  async function createAdmin(
    market: Market,
    roleCode = 'FINANCE_APPROVER',
  ): Promise<Admin> {
    const accountId = await createAccount();
    const { id: adminUserId } = one(
      await database.db
        .insert(adminUsers)
        .values({ accountId, displayName: roleCode, status: 'ACTIVE' })
        .returning({ id: adminUsers.id }),
    );
    const role = one(
      await database.db
        .select({ id: roles.id })
        .from(roles)
        .where(eq(roles.code, roleCode)),
    );
    await database.db
      .insert(roleAssignments)
      .values({ adminUserId, roleId: role.id });
    await database.db
      .insert(marketAccess)
      .values({ adminUserId, marketId: market.id });
    await database.db.insert(adminMfaFactors).values({
      accountId,
      adminUserId,
      factorType: 'TOTP',
      secretCiphertext: 'synthetic',
      secretNonce: 'synthetic',
      secretAuthTag: 'synthetic',
      keyId: 'synthetic',
      algorithm: 'AES-256-GCM',
      status: 'ACTIVE',
    });
    const { accessToken } = await auth.createAdminSession(
      accountId,
      adminUserId,
      { ipAddress: '127.0.0.1', userAgent: 'vitest' },
    );
    const session = one(
      await database.db
        .update(sessions)
        .set({
          currentAdminMarketId: market.id,
          currentAdminMarketSelectedAt: new Date(),
          marketContextVersion: 1,
        })
        .where(eq(sessions.accountId, accountId))
        .returning({ id: sessions.id }),
    );
    return {
      accountId,
      adminUserId,
      sessionId: session.id,
      token: accessToken,
    };
  }

  // ─── Small helpers ────────────────────────────────────────────────────

  async function onSourceDatabase(statement: string) {
    const pool = new Pool({ connectionString: sourceUrl, max: 1 });
    try {
      await pool.query(statement);
    } finally {
      await pool.end();
    }
  }

  async function rows<T extends object = Record<string, unknown>>(
    statement: string,
    values: unknown[],
  ): Promise<T[]> {
    return (await database.pool.query<T>(statement, values)).rows;
  }

  return {
    app,
    auth,
    corrections,
    database,
    worker,
    createAccount,
    createAdmin,
    createMarket,
    createMember,
    createShop,
    localDate,
    processCommissions,
    requestRefund,
    rows,
    sell,
    settle,
    stop,
  };
}

export function one<T>(found: T[]): T {
  if (found.length !== 1)
    throw new Error(`Expected one row, got ${found.length}.`);
  return found[0]!;
}

function suffix(): string {
  return randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase();
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
