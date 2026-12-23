/**
 * A store rate follows the maximum of the package the store sells (D-096), and
 * the daily iPoint of earlier sales follows the rate of each day (D-097).
 * Every case runs on a private PostgreSQL database.
 */
import { randomUUID } from 'node:crypto';
import {
  merchantPackageAssignments,
  rewardRuleVersions,
  serviceFeeProfiles,
  serviceFeeVersions,
  specialPercentages,
} from '@ipoint/database';
import { and, eq } from 'drizzle-orm';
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
import { DiscoveryService } from '../discovery/discovery.service.js';
import { readMemberPurchaseRewards } from '../reward/purchase-reward-read.js';
import {
  one,
  startSaleTestbed,
  type Admin,
  type SaleTestbed,
  type Shop,
} from '../transaction/__tests__/sale-ledger.helpers.js';
import { TransactionService } from '../transaction/transaction.service.js';

const LONG_AGO = new Date('2020-01-01T00:00:00.000Z');
const LATER = new Date('2021-01-01T00:00:00.000Z');

describe('Store rate package maximum (real PostgreSQL)', () => {
  let bed: SaleTestbed;
  let shop: Shop;
  let admin: Admin;

  beforeAll(async () => {
    bed = await startSaleTestbed();
  });

  beforeEach(async () => {
    shop = await bed.createShop();
    await bed.database.db
      .delete(rewardRuleVersions)
      .where(eq(rewardRuleVersions.merchantBranchId, shop.branchId));
    admin = await bed.createAdmin(shop.market, 'SUPER_ADMIN');
  });

  afterAll(async () => {
    await bed?.stop();
  });

  it.each([
    ['A', '0.0125', '0.012501'],
    ['B', '0.025', '0.025001'],
    ['C', '0.05', '0.050001'],
    ['D', '0.05', '0.050001'],
    ['E', '0.05', '0.050001'],
    ['F', '0.05', '0.050001'],
  ])(
    'package %s accepts %s and refuses %s on both routes',
    async (code, maximum, above) => {
      await sellOnly(await assign(code));
      expect(await limit()).toEqual({
        merchant_branch_id: shop.branchId,
        max_rate_per_day: maximum,
        package_reference: code,
      });

      const refused = await create({ rate: above }).expect(422);
      const direct = await createDirect(above).expect(422);
      if (maximum === '0.05') {
        expect(refused.body.error.code).toBe(
          'REWARD_RATE_EXCEEDS_GOVERNANCE_LIMIT',
        );
      } else {
        expect(refused.body.error).toMatchObject({
          code: 'REWARD_RATE_EXCEEDS_PACKAGE_MAX',
          details: { packageReference: code, maxRatePerDay: maximum },
        });
        expect(direct.body.error.code).toBe(
          'ADMIN_REWARD_STORE_RATE_EXCEEDS_PACKAGE_MAX',
        );
      }
      expect(await storeRules()).toHaveLength(0);

      await create({ rate: maximum }).expect(201);
      await createDirect(maximum, bed.localDate(-2)).expect(201);
    },
  );

  it('limits a store with only a special fee by the 0.05% ceiling', async () => {
    await sellOnly(await assignSpecial());
    expect(await limit()).toMatchObject({
      max_rate_per_day: '0.05',
      package_reference: null,
    });
    await create({ rate: '0.050001' }).expect(422);
    await create({ rate: '0.05' }).expect(201);
  });

  it('uses the lowest maximum when a store sells several packages', async () => {
    await sellOnly(await assign('C'));
    await assign('B');
    expect(await limit()).toMatchObject({ package_reference: 'B' });
    await create({ rate: '0.03' }).expect(422);
    await create({ rate: '0.025' }).expect(201);
  });

  it('uses the package on sale when the rate starts', async () => {
    const change = midnight(-3);
    await sellOnly(await assign('C', { effectiveTo: change }));
    await assign('A', { effectiveFrom: change, status: 'SCHEDULED' });
    expect(await limit()).toMatchObject({ package_reference: 'C' });
    expect(await limit(bed.localDate(-2))).toMatchObject({
      package_reference: 'C',
    });
    expect(await limit(bed.localDate(-3))).toMatchObject({
      package_reference: 'A',
    });
    await create({ rate: '0.05', effective_date: bed.localDate(-2) }).expect(
      201,
    );
    await create({ rate: '0.05', effective_date: bed.localDate(-3) }).expect(
      422,
    );
    await create({ rate: '0.0125', effective_date: bed.localDate(-3) }).expect(
      201,
    );
  });

  it('keeps limiting by the current package when its version ends first', async () => {
    await sellOnly(await assign('A', { effectiveTo: midnight(-2) }));
    await create({ rate: '0.05', effective_date: bed.localDate(-3) }).expect(
      422,
    );
  });

  it('stops using a store rate at checkout after a move to a lower package', async () => {
    const packageC = await assign('C');
    await sellOnly(packageC);
    // The older, lower store rate was replaced and must not come back.
    await addRule({ merchantBranchId: shop.branchId, rewardRate: '0.01' });
    await addRule({
      merchantBranchId: shop.branchId,
      rewardRate: '0.05',
      capValue: '0.8',
      effectiveFrom: LATER,
    });
    expect(await storeLabel('0.05')).toEqual({ checkout_use: 'OWN_CAP' });
    const oldSale = await bed.sell({ ...shop, packageId: packageC }, 2);
    const openQuote = await quote(packageC);
    expect(openQuote).toMatchObject({
      rewardRate: '0.0500000000',
      rewardCap: '80.0000000000',
    });

    const packageA = await assign('A');
    await sellOnly(packageA);
    expect(await storeLabel('0.05')).toEqual({
      checkout_use: 'RATE_NOT_USED',
      above_max_for_packages: ['A'],
    });
    // Package A has no rate yet; a market-wide rate never stands in.
    await addRule({ rewardRate: '0.02' });
    await expect(quote(packageA)).rejects.toMatchObject({
      response: { code: 'TRANSACTION_PACKAGE_REWARD_RATE_MISSING' },
    });

    await addRule({
      packageReference: 'A',
      rewardRate: '0.012',
      capValue: '0.5',
    });
    expect(await quote(packageA)).toMatchObject({
      rewardRate: '0.0120000000',
      expectedDailyRewardAmount: '0.0120000000',
      rewardCap: '50.0000000000',
    });
    expect(await discoveryRate()).toBe('0.0120000000');
    const newSale = await bed.sell({ ...shop, packageId: packageA }, 2);

    // A quote given before the move is confirmed on its own terms.
    await confirm(openQuote.previewSessionId);
    expect(
      await bed.rows(
        `SELECT reward_rate::text AS rate, reward_cap::text AS cap,
                merchant_package_snapshot->>'packageReference' AS package
           FROM transactions WHERE merchant_branch_id = $1 ORDER BY transaction_number`,
        [shop.branchId],
      ),
    ).toEqual([
      { rate: '0.0500000000', cap: '80.0000000000', package: 'C' },
      { rate: '0.0120000000', cap: '50.0000000000', package: 'A' },
      { rate: '0.0500000000', cap: '80.0000000000', package: 'C' },
    ]);

    // Both sales follow the rates still in effect for their own package.
    await bed.settle(shop, 1);
    expect(await credited(oldSale.id)).toEqual(['0.0500000000']);
    expect(await credited(newSale.id)).toEqual(['0.0120000000']);
    expect(await nextCredits()).toMatchObject({
      [oldSale.number]: { rate: '0.0500000000' },
      [newSale.number]: { rate: '0.0120000000' },
    });
  });

  describe('daily iPoint of an earlier package A sale', () => {
    let packageA: string;
    const storeRate = (rewardRate: string, daysAgo?: number) =>
      addRule({
        merchantBranchId: shop.branchId,
        rewardRate,
        ...(daysAgo === undefined ? {} : { effectiveFrom: midnight(daysAgo) }),
      });
    const packageRate = (rewardRate: string, daysAgo?: number) =>
      addRule({
        packageReference: 'A',
        rewardRate,
        ...(daysAgo === undefined ? {} : { effectiveFrom: midnight(daysAgo) }),
      });
    const sellA = (daysAgo: number) =>
      bed.sell({ ...shop, packageId: packageA }, daysAgo);

    /** Settles the days in order; the wallet must foretell the last one. */
    async function creditEach(saleNumber: string, ...days: number[]) {
      const last = days.at(-1)!;
      await bed.settle(shop, ...days.slice(0, -1));
      const foretold = await onDay(last, nextCredits);
      await bed.settle(shop, last);
      return foretold[saleNumber];
    }

    beforeEach(async () => {
      packageA = await assign('A');
      await sellOnly(packageA);
    });

    it('follows a changed package rate while the store rate is too high', async () => {
      await storeRate('0.05');
      await packageRate('0.005');
      const sale = await sellA(4);
      const recorded = await saleTerms(sale.id);
      expect(recorded).toMatchObject({ rate: '0.0050000000' });
      await packageRate('0.01', 2);
      const foretold = await creditEach(sale.number, 3, 2);
      expect(await credits(sale.id)).toEqual([
        { rate: '0.0050000000', amount: '0.0050000000' },
        { rate: '0.0100000000', amount: '0.0100000000' },
      ]);
      expect(foretold).toEqual({
        rate: '0.0100000000',
        amount: '0.0100000000',
      });
      expect(await saleTerms(sale.id)).toEqual(recorded);
    });

    it('follows a changed store rate that stays within the maximum', async () => {
      await packageRate('0.005');
      await storeRate('0.01');
      const sale = await sellA(4);
      await storeRate('0.0125', 2);
      const foretold = await creditEach(sale.number, 3, 2);
      expect(await credits(sale.id)).toMatchObject([
        { rate: '0.0100000000' },
        { rate: '0.0125000000' },
      ]);
      expect(foretold).toMatchObject({ rate: '0.0125000000' });
    });

    it('uses the package A rate once the store sells a higher package at a higher rate', async () => {
      await packageRate('0.005');
      await storeRate('0.01');
      const sale = await sellA(4);
      await sellOnly(await assign('C'));
      await storeRate('0.05', 2);
      await packageRate('0.007', 1);
      const foretold = await creditEach(sale.number, 3, 2, 1);
      expect(await credits(sale.id)).toMatchObject([
        { rate: '0.0100000000' },
        { rate: '0.0050000000' },
        { rate: '0.0070000000' },
      ]);
      expect(foretold).toMatchObject({ rate: '0.0070000000' });
    });

    it('uses the recorded rate when the package has none, before a market-wide rate', async () => {
      await storeRate('0.01');
      const sale = await sellA(4);
      await addRule({ rewardRate: '0.02' });
      await sellOnly(await assign('C'));
      await storeRate('0.05', 3);
      const foretold = await creditEach(sale.number, 3, 2);
      expect(await credits(sale.id)).toMatchObject([
        { rate: '0.0100000000' },
        { rate: '0.0100000000' },
      ]);
      expect(foretold).toMatchObject({ rate: '0.0100000000' });
    });

    it('keeps the recorded rate within the package maximum', async () => {
      const packageC = await assign('C');
      await sellOnly(packageC);
      await storeRate('0.05');
      const sale = await bed.sell({ ...shop, packageId: packageC }, 4);
      // Such a sale can no longer be made, so its stored package is rewritten.
      await bed.database.pool.query(`
        ALTER TABLE transactions DISABLE TRIGGER USER;
        UPDATE transactions SET merchant_package_snapshot =
          jsonb_set(merchant_package_snapshot, '{packageReference}', '"A"')
         WHERE id = '${sale.id}';
        ALTER TABLE transactions ENABLE TRIGGER USER;`);
      await packageRate('0.01', 2);
      const foretold = await creditEach(sale.number, 3, 2);
      expect(await credits(sale.id)).toEqual([
        { rate: '0.0125000000', amount: '0.0125000000' },
        { rate: '0.0100000000', amount: '0.0100000000' },
      ]);
      expect(foretold).toMatchObject({ rate: '0.0100000000' });
    });

    it('stops at the recorded cap and never credits a day twice', async () => {
      await storeRate('0.05');
      // 0.00012 of RM100 is a cap of 0.012 iPoint.
      await addRule({
        packageReference: 'A',
        rewardRate: '0.005',
        capValue: '0.00012',
      });
      const sale = await sellA(5);
      // The later cap is for new sales only.
      await packageRate('0.01', 3);
      const foretold = await creditEach(sale.number, 4, 3);
      expect(foretold).toMatchObject({ amount: '0.0070000000' });
      const expected = [
        { rate: '0.0050000000', amount: '0.0050000000' },
        { rate: '0.0100000000', amount: '0.0070000000' },
      ];
      expect(await credits(sale.id)).toEqual(expected);
      await bed.settle(shop, 3, 2);
      expect(await credits(sale.id)).toEqual(expected);
      expect(
        await bed.rows(
          `SELECT plan.status::text, plan.total_earned::text AS earned,
                  wallet.available_balance::text AS available
             FROM reward_plans plan JOIN member_wallet_accounts wallet
               ON wallet.member_id = plan.member_id AND wallet.market_id = plan.market_id
            WHERE plan.source_id = $1`,
          [sale.id],
        ),
      ).toEqual([
        {
          status: 'CAPPED',
          earned: '0.0120000000',
          available: '0.0120000000',
        },
      ]);
    });
  });

  it('follows the package rate for an earlier sale without a store rate', async () => {
    const packageC = await assign('C');
    await sellOnly(packageC);
    await addRule({ packageReference: 'C', rewardRate: '0.03' });
    const sale = await bed.sell({ ...shop, packageId: packageC }, 3);
    await addRule({
      packageReference: 'C',
      rewardRate: '0.04',
      effectiveFrom: midnight(1),
    });
    await bed.settle(shop, 2, 1);
    expect(await credited(sale.id)).toEqual(['0.0300000000', '0.0400000000']);
  });

  it('labels a rate used for one package and not for another', async () => {
    const packageC = await assign('C');
    await sellOnly(packageC);
    await addRule({ merchantBranchId: shop.branchId, rewardRate: '0.04' });
    await addRule({ packageReference: 'B', rewardRate: '0.02' });
    const packageB = await assign('B');
    expect(await storeLabel('0.04')).toEqual({
      checkout_use: 'OWN_CAP',
      above_max_for_packages: ['B'],
    });
    expect((await quote(packageC)).rewardRate).toBe('0.0400000000');
    expect((await quote(packageB)).rewardRate).toBe('0.0200000000');
  });

  it('replays a repeated request after the store moved to a lower package', async () => {
    await sellOnly(await assign('C'));
    const key = randomUUID();
    const same = await Promise.all(
      [1, 2, 3].map(() => create({ rate: '0.05' }, { key })),
    );
    expect(same.map((response) => response.status)).toEqual([201, 201, 201]);
    await sellOnly(await assign('A'));
    const replay = await create({ rate: '0.05' }, { key }).expect(201);
    expect(replay.body.id).toBe(same[0]!.body.id);
    expect(await storeRules()).toHaveLength(1);

    // A refused key is not used up: the corrected request can reuse it.
    const next = { effective_date: bed.localDate(-2) };
    const retry = randomUUID();
    await create({ ...next, rate: '0.05' }, { key: retry }).expect(422);
    await create({ ...next, rate: '0.0125' }, { key: retry }).expect(201);
  });

  it('guards the limit lookup and creation by role and market', async () => {
    await sellOnly(await assign('A'));
    const elsewhere = await bed.createShop();
    await readLimit(admin, shop.market.id, elsewhere.branchId).expect(404);
    await readLimit(admin, elsewhere.market.id, elsewhere.branchId).expect(409);
    await readLimit(null, shop.market.id, shop.branchId).expect(401);
    await readLimit(admin, shop.market.id, shop.branchId, 'soon').expect(400);

    const auditor = await bed.createAdmin(
      shop.market,
      'SUPPORT_READONLY_AUDITOR',
    );
    await readLimit(auditor, shop.market.id, shop.branchId).expect(200);
    await create({ rate: '0.01' }, { actor: auditor }).expect(403);
    await create({
      rate: '0.01',
      merchant_branch_id: elsewhere.branchId,
    }).expect(404);
    expect(await storeRules()).toHaveLength(0);
  });

  function readLimit(
    actor: Admin | null,
    marketId: string,
    branchId: string,
    date?: string,
  ) {
    const request = supertest(bed.app.getHttpServer())
      .get(
        `/api/v1/admin/reward-ops/markets/${marketId}/stores/${branchId}/rate-limit`,
      )
      .query(date ? { effective_date: date } : {});
    return actor
      ? request.set('authorization', `Bearer ${actor.token}`)
      : request;
  }

  async function limit(date?: string) {
    return (
      await readLimit(admin, shop.market.id, shop.branchId, date).expect(200)
    ).body;
  }

  function create(
    change: Record<string, unknown>,
    options: { key?: string; actor?: Admin } = {},
  ) {
    return supertest(bed.app.getHttpServer())
      .post(`/api/v1/admin/reward-ops/markets/${shop.market.id}/rules`)
      .set('authorization', `Bearer ${(options.actor ?? admin).token}`)
      .set('idempotency-key', options.key ?? randomUUID())
      .send({
        merchant_branch_id: shop.branchId,
        rate: '0.01',
        cap_percent: '80',
        effective_date: bed.localDate(-1),
        reason: 'Store rate',
        ...change,
      });
  }

  function createDirect(rewardRate: string, date = bed.localDate(-1)) {
    return supertest(bed.app.getHttpServer())
      .post('/api/v1/admin/rewards/rules')
      .set('authorization', `Bearer ${admin.token}`)
      .set('idempotency-key', randomUUID())
      .send({
        name: 'Direct store rate',
        effectiveFrom: new Date(`${date}T00:00:00+08:00`).toISOString(),
        rewardRate,
        capType: 'RATIO',
        capValue: '1',
        marketId: shop.market.id,
        merchantBranchId: shop.branchId,
        reason: 'Store rate',
      });
  }

  function quote(packageId: string) {
    return bed.app.get(TransactionService).createPreview(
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

  function confirm(previewSessionId: string) {
    return bed.app
      .get(TransactionService)
      .confirm(shop.ownerAccountId, previewSessionId, {}, randomUUID(), {});
  }

  function storeRules() {
    return bed.database.db
      .select({ id: rewardRuleVersions.id })
      .from(rewardRuleVersions)
      .where(eq(rewardRuleVersions.merchantBranchId, shop.branchId));
  }

  /** What the Admin list says about the store rate of this value. */
  async function storeLabel(rate: string) {
    const { body } = await supertest(bed.app.getHttpServer())
      .get(`/api/v1/admin/reward-ops/markets/${shop.market.id}/rules`)
      .set('authorization', `Bearer ${admin.token}`)
      .expect(200);
    const { checkout_use, above_max_for_packages } = one(
      (body.rules as Array<Record<string, unknown>>).filter(
        (rule) =>
          rule['merchant_branch_id'] === shop.branchId &&
          rule['reward_rate'] === rate,
      ),
    );
    return {
      checkout_use,
      ...(above_max_for_packages ? { above_max_for_packages } : {}),
    };
  }

  /** The rate a member sees on the store page. */
  async function discoveryRate() {
    await bed.database.pool.query(
      `INSERT INTO merchant_profiles (merchant_branch_id)
       VALUES ($1)`,
      [shop.branchId],
    );
    await bed.database.pool.query(
      `UPDATE merchant_branches SET is_publicly_visible = true WHERE id = $1`,
      [shop.branchId],
    );
    const discovery = bed.app.get(DiscoveryService);
    const market = vi
      .spyOn(discovery, 'resolveCurrentMarket')
      .mockResolvedValue({
        id: shop.market.id,
        timezone: 'Asia/Kuala_Lumpur',
        currencyCode: 'MYR',
      });
    try {
      const { items } = await discovery.listMerchants(shop.ownerAccountId, {
        page: 1,
        pageSize: 10,
      } as Parameters<DiscoveryService['listMerchants']>[1]);
      return one(items).dailyRewardRate;
    } finally {
      market.mockRestore();
    }
  }

  function credits(saleId: string) {
    return bed.rows<{ rate: string; amount: string }>(
      `SELECT accrual.applied_rate::text AS rate, accrual.amount::text AS amount
         FROM reward_daily_accruals accrual
         JOIN reward_plans plan ON plan.id = accrual.reward_plan_id
        WHERE plan.source_id = $1 ORDER BY accrual.market_local_date`,
      [saleId],
    );
  }

  async function credited(saleId: string) {
    return (await credits(saleId)).map((credit) => credit.rate);
  }

  function saleTerms(saleId: string) {
    return bed
      .rows(
        `SELECT reward_rate::text AS rate, reward_cap::text AS cap,
                reward_rule_version_id AS rule
           FROM transactions WHERE id = $1`,
        [saleId],
      )
      .then(one);
  }

  /** The next daily credit each sale shows in the member wallet. */
  async function nextCredits() {
    await bed.database.pool.query(
      `INSERT INTO member_market_preferences (member_id, market_id, is_enabled)
       VALUES ($1, $2, true) ON CONFLICT DO NOTHING`,
      [shop.memberId, shop.market.id],
    );
    const { items } = await readMemberPurchaseRewards(
      bed.database.db,
      shop.memberId,
      { marketId: shop.market.id, page: 1, pageSize: 20 },
    );
    return Object.fromEntries(
      items.map(({ transactionNumber, nextCredit }) => [
        transactionNumber,
        nextCredit && { rate: nextCredit.dailyRate, amount: nextCredit.amount },
      ]),
    );
  }

  /** Runs just after midnight in the market, this many days ago. */
  async function onDay<T>(daysAgo: number, run: () => Promise<T>): Promise<T> {
    vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(
      new Date(midnight(daysAgo).getTime() + 1000),
    );
    try {
      return await run();
    } finally {
      vi.useRealTimers();
    }
  }

  function midnight(daysAgo: number) {
    return new Date(`${bed.localDate(daysAgo)}T00:00:00+08:00`);
  }

  async function addRule(
    rule: Partial<typeof rewardRuleVersions.$inferInsert>,
  ) {
    await bed.database.db.insert(rewardRuleVersions).values({
      name: 'Test rate',
      marketId: shop.market.id,
      createdBy: shop.ruleAuthorId,
      effectiveFrom: LONG_AGO,
      rewardRate: '0.02',
      capType: 'RATIO',
      capValue: '1',
      minimumReward: '0',
      ...rule,
    });
  }

  /** Assigns a package by its letter beside what the store already sells. */
  async function assign(
    code: string,
    version: Partial<typeof serviceFeeVersions.$inferInsert> = {},
  ): Promise<string> {
    const { db } = bed.database;
    await db
      .insert(serviceFeeProfiles)
      .values({ code, name: `Package ${code}`, marketId: null })
      .onConflictDoNothing();
    const profile = one(
      await db
        .select({ id: serviceFeeProfiles.id })
        .from(serviceFeeProfiles)
        .where(eq(serviceFeeProfiles.code, code)),
    );
    const { id } = one(
      await db
        .insert(serviceFeeVersions)
        .values({
          serviceFeeProfileId: profile.id,
          rate: '10',
          effectiveFrom: LONG_AGO,
          status: 'ACTIVE',
          marketId: shop.market.id,
          ...version,
        })
        .returning({ id: serviceFeeVersions.id }),
    );
    return addAssignment({ serviceFeeVersionId: id });
  }

  async function assignSpecial(): Promise<string> {
    const { id } = one(
      await bed.database.db
        .insert(specialPercentages)
        .values({
          rate: '8',
          marketId: shop.market.id,
          description: 'Special',
          reason: 'Test',
          createdByAdminUserId: shop.ruleAuthorId,
        })
        .returning({ id: specialPercentages.id }),
    );
    return addAssignment({ specialPercentageId: id });
  }

  async function addAssignment(
    item: Partial<typeof merchantPackageAssignments.$inferInsert>,
  ) {
    return one(
      await bed.database.db
        .insert(merchantPackageAssignments)
        .values({
          merchantBranchId: shop.branchId,
          status: 'ACTIVE',
          isDefault: false,
          ...item,
        })
        .returning({ id: merchantPackageAssignments.id }),
    ).id;
  }

  /** Makes this the default package and pauses every other one. */
  async function sellOnly(assignmentId: string) {
    await bed.database.db.transaction(async (tx) => {
      await tx
        .update(merchantPackageAssignments)
        .set({ status: 'PAUSED', isDefault: false })
        .where(eq(merchantPackageAssignments.merchantBranchId, shop.branchId));
      await tx
        .update(merchantPackageAssignments)
        .set({ status: 'ACTIVE', isDefault: true })
        .where(
          and(
            eq(merchantPackageAssignments.id, assignmentId),
            eq(merchantPackageAssignments.merchantBranchId, shop.branchId),
          ),
        );
    });
  }
});
