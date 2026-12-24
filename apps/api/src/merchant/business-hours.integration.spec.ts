/** Opening hours of a store (D-101) on a private PostgreSQL database. */
import { randomUUID } from 'node:crypto';
import supertest from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  startSaleTestbed,
  type SaleTestbed,
  type Shop,
} from '../transaction/__tests__/sale-ledger.helpers.js';

const PASSWORD = 'Opening-Password-123!';
const week = {
  monday: [],
  tuesday: [{ opens: '00:00', closes: '00:00' }],
  wednesday: [
    { opens: '09:00', closes: '12:00' },
    { opens: '14:00', closes: '18:00' },
  ],
  thursday: [],
  friday: [{ opens: '18:00', closes: '02:00' }],
  saturday: [{ opens: '02:00', closes: '10:00' }],
  sunday: [],
};
/** Allowed before D-101. */
const earlier = {
  monday: [
    { opens: '01:00', closes: '02:00' },
    { opens: '03:00', closes: '04:00' },
    { opens: '05:00', closes: '06:00' },
    { opens: '07:00', closes: '07:00' },
  ],
};

describe('Opening hours (real PostgreSQL)', () => {
  let bed: SaleTestbed;
  let shop: Shop;
  let owner: string;
  let signIns = 0;

  beforeAll(async () => {
    bed = await startSaleTestbed();
  });
  beforeEach(async () => {
    shop = await bed.createShop();
    await bed.rows(
      `INSERT INTO merchant_profiles (merchant_branch_id, phone, about_us)
       VALUES ($1, '+60 3-1000', 'About the store')`,
      [shop.branchId],
    );
    owner = await signIn(shop.ownerAccountId);
  });
  afterAll(async () => {
    await bed?.stop();
  });

  it('saves the hours alone and records the change', async () => {
    const response = await patch({ business_hours: week }).expect(200);
    expect(response.body).toMatchObject({
      phone: '+60 3-1000',
      about: 'About the store',
      business_hours: week,
    });
    expect(await saved()).toEqual({
      phone: '+60 3-1000',
      about_us: 'About the store',
      business_hours: week,
    });
    const audit = await bed.rows(
      `SELECT actor_id, result FROM audit_logs
        WHERE action = 'merchant.profile.update' AND entity_id = $1`,
      [shop.branchId],
    );
    expect(audit).toEqual([
      { actor_id: shop.ownerAccountId, result: 'SUCCESS' },
    ]);
  });

  it('refuses hours that run into the next day and names the day', async () => {
    const response = await patch({
      business_hours: {
        ...week,
        saturday: [{ opens: '01:00', closes: '10:00' }],
      },
    }).expect(400);
    expect(JSON.stringify(response.body)).toContain('business_hours.friday.0');
    expect(await saved()).toMatchObject({ business_hours: null });
  });

  it('keeps hours from before the new rules when another field changes', async () => {
    await bed.rows(
      'UPDATE merchant_profiles SET business_hours = $2 WHERE merchant_branch_id = $1',
      [shop.branchId, JSON.stringify(earlier)],
    );
    const read = await supertest(bed.app.getHttpServer())
      .get(`/api/v1/merchant/branches/${shop.branchId}/profile`)
      .set(headers(owner))
      .expect(200);
    expect(read.body).toMatchObject({ business_hours: earlier });
    await patch({ phone: '+60 3-2000' }).expect(200);
    expect(await saved()).toMatchObject({
      phone: '+60 3-2000',
      business_hours: earlier,
    });
    await patch({ business_hours: earlier }).expect(400);
  });

  it.each(['ADMIN', 'CASHIER'])('refuses a store %s', async (access) => {
    const other = await bed.createShop();
    await bed.rows(
      `INSERT INTO merchant_account_access (account_id, merchant_group_id, access_type)
       SELECT $1, merchant_group_id, $3::auth_account_access_type
         FROM merchant_branches WHERE id = $2`,
      [other.ownerAccountId, shop.branchId, access],
    );
    const staff = await signIn(other.ownerAccountId);
    await patch({ business_hours: week }, staff).expect(403);
    expect(await saved()).toMatchObject({ business_hours: null });
  });

  const headers = (token: string) => ({
    authorization: `Bearer ${token}`,
    'x-market-id': shop.market.id,
  });
  const patch = (body: object, token = owner) =>
    supertest(bed.app.getHttpServer())
      .patch(`/api/v1/merchant/branches/${shop.branchId}/profile`)
      .set({ ...headers(token), 'idempotency-key': randomUUID() })
      .send(body);
  const saved = async () =>
    (
      await bed.rows(
        `SELECT phone, about_us, business_hours FROM merchant_profiles
          WHERE merchant_branch_id = $1`,
        [shop.branchId],
      )
    )[0];

  async function signIn(accountId: string): Promise<string> {
    await bed.auth.setPassword(accountId, PASSWORD);
    const [account] = await bed.rows<{ email: string }>(
      'UPDATE accounts SET email_verified_at = now() WHERE id = $1 RETURNING email',
      [accountId],
    );
    const { accessToken } = await bed.auth.login(account!.email, PASSWORD, {
      ipAddress: `10.1.0.${++signIns}`,
    });
    return accessToken;
  }
});
