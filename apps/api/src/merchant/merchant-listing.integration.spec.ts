/** Listing a store for members (D-098) on a private PostgreSQL database. */
import { randomUUID } from 'node:crypto';
import supertest from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DiscoveryService } from '../discovery/discovery.service.js';
import {
  startSaleTestbed,
  type Admin,
  type SaleTestbed,
  type Shop,
} from '../transaction/__tests__/sale-ledger.helpers.js';

const PASSWORD = 'Listing-Password-123!';

describe('Store listing (real PostgreSQL)', () => {
  let bed: SaleTestbed;
  let shop: Shop;
  let admin: Admin;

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
  });

  afterAll(async () => {
    await bed?.stop();
  });

  it('lists a store that members can then find, and takes it off again', async () => {
    const owner = await signInOwner();
    expect(await ownerView(owner)).toEqual({
      branch_id: shop.branchId,
      is_listed: false,
      visible_to_members: false,
      can_be_listed: false,
      reasons: ['NOT_LISTED_YET', 'STORE_PAGE_NOT_APPROVED'],
    });
    await publishPage();
    expect(await ownerView(owner)).toMatchObject({
      can_be_listed: true,
      reasons: ['NOT_LISTED_YET'],
    });
    expect(await found()).toBe(false);

    const { body } = await send(true).expect(200);
    expect(body).toEqual({
      branch_id: shop.branchId,
      is_listed: true,
      visible_to_members: true,
      can_be_listed: false,
      reasons: [],
    });
    expect(await ownerView(owner)).toEqual(body);
    expect(await found()).toBe(true);

    await send(false, { reason: 'Owner asked' }).expect(200);
    expect(await found()).toBe(false);
    expect(await ownerView(owner)).toMatchObject({
      is_listed: false,
      can_be_listed: true,
      reasons: ['UNLISTED'],
    });
    expect(await audits()).toEqual([
      { action: 'merchant.list', reason: 'Ready', actor: admin.adminUserId },
      {
        action: 'merchant.unlist',
        reason: 'Owner asked',
        actor: admin.adminUserId,
      },
    ]);
  });

  it('names everything that is missing', async () => {
    await setStatus('PENDING_KYC');
    const refused = await send(true).expect(409);
    expect(code(refused.body)).toBe('MERCHANT_LISTING_REQUIREMENTS_NOT_MET');
    expect(JSON.stringify(refused.body)).toContain(
      'The store is not active. Its store page has no approved content.',
    );
    expect(await audits()).toEqual([]);
  });

  it.each(['DRAFT', 'PENDING', 'REJECTED', 'ARCHIVED'])(
    'does not accept %s store content',
    async (status) => {
      await publishPage({ status });
      await send(true).expect(409);
    },
  );

  it('does not accept an expired promotion as a store page', async () => {
    await publishPage({ expiresAt: new Date(Date.now() - 1000) });
    await send(true).expect(409);
  });

  it('lists a store without a current package but says members cannot find it', async () => {
    await publishPage();
    // An assigned fee version cannot be edited, so its end is written directly.
    await bed.database.pool.query(`
      ALTER TABLE service_fee_versions DISABLE TRIGGER USER;
      UPDATE service_fee_versions SET effective_to = now()
       WHERE id IN (SELECT service_fee_version_id FROM merchant_package_assignments
                     WHERE merchant_branch_id = '${shop.branchId}');
      ALTER TABLE service_fee_versions ENABLE TRIGGER USER;`);
    const { body } = await send(true).expect(200);
    expect(body).toMatchObject({
      is_listed: true,
      visible_to_members: false,
      reasons: ['NO_ACTIVE_PACKAGE'],
    });
    expect(await found()).toBe(false);
  });

  it('requires a reason and an idempotency key', async () => {
    await publishPage();
    await send(true, { reason: '  ' }).expect(400);
    await send(true, { key: '' }).expect(400);
    expect(await found()).toBe(false);
  });

  it('refuses admins without the permission or the market', async () => {
    await publishPage();
    for (const role of [
      'FINANCE_OPERATOR',
      'FINANCE_APPROVER',
      'KYC_REVIEWER',
      'SUPPORT_READONLY_AUDITOR',
    ])
      await send(true, {
        as: await bed.createAdmin(shop.market, role),
      }).expect(403);

    const elsewhere = await bed.createAdmin(
      await bed.createMarket(),
      'SUPER_ADMIN',
    );
    // The selected market must match the address and the store.
    await send(true, { as: elsewhere }).expect(409);
    const [market] = await bed.rows<{ id: string }>(
      'SELECT current_admin_market_id AS id FROM sessions WHERE id = $1',
      [elsewhere.sessionId],
    );
    await send(true, { as: elsewhere, marketId: market!.id }).expect(403);
    expect(await found()).toBe(false);
    expect(await audits()).toEqual([]);
  });

  it('shows the listing only to the owner of the store', async () => {
    const other = await bed.createShop();
    const token = await signInOwner(other);
    await supertest(bed.app.getHttpServer())
      .get(`/api/v1/merchant/branches/${shop.branchId}/listing`)
      .set({ authorization: `Bearer ${token}`, 'x-market-id': shop.market.id })
      .expect(403);
  });

  it('counts repeated and simultaneous requests once', async () => {
    await publishPage();
    const key = randomUUID();
    const second = await bed.createAdmin(shop.market, 'SUPER_ADMIN');
    const responses = await Promise.all([
      send(true, { key }),
      send(true, { key }),
      send(true),
      send(true, { as: second }),
    ]);
    expect(responses.map((response) => response.status)).toEqual([
      200, 200, 200, 200,
    ]);
    expect(await audits()).toHaveLength(1);

    await send(false).expect(200);
    // An old request that arrives again does not list the store again.
    await send(true, { key }).expect(200);
    expect(await found()).toBe(false);
    // The same key cannot carry another request.
    await send(false, { key }).expect(409);
    expect(await audits()).toHaveLength(2);
  });

  it('hides a suspended store and shows it again after reactivation', async () => {
    await publishPage();
    await approveMerchant();
    await send(true).expect(200);
    await act('suspend').expect(200);
    expect(await found()).toBe(false);
    expect(await ownerView(await signInOwner())).toMatchObject({
      is_listed: true,
      visible_to_members: false,
      reasons: ['STORE_NOT_ACTIVE'],
    });
    await act('reactivate').expect(200);
    expect(await found()).toBe(true);

    // Unlisting while suspended keeps the store hidden afterwards.
    await act('suspend').expect(200);
    await send(false).expect(200);
    await act('reactivate').expect(200);
    expect(await found()).toBe(false);
  });

  it('never shows a store that is suspended while it is being listed', async () => {
    await publishPage();
    const [listed, suspended] = await Promise.all([send(true), act('suspend')]);
    expect(suspended.status).toBe(200);
    expect([200, 409]).toContain(listed.status);
    expect(await found()).toBe(false);
  });

  function send(
    listed: boolean,
    options: {
      as?: Admin;
      key?: string;
      reason?: string;
      marketId?: string;
    } = {},
  ) {
    return post(
      'listing',
      { listed, reason: options.reason ?? 'Ready' },
      options,
    );
  }

  function act(action: 'suspend' | 'reactivate') {
    return post(action, { reason: 'Check' });
  }

  function post(
    action: string,
    body: object,
    options: { as?: Admin; key?: string; marketId?: string } = {},
  ) {
    return supertest(bed.app.getHttpServer())
      .post(
        `/api/v1/admin/markets/${options.marketId ?? shop.market.id}/merchants/${shop.branchId}/${action}`,
      )
      .set({
        authorization: `Bearer ${(options.as ?? admin).token}`,
        'idempotency-key': options.key ?? randomUUID(),
      })
      .send(body);
  }

  async function signInOwner(of = shop): Promise<string> {
    await bed.auth.setPassword(of.ownerAccountId, PASSWORD);
    const [account] = await bed.rows<{ email: string }>(
      'UPDATE accounts SET email_verified_at = now() WHERE id = $1 RETURNING email',
      [of.ownerAccountId],
    );
    const { body } = await supertest(bed.app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: account!.email, password: PASSWORD })
      .expect((response) => expect(response.status).toBeLessThan(300));
    return (body as { accessToken: string }).accessToken;
  }

  async function ownerView(token: string) {
    const { body } = await supertest(bed.app.getHttpServer())
      .get(`/api/v1/merchant/branches/${shop.branchId}/listing`)
      .set({ authorization: `Bearer ${token}`, 'x-market-id': shop.market.id })
      .expect(200);
    return body as unknown;
  }

  /** Whether a member of this market finds the store. */
  async function found(): Promise<boolean> {
    await run(
      `INSERT INTO member_market_preferences (member_id, market_id, is_enabled, is_current)
       VALUES ($1, $2, true, true) ON CONFLICT DO NOTHING`,
      [shop.memberId, shop.market.id],
    );
    const [member] = await bed.rows<{ account_id: string }>(
      'SELECT account_id FROM members WHERE id = $1',
      [shop.memberId],
    );
    const { items } = await bed.app
      .get(DiscoveryService)
      .listMerchants(member!.account_id, {
        page: 1,
        pageSize: 10,
      } as Parameters<DiscoveryService['listMerchants']>[1]);
    return items.length === 1;
  }

  function publishPage(
    options: { status?: string; expiresAt?: Date } = {},
  ): Promise<unknown> {
    return run(
      `INSERT INTO merchant_storefront_versions
         (item_id, branch_id, kind, status, title, expires_at, image_type, image_bytes)
       VALUES (gen_random_uuid(), $1, $2, $3, 'Store page', $4, 'image/png', '\\x01')`,
      [
        shop.branchId,
        options.expiresAt ? 'PROMOTION' : 'BANNER',
        options.status ?? 'PUBLISHED',
        options.expiresAt ?? null,
      ],
    );
  }

  /** Reactivation requires an approved application and verification. */
  async function approveMerchant() {
    await run(
      `INSERT INTO merchant_applications (merchant_branch_id, status)
       VALUES ($1, 'APPROVED')`,
      [shop.branchId],
    );
    await run(
      `INSERT INTO merchant_kyc_submissions
         (merchant_branch_id, status, submission_version, submitted_data)
       VALUES ($1, 'APPROVED', 1, '{}')`,
      [shop.branchId],
    );
  }

  function setStatus(status: string) {
    return run('UPDATE merchant_branches SET status = $2 WHERE id = $1', [
      shop.branchId,
      status,
    ]);
  }

  function audits() {
    return bed.rows(
      `SELECT action, reason, actor_id AS actor FROM audit_logs
        WHERE entity_id = $1 AND action IN ('merchant.list', 'merchant.unlist')
        ORDER BY occurred_at`,
      [shop.branchId],
    );
  }

  function run(statement: string, values: unknown[]) {
    return bed.rows(statement, values);
  }
});

function code(body: { code?: string; error?: { code?: string } }) {
  return body.error?.code ?? body.code;
}
