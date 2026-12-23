/**
 * What members see of a store must match what checkout accepts (D-094, D-098).
 * Every case also has a market-wide rate, which checkout never uses.
 */
import { randomUUID } from 'node:crypto';
import { rewardRuleVersions, specialPercentages } from '@ipoint/database';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MerchantListingService } from '../merchant/merchant-listing.service.js';
import {
  one,
  startSaleTestbed,
  type SaleTestbed,
  type Shop,
} from '../transaction/__tests__/sale-ledger.helpers.js';
import { TransactionService } from '../transaction/transaction.service.js';
import { DiscoveryService } from './discovery.service.js';

const LONG_AGO = new Date('2020-01-01T00:00:00.000Z');
const NO_RATE = 'TRANSACTION_PACKAGE_REWARD_RATE_MISSING';
const NO_PACKAGE = 'TRANSACTION_PACKAGE_MISSING';

describe('Store visibility for members (real PostgreSQL)', () => {
  let bed: SaleTestbed;
  let shop: Shop;

  beforeAll(async () => {
    bed = await startSaleTestbed();
  });

  beforeEach(async () => {
    shop = await bed.createShop();
    await run('UPDATE reward_rule_versions SET archived_at = now()');
    await addRate({ rewardRate: '0.01' });
    await run(
      'INSERT INTO merchant_profiles (merchant_branch_id) VALUES ($1)',
      shop.branchId,
    );
    await setBranch('is_publicly_visible = true');
  });

  afterAll(async () => {
    await bed?.stop();
  });

  it('shows a special-fee store without revealing its fee', async () => {
    await sellSpecial();
    await addRate({ merchantBranchId: shop.branchId, rewardRate: '0.03' });

    const item = await expectListed('0.0300000000');
    expect(item.packages).toEqual([]);
    const detail = await discovery().getMerchant(
      await memberAccount(),
      item.merchantId,
    );
    expect(detail).toMatchObject({
      packages: [],
      dailyRewardRate: '0.0300000000',
    });
    expect(JSON.stringify([item, detail])).not.toMatch(/special|8\.0/iu);
    expect(await list({ query: 'Refund Store' })).toHaveLength(1);
    expect(await list({ query: 'Unrelated words' })).toHaveLength(0);
  });

  it('shows a special-fee store without a store rate, but no number', async () => {
    await sellSpecial();
    await addRate({ packageReference: 'C', rewardRate: '0.05' });
    await expectListed(null, NO_RATE);
  });

  it('shows the rate of a standard package', async () => {
    await sellStandard('C');
    await addRate({ packageReference: 'C', rewardRate: '0.05' });
    const item = await expectListed('0.0500000000');
    expect(item.packages.map(({ code }) => code)).toEqual(['C']);
  });

  it('prefers a store rate, unless it is above the package maximum', async () => {
    await sellStandard('A');
    await addRate({ packageReference: 'A', rewardRate: '0.0125' });
    await addRate({ merchantBranchId: shop.branchId, rewardRate: '0.01' });
    await expectListed('0.0100000000');
    await run(
      'UPDATE reward_rule_versions SET reward_rate = 0.05 WHERE merchant_branch_id = $1',
      shop.branchId,
    );
    await expectListed('0.0125000000');
  });

  it('never shows the market-wide rate for a package without its own', async () => {
    await sellStandard('C');
    await expectListed(null, NO_RATE);
  });

  it('shows no number when no rule caps the reward, as checkout refuses it', async () => {
    await run('UPDATE reward_rule_versions SET archived_at = now()');
    await sellStandard('C');
    await addRate({
      packageReference: 'C',
      rewardRate: '0.05',
      capType: 'NONE',
      capValue: '0',
    });
    await expectListed(null, 'TRANSACTION_REWARD_RULE_INVALID');
  });

  it.each(['PAUSED', 'PENDING_CHANGE'])(
    'hides a store whose special fee is %s',
    async (status) => {
      await sellSpecial();
      await addRate({ merchantBranchId: shop.branchId, rewardRate: '0.03' });
      await setAssignment('status = $2', status);
      await expectHidden(['NO_ACTIVE_PACKAGE']);
    },
  );

  it('hides a store without a package or special fee', async () => {
    await addRate({ merchantBranchId: shop.branchId, rewardRate: '0.03' });
    await withoutTriggers(
      'DELETE FROM merchant_package_assignments WHERE merchant_branch_id = $1',
      shop.branchId,
    );
    await expectHidden(['NO_ACTIVE_PACKAGE']);
  });

  it('hides a store whose special fee belongs to another market', async () => {
    await sellSpecial((await bed.createMarket()).id);
    await expectHidden(['NO_ACTIVE_PACKAGE']);
  });

  it('hides an unlisted or suspended special-fee store', async () => {
    await sellSpecial();
    await setBranch('is_publicly_visible = false');
    expect(await list()).toEqual([]);
    await setBranch("is_publicly_visible = true, status = 'SUSPENDED'");
    expect(await list()).toEqual([]);
    expect((await listing()).reasons).toEqual(['STORE_NOT_ACTIVE']);
  });

  it('does not show a store to members of another market', async () => {
    await sellSpecial();
    const elsewhere = await bed.createShop();
    expect(await list({}, elsewhere)).toEqual([]);
    await expect(
      discovery().getMerchant(await memberAccount(elsewhere), shop.branchId),
    ).rejects.toMatchObject({ code: 'DISCOVERY_MERCHANT_NOT_FOUND' });
  });

  it('shows the default when a store sells several packages', async () => {
    await sellSpecial();
    await addStandard('A');
    await addRate({ packageReference: 'A', rewardRate: '0.0125' });
    // The default is the special fee, which has no rate of its own.
    await expectListed(null, NO_RATE);
    await addRate({ merchantBranchId: shop.branchId, rewardRate: '0.03' });
    const item = await expectListed('0.0300000000');
    expect(item.packages.map(({ code }) => code)).toEqual(['A']);
  });

  // ─── What members, the store and checkout see ─────────────────────────

  /** One listed store whose rate equals the checkout quote, or its refusal. */
  async function expectListed(rate: string | null, refusal?: string) {
    const item = one(await list());
    expect(item.dailyRewardRate).toBe(rate);
    expect(await quote()).toBe(refusal ?? rate);
    expect(await listing()).toMatchObject({
      visible_to_members: true,
      reasons: [],
    });
    return item;
  }

  async function expectHidden(reasons: string[]) {
    expect(await list()).toEqual([]);
    await expect(
      discovery().getMerchant(await memberAccount(), shop.branchId),
    ).rejects.toMatchObject({ code: 'DISCOVERY_MERCHANT_NOT_FOUND' });
    expect(await listing()).toMatchObject({
      visible_to_members: false,
      reasons,
    });
    expect(await quote()).toBe(NO_PACKAGE);
  }

  /** The daily rate checkout uses for the default package, or its error code. */
  async function quote(): Promise<string> {
    const [assignment] = await run<{ id: string }>(
      `SELECT id FROM merchant_package_assignments
        WHERE merchant_branch_id = $1 AND is_default AND status = 'ACTIVE'
          AND (SELECT count(*) FROM merchant_package_assignments
                WHERE merchant_branch_id = $1) > 1`,
      shop.branchId,
    );
    try {
      const preview = await bed.app.get(TransactionService).createPreview(
        shop.ownerAccountId,
        {
          amount: '100.00',
          memberQrToken: shop.qrToken,
          marketId: shop.market.id,
          ...(assignment ? { packageId: assignment.id } : {}),
        },
        randomUUID(),
        shop.market.id,
        {},
      );
      return preview.rewardRate;
    } catch (error) {
      const code = (error as { response?: { code?: string } }).response?.code;
      if (!code) throw error;
      return code;
    }
  }

  function listing() {
    return bed.app.get(MerchantListingService).get(shop.branchId);
  }

  function discovery() {
    return bed.app.get(DiscoveryService);
  }

  async function list(filters: { query?: string } = {}, as = shop) {
    const { items } = await discovery().listMerchants(await memberAccount(as), {
      page: 1,
      pageSize: 10,
      sort: 'relevance',
      ...filters,
    });
    return items;
  }

  async function memberAccount(of = shop): Promise<string> {
    await run(
      `INSERT INTO member_market_preferences (member_id, market_id, is_enabled, is_current)
       VALUES ($1, $2, true, true) ON CONFLICT DO NOTHING`,
      of.memberId,
      of.market.id,
    );
    const [member] = await run<{ id: string }>(
      'SELECT account_id AS id FROM members WHERE id = $1',
      of.memberId,
    );
    return member!.id;
  }

  // ─── What the store sells ─────────────────────────────────────────────

  async function sellSpecial(marketId = shop.market.id) {
    const special = one(
      await bed.database.db
        .insert(specialPercentages)
        .values({
          rate: '8',
          marketId,
          description: 'Special eight percent',
          reason: 'Test',
          createdByAdminUserId: shop.ruleAuthorId,
        })
        .returning({ id: specialPercentages.id }),
    );
    await setAssignment(
      'service_fee_version_id = NULL, special_percentage_id = $2',
      special.id,
    );
  }

  async function sellStandard(code: string) {
    await setAssignment(
      `service_fee_version_id = (${STANDARD_VERSION}), special_percentage_id = NULL`,
      code,
    );
  }

  function addStandard(code: string) {
    return run(
      `INSERT INTO merchant_package_assignments
         (merchant_branch_id, service_fee_version_id, status, is_default)
       VALUES ($1, (${STANDARD_VERSION}), 'ACTIVE', false)`,
      shop.branchId,
      code,
    );
  }

  function setAssignment(change: string, value: string) {
    return withoutTriggers(
      `UPDATE merchant_package_assignments SET ${change} WHERE merchant_branch_id = $1`,
      shop.branchId,
      value,
    );
  }

  function setBranch(change: string) {
    return run(
      `UPDATE merchant_branches SET ${change} WHERE id = $1`,
      shop.branchId,
    );
  }

  function addRate(
    rule: Partial<typeof rewardRuleVersions.$inferInsert> & {
      rewardRate: string;
    },
  ) {
    return bed.database.db.insert(rewardRuleVersions).values({
      name: 'Store visibility',
      marketId: shop.market.id,
      createdBy: shop.ruleAuthorId,
      effectiveFrom: LONG_AGO,
      capType: 'RATIO',
      capValue: '1',
      minimumReward: '0',
      ...rule,
    });
  }

  /** Skips the rule that a store always has one active default package. */
  async function withoutTriggers(statement: string, ...values: unknown[]) {
    const client = await bed.database.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL session_replication_role = replica');
      await client.query(statement, values);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
  }

  function run<T extends object>(statement: string, ...values: unknown[]) {
    return bed.rows<T>(statement, values);
  }
});

const STANDARD_VERSION = `SELECT v.id FROM service_fee_versions v
  JOIN service_fee_profiles p ON p.id = v.service_fee_profile_id WHERE p.code = $2 LIMIT 1`;
