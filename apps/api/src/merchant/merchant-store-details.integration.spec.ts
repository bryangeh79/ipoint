/** Store details and their review (D-099) on a private PostgreSQL database. */
import { randomUUID } from 'node:crypto';
import { merchantIndustries } from '@ipoint/types';
import supertest from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DiscoveryService } from '../discovery/discovery.service.js';
import {
  startSaleTestbed,
  type Admin,
  type SaleTestbed,
  type Shop,
} from '../transaction/__tests__/sale-ledger.helpers.js';
import type { MerchantStoreDetails } from './merchant-store-details.service.js';

const PASSWORD = 'Details-Password-123!';
const KL = { latitude: 3.139, longitude: 101.6869 };
const cafe = {
  category: 'food-drink',
  business_mode: 'both',
  coordinates: KL,
};
const webShop = {
  category: 'pets',
  business_mode: 'online',
  coordinates: null,
};
const cafeView = {
  category: { code: 'food-drink', name: 'Food and Beverage' },
  business_mode: 'both',
  coordinates: KL,
};
const nothing = { category: null, business_mode: null, coordinates: null };

describe('Store details (real PostgreSQL)', () => {
  let bed: SaleTestbed;
  let shop: Shop;
  let admin: Admin;
  let owner: string;
  let signIns = 0;

  beforeAll(async () => {
    bed = await startSaleTestbed();
  });

  beforeEach(async () => {
    shop = await bed.createShop();
    admin = await bed.createAdmin(shop.market, 'OPERATIONS_ADMIN');
    await run(
      'INSERT INTO merchant_profiles (merchant_branch_id) VALUES ($1)',
      [shop.branchId],
    );
    owner = await signInOwner(shop);
  });

  afterAll(async () => {
    await bed?.stop();
  });

  it('gives every market the primary industries of the application', async () => {
    const categories = await bed.rows(
      `SELECT code, name FROM merchant_categories
        WHERE market_id = $1 AND is_active ORDER BY sort_order`,
      [shop.market.id],
    );
    expect(categories).toEqual(
      merchantIndustries.map(({ code, label }) => ({ code, name: label })),
    );
  });

  it('shows approved details to members and keeps them while a change waits', async () => {
    await run(
      'UPDATE merchant_branches SET is_publicly_visible = true WHERE id = $1',
      [shop.branchId],
    );
    expect(await view()).toEqual({
      branch_id: shop.branchId,
      approved: nothing,
      latest_request: null,
    });
    // Listed without details: found, but not nearby or in the filters.
    expect(await found({})).toBe(true);
    expect(await nearby()).toBe(false);

    const { body } = await submit(cafe).expect(200);
    expect(body).toMatchObject({
      approved: nothing,
      latest_request: {
        status: 'PENDING',
        details: cafeView,
        review_note: null,
        reviewed_at: null,
      },
    });
    expect(await nearby()).toBe(false);
    const queue = await pending();
    expect(queue).toMatchObject({
      total: 1,
      items: [
        { branch_id: shop.branchId, approved: nothing, requested: cafeView },
      ],
    });

    await review(queue.items[0]!.id, { decision: 'APPROVE' }).expect(200);
    expect((await view()).approved).toEqual(cafeView);
    expect(await pending()).toEqual({ items: [], total: 0 });
    expect(await nearby()).toBe(true);
    expect(await found({ category: 'food-drink' })).toBe(true);
    expect(await found({ category: 'pets' })).toBe(false);
    expect(await found({ isOnline: true, isOffline: true })).toBe(true);

    await submit(webShop).expect(200);
    expect((await view()).approved).toEqual(cafeView);
    expect(await nearby()).toBe(true);
    const change = (await pending()).items[0]!;
    expect(change).toMatchObject({
      approved: cafeView,
      requested: { business_mode: 'online', coordinates: null },
    });
    await review(change.id, { decision: 'APPROVE' }).expect(200);
    expect(await nearby()).toBe(false);
    expect(await found({ category: 'food-drink' })).toBe(false);
    expect(await found({ category: 'pets' })).toBe(true);

    expect(await audits()).toEqual([
      ['merchant.store_details.submit', shop.ownerAccountId],
      ['merchant.store_details.approve', admin.adminUserId],
      ['merchant.store_details.submit', shop.ownerAccountId],
      ['merchant.store_details.approve', admin.adminUserId],
    ]);
  });

  it('returns a rejection with its reason and accepts a new request', async () => {
    await submit(cafe).expect(200);
    const { id } = (await pending()).items[0]!;
    await review(id, { decision: 'REJECT' }).expect(400);
    await review(id, { decision: 'REJECT', reason: '  ' }).expect(400);
    await review(id, { decision: 'REJECT', reason: 'Wrong street' }).expect(
      200,
    );
    expect(await view()).toMatchObject({
      approved: nothing,
      latest_request: { status: 'REJECTED', review_note: 'Wrong street' },
    });
    await submit(cafe).expect(200);
    expect((await view()).latest_request).toMatchObject({
      status: 'PENDING',
      review_note: null,
    });
  });

  it.each([
    ['a store without a location', { ...cafe, coordinates: null }],
    ['an online store with a location', { ...webShop, coordinates: KL }],
    ['no way of selling', { ...cafe, business_mode: undefined }],
    ['an unknown category', { ...cafe, category: 'coffee' }],
    [
      'an impossible latitude',
      { ...cafe, coordinates: { latitude: 91, longitude: 0 } },
    ],
    [
      'coordinates as text',
      { ...cafe, coordinates: { latitude: '3', longitude: '101' } },
    ],
    ['an unknown field', { ...cafe, is_publicly_visible: true }],
  ])('refuses %s', async (_name, input) => {
    const response = await submit(input).expect(400);
    expect(code(response.body)).toBe('VALIDATION_ERROR');
    expect((await view()).latest_request).toBeNull();
  });

  it('refuses a category that the market switched off', async () => {
    await run(
      `UPDATE merchant_categories SET is_active = false
        WHERE market_id = $1 AND code = 'food-drink'`,
      [shop.market.id],
    );
    const response = await submit(cafe).expect(409);
    expect(code(response.body)).toBe('MERCHANT_STORE_CATEGORY_UNAVAILABLE');
  });

  it('keeps one request for repeated and simultaneous submissions', async () => {
    const key = randomUUID();
    await submit(cafe, { key: '' }).expect(400);
    const same = await Promise.all([
      submit(cafe, { key }),
      submit(cafe, { key }),
    ]);
    expect(same.map(({ status }) => status)).toEqual([200, 200]);
    const others = await Promise.all([submit(cafe), submit(webShop)]);
    expect(others.map(({ body }) => code(body))).toEqual([
      'MERCHANT_STORE_DETAILS_PENDING',
      'MERCHANT_STORE_DETAILS_PENDING',
    ]);
    await submit(webShop, { key }).expect(409);
    expect((await pending()).total).toBe(1);
    expect(await audits()).toHaveLength(1);
  });

  it('keeps one decision when admins decide at the same time', async () => {
    await submit(cafe).expect(200);
    const { id } = (await pending()).items[0]!;
    const second = await bed.createAdmin(shop.market, 'SUPER_ADMIN');
    const responses = await Promise.all([
      review(id, { decision: 'APPROVE' }),
      review(id, { decision: 'REJECT', reason: 'No' }, { as: second }),
    ]);
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 409]);
    const refused = responses.find(({ status }) => status === 409)!;
    expect(code(refused.body)).toBe('MERCHANT_STORE_DETAILS_ALREADY_REVIEWED');
    const approved = responses[0].status === 200;
    expect(await view()).toMatchObject({
      approved: approved ? cafeView : nothing,
      latest_request: { status: approved ? 'APPROVED' : 'REJECTED' },
    });
    // Repeating the decision that stands changes nothing.
    await review(
      id,
      approved
        ? { decision: 'APPROVE' }
        : { decision: 'REJECT', reason: 'Again' },
    ).expect(200);
    expect(await audits()).toHaveLength(2);
  });

  it('keeps other owners, markets and roles out', async () => {
    const other = await bed.createShop();
    const otherOwner = await signInOwner(other);
    for (const [token, market] of [
      [otherOwner, shop.market.id],
      [otherOwner, other.market.id],
      [owner, other.market.id],
    ] as const) {
      await submit(cafe, { token, market }).expect(403);
      await supertest(bed.app.getHttpServer())
        .get(`/api/v1/merchant/branches/${shop.branchId}/store-details`)
        .set({ authorization: `Bearer ${token}`, 'x-market-id': market })
        .expect(403);
    }
    await submit(cafe).expect(200);
    const { id } = (await pending()).items[0]!;

    // The request belongs to another market than the one the Admin selected.
    const elsewhere = await bed.createAdmin(other.market, 'SUPER_ADMIN');
    await review(id, { decision: 'APPROVE' }, { as: elsewhere }).expect(409);
    const hidden = await review(
      id,
      { decision: 'APPROVE' },
      { as: elsewhere, market: other.market.id },
    ).expect(404);
    expect(code(hidden.body)).toBe('MERCHANT_STORE_DETAILS_NOT_FOUND');
    expect(await pending(elsewhere, other.market.id)).toEqual({
      items: [],
      total: 0,
    });
    for (const role of ['FINANCE_OPERATOR', 'KYC_REVIEWER'])
      await review(
        id,
        { decision: 'APPROVE' },
        { as: await bed.createAdmin(shop.market, role) },
      ).expect(403);
    expect((await view()).latest_request?.status).toBe('PENDING');
  });

  function submit(
    input: object,
    options: { key?: string; token?: string; market?: string } = {},
  ) {
    return supertest(bed.app.getHttpServer())
      .post(`/api/v1/merchant/branches/${shop.branchId}/store-details`)
      .set({
        authorization: `Bearer ${options.token ?? owner}`,
        'x-market-id': options.market ?? shop.market.id,
        'idempotency-key': options.key ?? randomUUID(),
      })
      .send(input);
  }

  async function view(): Promise<MerchantStoreDetails> {
    const { body } = await supertest(bed.app.getHttpServer())
      .get(`/api/v1/merchant/branches/${shop.branchId}/store-details`)
      .set({ authorization: `Bearer ${owner}`, 'x-market-id': shop.market.id })
      .expect(200);
    return body as MerchantStoreDetails;
  }

  async function pending(as = admin, market = shop.market.id) {
    const { body } = await supertest(bed.app.getHttpServer())
      .get(`/api/v1/admin/markets/${market}/store-details`)
      .set({ authorization: `Bearer ${as.token}` })
      .expect(200);
    return body as { items: Array<{ id: string }>; total: number };
  }

  function review(
    id: string,
    input: object,
    options: { as?: Admin; market?: string } = {},
  ) {
    return supertest(bed.app.getHttpServer())
      .post(
        `/api/v1/admin/markets/${options.market ?? shop.market.id}/store-details/${id}/review`,
      )
      .set({ authorization: `Bearer ${(options.as ?? admin).token}` })
      .send(input);
  }

  async function signInOwner(of: Shop): Promise<string> {
    await bed.auth.setPassword(of.ownerAccountId, PASSWORD);
    const [account] = await bed.rows<{ email: string }>(
      'UPDATE accounts SET email_verified_at = now() WHERE id = $1 RETURNING email',
      [of.ownerAccountId],
    );
    const { accessToken } = await bed.auth.login(account!.email, PASSWORD, {
      ipAddress: `10.0.0.${++signIns}`,
    });
    return accessToken;
  }

  async function memberAccount(): Promise<string> {
    await run(
      `INSERT INTO member_market_preferences (member_id, market_id, is_enabled, is_current)
       VALUES ($1, $2, true, true) ON CONFLICT DO NOTHING`,
      [shop.memberId, shop.market.id],
    );
    const [member] = await bed.rows<{ account_id: string }>(
      'SELECT account_id FROM members WHERE id = $1',
      [shop.memberId],
    );
    return member!.account_id;
  }

  async function found(filters: object): Promise<boolean> {
    const { items } = await bed.app
      .get(DiscoveryService)
      .listMerchants(await memberAccount(), {
        page: 1,
        pageSize: 10,
        ...filters,
      } as Parameters<DiscoveryService['listMerchants']>[1]);
    return items.length === 1;
  }

  async function nearby(): Promise<boolean> {
    const { items } = await bed.app
      .get(DiscoveryService)
      .findNearby(await memberAccount(), KL.latitude, KL.longitude, 5, {
        page: 1,
        pageSize: 10,
      });
    return items.length === 1;
  }

  async function audits() {
    const rows = await bed.rows<{ action: string; actor_id: string }>(
      `SELECT action, actor_id FROM audit_logs
        WHERE entity_id = $1 AND action LIKE 'merchant.store_details.%'
        ORDER BY occurred_at`,
      [shop.branchId],
    );
    return rows.map(({ action, actor_id }) => [action, actor_id]);
  }

  function code(body: unknown) {
    return (body as { error: { code: string } }).error.code;
  }

  function run(statement: string, values: unknown[]) {
    return bed.database.pool.query(statement, values);
  }
});
