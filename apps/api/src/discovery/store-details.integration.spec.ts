/**
 * How approved store details (map location, category, online or in store)
 * decide what members find in Nearby, the filters and the store page (D-099).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  startSaleTestbed,
  type SaleTestbed,
  type Shop,
} from '../transaction/__tests__/sale-ledger.helpers.js';
import type { MerchantListQuery } from './discovery.dto.js';
import { DiscoveryService } from './discovery.service.js';

const HERE = { latitude: 3.139, longitude: 101.6869 };
const KM_PER_DEGREE = 111.195;
const IN_STORE = 'is_online = false, is_offline = true';
const ONLINE = 'is_online = true, is_offline = false';
const BOTH = 'is_online = true, is_offline = true';

describe('Store details for members (real PostgreSQL)', () => {
  let bed: SaleTestbed;
  let viewer: Shop;
  let accountId: string;

  beforeAll(async () => {
    bed = await startSaleTestbed();
  });

  // Every case has a market of its own; the viewer's own store stays unlisted.
  beforeEach(async () => {
    viewer = await bed.createShop();
    await run(
      `INSERT INTO member_market_preferences (member_id, market_id, is_enabled, is_current)
       VALUES ($1, $2, true, true)`,
      viewer.memberId,
      viewer.market.id,
    );
    const [member] = await run<{ id: string }>(
      'SELECT account_id AS id FROM members WHERE id = $1',
      viewer.memberId,
    );
    accountId = member!.id;
  });

  afterAll(async () => {
    await bed?.stop();
  });

  describe('Nearby', () => {
    it('lists stores by distance within the radius', async () => {
      await store('Four', { north: 4 });
      await store('One', { east: 1 });
      await store('Six', { north: 6 });
      await store('No location');

      const found = await nearby(5);
      expect(found.map(({ branchName }) => branchName)).toEqual([
        'One',
        'Four',
      ]);
      expect(found[0]!.distance).toBeCloseTo(1, 2);
      expect(found[1]!.distance).toBeCloseTo(4, 2);
      expect(await names(nearby(10))).toEqual(['One', 'Four', 'Six']);
    });

    it.each([
      ['the far north', { latitude: 60, longitude: 25 }],
      ['the far south', { latitude: -45, longitude: 170 }],
    ])('measures east and north alike in %s', async (_, from) => {
      await store('East', { from, east: 4.5 });
      await store('North', { from, north: 4.8 });
      const found = await nearby(5, {}, from);
      expect(found.map(({ branchName }) => branchName)).toEqual([
        'East',
        'North',
      ]);
      expect(found[0]!.distance).toBeCloseTo(4.5, 1);
      expect(found[1]!.distance).toBeCloseTo(4.8, 1);
    });

    it('leaves out a store that only sells online', async () => {
      await store('Online', { mode: ONLINE, north: 1 });
      await store('Both', { mode: BOTH, north: 2 });
      expect(await names(nearby(5))).toEqual(['Both']);
    });

    it('can be limited to a category', async () => {
      await store('Cafe', { north: 1, category: 'food-drink' });
      await store('Vet', { north: 2, category: 'pets' });
      expect(await names(nearby(5, { category: 'pets' }))).toEqual(['Vet']);
    });

    it.each([
      ['unlisted', 'is_publicly_visible = false'],
      ['suspended', "status = 'SUSPENDED'"],
    ])('never shows an %s store', async (_, change) => {
      const id = await store('Hidden', { north: 1, category: 'pets' });
      expect(await names(nearby(5))).toEqual(['Hidden']);
      await setBranch(id, change);
      expect(await nearby(5)).toEqual([]);
      expect(await list({ category: 'pets' })).toEqual([]);
      expect(await list({ isOffline: true })).toEqual([]);
      expect(await categories()).toEqual([]);
      await expect(detail(id)).rejects.toMatchObject({
        code: 'DISCOVERY_MERCHANT_NOT_FOUND',
      });
    });
  });

  it('offers only categories in which members can find a store', async () => {
    await store('Vet', { category: 'pets' });
    await store('Cafe', { category: 'food-drink' });
    await addCategory('automotive');
    await store('Unlisted', { category: 'property', listed: false });
    expect(await categories()).toEqual(['food-drink', 'pets']);

    await run(
      "UPDATE merchant_categories SET is_active = false WHERE market_id = $1 AND code = 'pets'",
      viewer.market.id,
    );
    expect(await categories()).toEqual(['food-drink']);
    expect(await list({ category: 'pets' })).toEqual([]);
  });

  it('finds a store that sells both ways under online and in store', async () => {
    await store('Shop');
    await store('Web', { mode: ONLINE });
    await store('Both', { mode: BOTH });
    await store('Not stated', { mode: 'is_online = false' });
    expect(await names(list({ isOnline: true }))).toEqual(['Both', 'Web']);
    expect(await names(list({ isOffline: true }))).toEqual(['Both', 'Shop']);
    expect(await list()).toHaveLength(4);
  });

  it('gives the location of a store that members can visit only', async () => {
    const shop = await store('Shop', { north: 0, category: 'pets' });
    expect(await detail(shop)).toMatchObject({
      coordinates: HERE,
      isOffline: true,
      category: { code: 'pets' },
      categories: [{ code: 'pets' }],
    });
    const web = await store('Web', { mode: ONLINE, north: 0 });
    expect(await detail(web)).toMatchObject({
      coordinates: null,
      isOffline: false,
    });
  });

  // ─── What members ask for ─────────────────────────────────────────────

  function discovery() {
    return bed.app.get(DiscoveryService);
  }

  async function nearby(
    radius: number,
    filters: { category?: string } = {},
    from = HERE,
  ) {
    const { items } = await discovery().findNearby(
      accountId,
      from.latitude,
      from.longitude,
      radius,
      { page: 1, pageSize: 50, ...filters },
    );
    return items;
  }

  async function list(filters: Partial<MerchantListQuery> = {}) {
    const { items } = await discovery().listMerchants(accountId, {
      page: 1,
      pageSize: 50,
      sort: 'name',
      ...filters,
    });
    return items;
  }

  async function names(items: Promise<Array<{ branchName: string }>>) {
    return (await items).map(({ branchName }) => branchName);
  }

  async function categories() {
    const found = await discovery().getCategories(accountId);
    return found.map(({ code }) => code);
  }

  function detail(branchId: string) {
    return discovery().getMerchant(accountId, branchId);
  }

  // ─── What stores have on file ─────────────────────────────────────────

  /** A listed store in the viewer's market, `north` and `east` in km. */
  async function store(
    name: string,
    details: {
      mode?: string;
      north?: number;
      east?: number;
      from?: typeof HERE;
      category?: string;
      listed?: boolean;
    } = {},
  ): Promise<string> {
    const { north, east, from = HERE } = details;
    const [branch] = await run<{ id: string }>(
      `INSERT INTO merchant_branches
         (merchant_group_id, market_id, merchant_id, name, status, is_publicly_visible)
       SELECT merchant_group_id, market_id, gen_random_uuid()::text, $2, 'ACTIVE', $3
         FROM merchant_branches WHERE id = $1 RETURNING id`,
      viewer.branchId,
      name,
      details.listed ?? true,
    );
    const { id } = branch!;
    await run(
      `INSERT INTO merchant_package_assignments
         (merchant_branch_id, service_fee_version_id, special_percentage_id, status, is_default)
       SELECT $2, service_fee_version_id, special_percentage_id, status, is_default
         FROM merchant_package_assignments WHERE merchant_branch_id = $1`,
      viewer.branchId,
      id,
    );
    await run(
      'INSERT INTO merchant_profiles (merchant_branch_id) VALUES ($1)',
      id,
    );
    await setBranch(id, details.mode ?? IN_STORE);
    if (north !== undefined || east !== undefined) {
      const perDegreeEast =
        KM_PER_DEGREE * Math.cos((from.latitude * Math.PI) / 180);
      await run(
        'UPDATE merchant_branches SET coordinates = point($2, $3) WHERE id = $1',
        id,
        from.longitude + (east ?? 0) / perDegreeEast,
        from.latitude + (north ?? 0) / KM_PER_DEGREE,
      );
    }
    if (details.category) {
      await run(
        `INSERT INTO merchant_branch_categories
           (merchant_branch_id, category_id, market_id, is_primary)
         VALUES ($1, $2, $3, true)`,
        id,
        await addCategory(details.category),
        viewer.market.id,
      );
    }
    return id;
  }

  async function addCategory(code: string): Promise<string> {
    const [category] = await run<{ id: string }>(
      `INSERT INTO merchant_categories (market_id, code, name) VALUES ($1, $2, $2)
       ON CONFLICT (market_id, code) DO UPDATE SET name = excluded.name RETURNING id`,
      viewer.market.id,
      code,
    );
    return category!.id;
  }

  function setBranch(id: string, change: string) {
    return run(`UPDATE merchant_branches SET ${change} WHERE id = $1`, id);
  }

  function run<T extends object>(statement: string, ...values: unknown[]) {
    return bed.rows<T>(statement, values);
  }
});
