/**
 * Checkout uses only an iPoint rate set for the store or its package (D-094).
 * Every case also has market-wide and global rates that must never be used.
 */
import { randomUUID } from 'node:crypto';
import {
  merchantPackageAssignments,
  rewardRuleVersions,
  specialPercentages,
} from '@ipoint/database';
import { and, eq, isNull } from 'drizzle-orm';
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
import { TransactionService } from '../transaction.service.js';
import {
  one,
  startSaleTestbed,
  type SaleTestbed,
  type Shop,
} from './sale-ledger.helpers.js';

const LONG_AGO = new Date('2020-01-01T00:00:00.000Z');
const DAY = 86_400_000;
const MISSING = {
  status: 409,
  response: { code: 'TRANSACTION_PACKAGE_REWARD_RATE_MISSING' },
};

describe('Checkout package rate (real PostgreSQL)', () => {
  let bed: SaleTestbed;
  let sales: TransactionService;
  let shop: Shop;

  beforeAll(async () => {
    bed = await startSaleTestbed();
    sales = bed.app.get(TransactionService);
    const author = (await bed.createShop()).ruleAuthorId;
    await addRule({ createdBy: author, marketId: null, rewardRate: '0.09' });
  });

  beforeEach(async () => {
    shop = await bed.createShop();
    await removeStoreRate();
    await addRule({ rewardRate: '0.01' });
  });

  afterAll(async () => {
    await bed?.stop();
  });

  it('refuses a package without its own rate and records nothing', async () => {
    const packageId = await assignStandardPackage('C');
    await addRule({ packageReference: 'B', rewardRate: '0.02' });

    await expect(quote(packageId)).rejects.toMatchObject(MISSING);

    const written = await bed.rows(
      `SELECT 1 FROM transaction_preview_sessions WHERE merchant_branch_id = $1
       UNION ALL
       SELECT 1 FROM transaction_idempotency_records WHERE merchant_branch_id = $1`,
      [shop.branchId],
    );
    expect(written).toEqual([]);
  });

  it('returns the refusal over HTTP, and accepts the same request once a rate exists', async () => {
    const packageId = await assignStandardPackage('C');
    const password = `Synthetic-${randomUUID()}-Aa1!`;
    await bed.auth.setPassword(shop.ownerAccountId, password);
    const [owner] = await bed.rows<{ email: string }>(
      'SELECT email FROM accounts WHERE id = $1',
      [shop.ownerAccountId],
    );
    const { accessToken } = await bed.auth.login(owner!.email, password);
    const key = randomUUID();
    const send = () =>
      supertest(bed.app.getHttpServer())
        .post('/api/v1/merchant/transactions/preview')
        .set('authorization', `Bearer ${accessToken}`)
        .set('idempotency-key', key)
        .set('x-market-id', shop.market.id)
        .send({ amount: '100.00', memberQrToken: shop.qrToken, packageId });

    const refused = await send().expect(409);
    expect(refused.body).toMatchObject({
      error: { code: 'TRANSACTION_PACKAGE_REWARD_RATE_MISSING' },
    });
    await addRule({ packageReference: 'C', rewardRate: '0.05' });
    const accepted = await send().expect(201);
    expect(accepted.body).toMatchObject({ rewardRate: '0.0500000000' });
  });

  it.each(['A', 'B', 'C', 'D', 'E', 'F'])(
    'uses the rate of package %s',
    async (reference) => {
      const packageId = await assignStandardPackage(reference);
      await addRule({
        packageReference: reference,
        rewardRate: '0.0125',
      });
      expect(await quote(packageId)).toMatchObject({
        rewardRate: '0.0125000000',
        expectedDailyRewardAmount: '0.0125000000',
      });
    },
  );

  it.each([
    ['starts later', { effectiveFrom: new Date(Date.now() + DAY) }],
    ['has ended', { effectiveTo: new Date(Date.now() - DAY) }],
    ['was archived', { archivedAt: new Date() }],
  ])('refuses a package whose own rate %s', async (_, period) => {
    const packageId = await assignStandardPackage('C');
    await addRule({ packageReference: 'C', rewardRate: '0.05', ...period });
    await expect(quote(packageId)).rejects.toMatchObject(MISSING);
  });

  it('ignores the package and store rates of another market', async () => {
    const packageId = await assignStandardPackage('C');
    const other = await bed.createShop();
    await addRule({
      marketId: other.market.id,
      packageReference: 'C',
      rewardRate: '0.05',
    });
    await expect(quote(packageId)).rejects.toMatchObject(MISSING);
  });

  it('refuses a special fee, which has no package letter, until the store has a rate', async () => {
    const special = one(
      await bed.database.db
        .insert(specialPercentages)
        .values({
          rate: '8',
          marketId: shop.market.id,
          description: 'Special eight percent',
          reason: 'Test',
          createdByAdminUserId: shop.ruleAuthorId,
        })
        .returning({ id: specialPercentages.id }),
    );
    const packageId = await assignPackage({ specialPercentageId: special.id });
    for (const packageReference of ['A', 'B', 'C', 'D', 'E', 'F'])
      await addRule({ packageReference, rewardRate: '0.0125' });
    await expect(quote(packageId)).rejects.toMatchObject(MISSING);

    await addRule({ merchantBranchId: shop.branchId, rewardRate: '0.03' });
    expect(await quote(packageId)).toMatchObject({
      serviceFeeRate: '8.000000',
      rewardRate: '0.0300000000',
    });
  });

  it('completes an accepted quote and keeps paying it after the rate is removed', async () => {
    const packageId = await assignStandardPackage('C');
    const rule = await addRule({
      packageReference: 'C',
      rewardRate: '0.05',
    });
    vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(
      new Date(`${bed.localDate(2)}T01:00:00+08:00`),
    );
    let transactionNumber: string;
    try {
      const accepted = await quote(packageId);
      await archive(rule);
      await expect(quote(packageId)).rejects.toMatchObject(MISSING);
      const receipt = await sales.confirm(
        shop.ownerAccountId,
        accepted.previewSessionId,
        {},
        randomUUID(),
        {},
      );
      transactionNumber = receipt.transactionNumber;
    } finally {
      vi.useRealTimers();
    }

    const [sale] = await bed.rows(
      `SELECT reward_rate::text AS rate, daily_reward_amount::text AS daily
         FROM transactions WHERE transaction_number = $1::bigint`,
      [transactionNumber],
    );
    expect(sale).toEqual({ rate: '0.0500000000', daily: '0.0500000000' });
    // Daily settlement keeps its existing rule lookup, market rate included.
    await bed.settle(shop, 1);
    const credited = await bed.rows(
      `SELECT accrual.amount::text AS amount FROM reward_daily_accruals accrual
        JOIN transaction_reward_links link ON link.reward_plan_id = accrual.reward_plan_id
        JOIN transactions t ON t.id = link.transaction_id
       WHERE t.transaction_number = $1::bigint`,
      [transactionNumber],
    );
    expect(credited).toEqual([{ amount: '0.0100000000' }]);
  });

  function quote(packageId: string) {
    return sales.createPreview(
      shop.ownerAccountId,
      {
        amount: '100.00',
        memberQrToken: shop.qrToken,
        packageId,
        marketId: shop.market.id,
      },
      randomUUID(),
      shop.market.id,
      {},
    );
  }

  async function addRule(
    rule: Partial<typeof rewardRuleVersions.$inferInsert> & {
      rewardRate: string;
    },
  ): Promise<string> {
    return one(
      await bed.database.db
        .insert(rewardRuleVersions)
        .values({
          name: 'Package rate test',
          marketId: shop?.market.id,
          createdBy: shop?.ruleAuthorId,
          effectiveFrom: LONG_AGO,
          capType: 'RATIO',
          capValue: '1',
          minimumReward: '0',
          ...rule,
        })
        .returning({ id: rewardRuleVersions.id }),
    ).id;
  }

  async function archive(ruleId: string) {
    await bed.database.db
      .update(rewardRuleVersions)
      .set({ archivedAt: new Date() })
      .where(eq(rewardRuleVersions.id, ruleId));
  }

  /** The shared shop comes with a store rate that these cases must not use. */
  async function removeStoreRate() {
    await bed.database.db
      .update(rewardRuleVersions)
      .set({ archivedAt: new Date() })
      .where(
        and(
          eq(rewardRuleVersions.merchantBranchId, shop.branchId),
          isNull(rewardRuleVersions.archivedAt),
        ),
      );
  }

  async function assignStandardPackage(reference: string) {
    const [version] = await bed.rows<{ id: string }>(
      `SELECT v.id FROM service_fee_versions v
         JOIN service_fee_profiles p ON p.id = v.service_fee_profile_id
        WHERE p.code = $1`,
      [reference],
    );
    return assignPackage({ serviceFeeVersionId: version!.id });
  }

  async function assignPackage(
    source: { serviceFeeVersionId: string } | { specialPercentageId: string },
  ) {
    return one(
      await bed.database.db
        .insert(merchantPackageAssignments)
        .values({
          merchantBranchId: shop.branchId,
          status: 'ACTIVE',
          ...source,
        })
        .returning({ id: merchantPackageAssignments.id }),
    ).id;
  }
});
