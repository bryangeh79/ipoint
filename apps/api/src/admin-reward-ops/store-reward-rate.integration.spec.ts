/**
 * An Admin store rate lets a store on a special fee check out (D-095).
 * Every case goes through HTTP and a private PostgreSQL database.
 */
import { randomUUID } from 'node:crypto';
import {
  mcpAccounts,
  merchantAccountAccess,
  merchantBranches,
  merchantGroups,
  merchantPackageAssignments,
  rewardRuleVersions,
  specialPercentages,
} from '@ipoint/database';
import { eq } from 'drizzle-orm';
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
import {
  one,
  startSaleTestbed,
  type Admin,
  type SaleTestbed,
  type Shop,
} from '../transaction/__tests__/sale-ledger.helpers.js';
import { TransactionService } from '../transaction/transaction.service.js';

const LONG_AGO = new Date('2020-01-01T00:00:00.000Z');
const MISSING = {
  status: 409,
  response: { code: 'TRANSACTION_PACKAGE_REWARD_RATE_MISSING' },
};

describe('Store reward rate (real PostgreSQL)', () => {
  let bed: SaleTestbed;
  let shop: Shop;
  let admin: Admin;
  let special: string;

  beforeAll(async () => {
    bed = await startSaleTestbed();
  });

  beforeEach(async () => {
    shop = await bed.createShop();
    // The shared shop starts with a store rate; these cases create their own.
    await bed.database.db
      .delete(rewardRuleVersions)
      .where(eq(rewardRuleVersions.merchantBranchId, shop.branchId));
    admin = await bed.createAdmin(shop.market, 'SUPER_ADMIN');
    special = await assignSpecialFee(shop, shop.branchId);
  });

  afterAll(async () => {
    await bed?.stop();
  });

  it('refuses checkout without a store rate, then uses that rate from its start', async () => {
    const other = await secondStore();
    await expect(quote(shop, special)).rejects.toMatchObject(MISSING);

    const created = await create(admin, {}).expect(201);
    expect(created.body).toMatchObject({
      package_reference: null,
      merchant_branch_id: shop.branchId,
      reward_rate: '0.03',
      cap_percent: '80',
      effective_from_local: `${bed.localDate(-1)} 00:00:00`,
    });
    // Scheduled for tomorrow, so today is still refused.
    await expect(quote(shop, special)).rejects.toMatchObject(MISSING);

    await onDay(1, async () => {
      expect(await quote(shop, special)).toMatchObject({
        serviceFeeRate: '8.000000',
        rewardRate: '0.0300000000',
        rewardCap: '80.0000000000',
      });
      await expect(quote(other.shop, other.packageId)).rejects.toMatchObject(
        MISSING,
      );
    });
  });

  it('keeps the recorded terms of an earlier sale when the rate changes', async () => {
    await create(admin, {}).expect(201);
    await create(admin, {
      rate: '0.01',
      cap_percent: '50',
      effective_date: bed.localDate(-3),
    }).expect(201);
    const sell = async () => {
      const preview = await quote(shop, special);
      return bed.app
        .get(TransactionService)
        .confirm(
          shop.ownerAccountId,
          preview.previewSessionId,
          {},
          randomUUID(),
          {},
        );
    };
    const before = await onDay(1, sell);
    const terms = () =>
      bed.rows(
        `SELECT to_jsonb(t) AS sale FROM transactions t WHERE transaction_number = $1::bigint`,
        [before.transactionNumber],
      );
    const stored = await terms();
    const after = await onDay(3, sell);
    expect(await terms()).toEqual(stored);
    expect(
      await bed.rows(
        `SELECT reward_rate::text AS rate FROM transactions
          WHERE transaction_number = ANY($1::bigint[]) ORDER BY created_at`,
        [[before.transactionNumber, after.transactionNumber]],
      ),
    ).toEqual([{ rate: '0.0300000000' }, { rate: '0.0100000000' }]);
  });

  it('refuses a store of another market and an unknown store', async () => {
    const elsewhere = await bed.createShop();
    for (const merchant_branch_id of [elsewhere.branchId, randomUUID()]) {
      const refused = await create(admin, { merchant_branch_id }).expect(404);
      expect(refused.body.error.code).toBe('REWARD_STORE_NOT_FOUND');
    }
    const wrongMarket = await create(
      admin,
      { merchant_branch_id: elsewhere.branchId },
      { marketId: elsewhere.market.id },
    ).expect(409);
    expect(wrongMarket.body.error.code).toBe('MARKET_CONTEXT_MISMATCH');
    expect(await storeRules(elsewhere.branchId)).toHaveLength(1);
    expect(await storeRules()).toHaveLength(0);
  });

  it.each([
    'OPERATIONS_ADMIN',
    'FINANCE_OPERATOR',
    'FINANCE_APPROVER',
    'KYC_REVIEWER',
    'SUPPORT_READONLY_AUDITOR',
  ])('refuses %s', async (role) => {
    const actor = await bed.createAdmin(shop.market, role);
    await create(actor, {}).expect(403);
    expect(await storeRules()).toHaveLength(0);
  });

  it.each([
    ['today', () => ({ effective_date: bed.localDate(0) }), 422],
    ['a past date', () => ({ effective_date: bed.localDate(1) }), 422],
    ['a rate above the limit', () => ({ rate: '0.050001' }), 422],
    ['a cap above 100%', () => ({ cap_percent: '100.000001' }), 422],
    [
      'a confirmed cap above 100%',
      () => ({ cap_percent: '150', cap_above_100_confirmed: true }),
      422,
    ],
    ['a cap of zero', () => ({ cap_percent: '0' }), 400],
    ['a package and a store', () => ({ package_reference: 'C' }), 400],
    ['no target', () => ({ merchant_branch_id: undefined }), 400],
    ['no reason', () => ({ reason: ' ' }), 400],
  ])('refuses %s', async (_, change, status) => {
    await create(admin, change()).expect(status);
    expect(await storeRules()).toHaveLength(0);
  });

  it.each([
    ['no cap', { capType: 'NONE', capValue: '0' }],
    ['a fixed cap', { capType: 'FLAT', capValue: '100' }],
    ['a cap above 100%', { capType: 'RATIO', capValue: '1.00000001' }],
  ])(
    'applies the same store cap rule on the other route: %s',
    async (_, cap) => {
      const send = (body: object) =>
        supertest(bed.app.getHttpServer())
          .post('/api/v1/admin/rewards/rules')
          .set('authorization', `Bearer ${admin.token}`)
          .set('idempotency-key', randomUUID())
          .send({
            name: 'Direct store rate',
            effectiveFrom: new Date(
              `${bed.localDate(-1)}T00:00:00+08:00`,
            ).toISOString(),
            rewardRate: '0.03',
            marketId: shop.market.id,
            merchantBranchId: shop.branchId,
            reason: 'Special fee store',
            ...body,
          });
      const refused = await send(cap).expect(422);
      expect(refused.body.error.code).toBe('ADMIN_REWARD_STORE_CAP_INVALID');
      expect(await storeRules()).toHaveLength(0);
      await send({ capType: 'RATIO', capValue: '1' }).expect(201);
    },
  );

  it('creates one rate and one audit record for repeated and concurrent requests', async () => {
    const key = randomUUID();
    const same = await Promise.all(
      [1, 2, 3].map(() => create(admin, {}, { key })),
    );
    expect(same.map((response) => response.status)).toEqual([201, 201, 201]);
    expect(new Set(same.map((response) => response.body.id)).size).toBe(1);

    const changed = await create(admin, { rate: '0.02' }, { key }).expect(409);
    expect(changed.body.error.code).toBe('REWARD_IDEMPOTENCY_CONFLICT');
    const again = await create(admin, {}).expect(409);
    expect(again.body.error.code).toBe('REWARD_EFFECTIVE_WINDOW_OVERLAP');

    const [rule, ...extra] = await storeRules();
    expect(extra).toEqual([]);
    const audits = await bed.rows(
      `SELECT actor_id AS actor, market_id AS market, reason,
              "after"->>'merchantBranchId' AS store
         FROM audit_logs
        WHERE action = 'reward.rule_version.create' AND entity_id = $1`,
      [rule!.id],
    );
    expect(audits).toEqual([
      {
        actor: admin.adminUserId,
        market: shop.market.id,
        reason: 'Special fee store',
        store: shop.branchId,
      },
    ]);
  });

  it('reports what checkout does with every rule', async () => {
    const uses = async () => {
      const { body } = await supertest(bed.app.getHttpServer())
        .get(`/api/v1/admin/reward-ops/markets/${shop.market.id}/rules`)
        .set('authorization', `Bearer ${admin.token}`)
        .expect(200);
      return Object.fromEntries(
        (body.rules as Array<Record<string, string>>).map((rule) => [
          rule['name'],
          rule['checkout_use'],
        ]),
      );
    };
    const none = { capType: 'NONE' as const, capValue: '0' };
    await addRule('store', { ...none, merchantBranchId: shop.branchId });
    await addRule('package', { ...none, packageReference: 'C' });
    await addRule('ended', {
      ...none,
      packageReference: 'B',
      effectiveTo: new Date('2021-01-01T00:00:00.000Z'),
    });
    expect(await uses()).toEqual({
      store: 'NO_CAP',
      package: 'NO_CAP',
      ended: null,
    });
    await expect(quote(shop, special)).rejects.toThrow();

    await addRule('market', { capType: 'RATIO', capValue: '0.5' });
    expect(await uses()).toMatchObject({
      store: 'SHARED_CAP',
      package: 'SHARED_CAP',
      market: 'RATE_NOT_USED',
    });
    expect(await quote(shop, special)).toMatchObject({
      rewardRate: '0.0200000000',
      rewardCap: '50.0000000000',
    });

    await create(admin, {}).expect(201);
    expect(await uses()).toMatchObject({ 'Store Reward Rate': 'OWN_CAP' });
  });

  function create(
    actor: Admin,
    change: Record<string, unknown>,
    options: { key?: string; marketId?: string } = {},
  ) {
    return supertest(bed.app.getHttpServer())
      .post(
        `/api/v1/admin/reward-ops/markets/${options.marketId ?? shop.market.id}/rules`,
      )
      .set('authorization', `Bearer ${actor.token}`)
      .set('idempotency-key', options.key ?? randomUUID())
      .send({
        merchant_branch_id: shop.branchId,
        rate: '0.03',
        cap_percent: '80',
        effective_date: bed.localDate(-1),
        reason: 'Special fee store',
        ...change,
      });
  }

  function quote(store: Shop, packageId: string) {
    return bed.app.get(TransactionService).createPreview(
      store.ownerAccountId,
      {
        amount: '100.00',
        memberQrToken: store.qrToken,
        packageId,
        marketId: store.market.id,
      },
      randomUUID(),
      store.market.id,
      {},
    );
  }

  /** Runs at 01:00 market time, this many days from now. */
  async function onDay<T>(days: number, run: () => Promise<T>): Promise<T> {
    vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(
      new Date(`${bed.localDate(-days)}T01:00:00+08:00`),
    );
    try {
      return await run();
    } finally {
      vi.useRealTimers();
    }
  }

  function storeRules(branchId = shop.branchId) {
    return bed.database.db
      .select({ id: rewardRuleVersions.id })
      .from(rewardRuleVersions)
      .where(eq(rewardRuleVersions.merchantBranchId, branchId));
  }

  async function addRule(
    name: string,
    rule: Partial<typeof rewardRuleVersions.$inferInsert>,
  ) {
    await bed.database.db.insert(rewardRuleVersions).values({
      name,
      marketId: shop.market.id,
      createdBy: shop.ruleAuthorId,
      effectiveFrom: LONG_AGO,
      rewardRate: '0.02',
      minimumReward: '0',
      ...rule,
    });
  }

  /** Gives the store a special fee, which has no package letter. */
  async function assignSpecialFee(
    owner: Shop,
    branchId: string,
    isDefault = false,
  ) {
    const { id } = one(
      await bed.database.db
        .insert(specialPercentages)
        .values({
          rate: '8',
          marketId: owner.market.id,
          description: 'Special eight percent',
          reason: 'Test',
          createdByAdminUserId: owner.ruleAuthorId,
        })
        .returning({ id: specialPercentages.id }),
    );
    return one(
      await bed.database.db
        .insert(merchantPackageAssignments)
        .values({
          merchantBranchId: branchId,
          specialPercentageId: id,
          status: 'ACTIVE',
          isDefault,
        })
        .returning({ id: merchantPackageAssignments.id }),
    ).id;
  }

  /** Another special-fee store in the same market, with its own owner. */
  async function secondStore() {
    const { db } = bed.database;
    const ownerAccountId = await bed.createAccount();
    const group = one(
      await db
        .insert(merchantGroups)
        .values({
          accountId: ownerAccountId,
          marketId: shop.market.id,
          name: 'Second group',
        })
        .returning({ id: merchantGroups.id }),
    );
    await db.insert(merchantAccountAccess).values({
      accountId: ownerAccountId,
      merchantGroupId: group.id,
      accessType: 'PRIMARY_OWNER',
    });
    const branch = one(
      await db
        .insert(merchantBranches)
        .values({
          merchantGroupId: group.id,
          merchantId: `ST${randomUUID().slice(0, 8).toUpperCase()}`,
          marketId: shop.market.id,
          name: 'Second store',
          status: 'ACTIVE',
        })
        .returning({ id: merchantBranches.id }),
    );
    await db.insert(mcpAccounts).values({
      merchantBranchId: branch.id,
      marketId: shop.market.id,
      availableBalance: '500',
      totalBalance: '500',
      status: 'ACTIVE',
    });
    const packageId = await assignSpecialFee(shop, branch.id, true);
    return {
      shop: { ...shop, ownerAccountId, branchId: branch.id },
      packageId,
    };
  }
});
