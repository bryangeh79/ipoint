/** Stores of a signed-in account and registration markets (D-102). */
import { randomUUID } from 'node:crypto';
import supertest from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  startSaleTestbed,
  type SaleTestbed,
  type Shop,
} from '../transaction/__tests__/sale-ledger.helpers.js';
import type { MerchantStore } from './merchant-stores.service.js';

const PASSWORD = 'Stores-Password-123!';

describe('Merchant stores (real PostgreSQL)', () => {
  let bed: SaleTestbed;
  let first: Shop;
  let second: Shop;
  let signIns = 0;

  beforeAll(async () => {
    bed = await startSaleTestbed();
  });
  beforeEach(async () => {
    // Each shop has its own owner, group and market.
    first = await bed.createShop();
    second = await bed.createShop();
    for (const [shop, name] of [
      [first, 'Alpha'],
      [second, 'Beta'],
    ] as const) {
      await rename(shop.branchId, name);
      await profile(shop.branchId);
    }
  });
  afterAll(async () => {
    await bed?.stop();
  });

  it('gives the owner only their own store, with what the page shows', async () => {
    const token = await signIn(first.ownerAccountId);
    const [expected] = await bed.rows<MerchantStore>(
      `SELECT b.id AS branch_id, b.market_id, b.name, b.merchant_id,
              m.name AS market_name, b.status::text AS status, 'full' AS access
         FROM merchant_branches b JOIN markets m ON m.id = b.market_id
        WHERE b.id = $1`,
      [first.branchId],
    );
    expect(await stores(token)).toEqual([expected]);
    expect(await canOpen(token, first)).toBe('full');
    expect(await canOpen(token, second)).toBe(undefined);
  });

  it.each(['OWNER', 'ADMIN', 'CASHIER'])(
    'offers a store %s sales only, as the other checks do',
    async (type) => {
      const staff = await account();
      await grant(staff, first, type);
      const token = await signIn(staff);
      expect(await stores(token)).toMatchObject([
        { branch_id: first.branchId, access: 'sales' },
      ]);
      expect(await canOpen(token, first)).toBe('sales');
      expect(await canOpen(token, second)).toBe(undefined);
    },
  );

  it('lists several stores in several markets with the access of each', async () => {
    const [branch] = await bed.rows<{ id: string }>(
      `INSERT INTO merchant_branches (merchant_group_id, merchant_id, market_id, name, status)
       SELECT merchant_group_id, $2, market_id, 'Gamma', 'SUSPENDED'
         FROM merchant_branches WHERE id = $1 RETURNING id`,
      [first.branchId, `OF${randomUUID().slice(0, 8)}`],
    );
    await profile(branch!.id);
    await grant(first.ownerAccountId, second, 'CASHIER');
    const token = await signIn(first.ownerAccountId);
    const seen = await stores(token);
    expect(
      seen.map(({ name, access, status, market_id }) => [
        name,
        access,
        status,
        market_id,
      ]),
    ).toEqual([
      ['Alpha', 'full', 'ACTIVE', first.market.id],
      ['Beta', 'sales', 'ACTIVE', second.market.id],
      ['Gamma', 'full', 'SUSPENDED', first.market.id],
    ]);
    expect(await canOpen(token, second)).toBe('sales');
    expect(await canOpen(token, { ...first, branchId: branch!.id })).toBe(
      'full',
    );
  });

  it('follows a removed access at once', async () => {
    const staff = await account();
    await grant(staff, first, 'CASHIER');
    const token = await signIn(staff);
    expect(await stores(token)).toHaveLength(1);
    await bed.rows(
      'DELETE FROM merchant_account_access WHERE account_id = $1',
      [staff],
    );
    expect(await stores(token)).toEqual([]);
    expect(await canOpen(token, first)).toBe(undefined);
  });

  it('gives an account without a store an empty list and takes no other account', async () => {
    const token = await signIn(await account());
    expect(await stores(token)).toEqual([]);
    const other = await get(
      `stores?account_id=${first.ownerAccountId}&accountId=${first.ownerAccountId}`,
      token,
    ).expect(200);
    expect(other.body).toEqual({ items: [] });
  });

  it('refuses the list without a sign-in', async () => {
    await get('stores').expect(401);
    await get('stores', 'not-a-token').expect(401);
  });

  it('names only active markets without a sign-in, and nothing else', async () => {
    await setMarket(second, 'INACTIVE');
    const { body } = await get('markets').expect(200);
    const { items } = body as { items: Array<{ id: string }> };
    const ids = items.map(({ id }) => id);
    expect(ids).toContain(first.market.id);
    expect(ids).not.toContain(second.market.id);
    for (const item of items)
      expect(Object.keys(item).sort()).toEqual(['code', 'id', 'name']);
  });

  it('refuses a registration in an unknown or inactive market', async () => {
    await setMarket(second, 'INACTIVE');
    for (const market of [randomUUID(), second.market.id]) {
      const email = `${randomUUID()}@example.test`;
      const response = await supertest(bed.app.getHttpServer())
        .post('/api/v1/merchant/register')
        .set('idempotency-key', randomUUID())
        .send({
          email,
          password: PASSWORD,
          otp_id: randomUUID(),
          otp_code: '000000',
          market_id: market,
          account_country: 'MY',
          channel: 'web',
          display_name: 'Nowhere',
          terms_version: 'merchant-terms-v1',
        })
        .expect(400);
      expect(JSON.stringify(response.body)).toContain(
        'MERCHANT_MARKET_INVALID',
      );
      expect(
        await bed.rows('SELECT id FROM accounts WHERE email = $1', [email]),
      ).toEqual([]);
    }
  });

  function get(path: string, token?: string) {
    const request = supertest(bed.app.getHttpServer()).get(
      `/api/v1/merchant/${path}`,
    );
    return token ? request.set('authorization', `Bearer ${token}`) : request;
  }

  async function stores(token: string): Promise<MerchantStore[]> {
    const { body } = await get('stores', token).expect(200);
    return (body as { items: MerchantStore[] }).items;
  }

  /** What the existing endpoints really allow. */
  async function canOpen(token: string, shop: Shop) {
    const market = shop.market.id;
    const owner = await get(`branches/${shop.branchId}/profile`, token).set(
      'x-market-id',
      market,
    );
    const sales = await get(
      `transactions?limit=1&branchId=${shop.branchId}`,
      token,
    ).set('x-market-id', market);
    if (owner.status === 200 && sales.status === 200) return 'full';
    expect(owner.status).toBe(403);
    if (sales.status === 200) return 'sales';
    expect(sales.status).toBe(403);
    return undefined;
  }

  async function rename(branchId: string, name: string) {
    await bed.rows('UPDATE merchant_branches SET name = $2 WHERE id = $1', [
      branchId,
      name,
    ]);
  }
  async function profile(branchId: string) {
    await bed.rows(
      'INSERT INTO merchant_profiles (merchant_branch_id) VALUES ($1)',
      [branchId],
    );
  }
  async function setMarket(shop: Shop, status: string) {
    await bed.rows('UPDATE markets SET status = $2 WHERE id = $1', [
      shop.market.id,
      status,
    ]);
  }
  async function grant(accountId: string, shop: Shop, type: string) {
    await bed.rows(
      `INSERT INTO merchant_account_access (account_id, merchant_group_id, access_type)
       SELECT $1, merchant_group_id, $3::auth_account_access_type
         FROM merchant_branches WHERE id = $2`,
      [accountId, shop.branchId, type],
    );
  }
  async function account(): Promise<string> {
    const [created] = await bed.rows<{ id: string }>(
      `INSERT INTO accounts (public_id, email, account_country, status)
       VALUES ($1, $2, 'MY', 'ACTIVE') RETURNING id`,
      [`acct_${randomUUID()}`, `${randomUUID()}@example.test`],
    );
    return created!.id;
  }
  async function signIn(accountId: string): Promise<string> {
    await bed.auth.setPassword(accountId, PASSWORD);
    const [found] = await bed.rows<{ email: string }>(
      'UPDATE accounts SET email_verified_at = now() WHERE id = $1 RETURNING email',
      [accountId],
    );
    const { accessToken } = await bed.auth.login(found!.email, PASSWORD, {
      ipAddress: `10.2.0.${++signIns}`,
    });
    return accessToken;
  }
});
