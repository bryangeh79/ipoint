/**
 * A quote whose amount no longer fits the market's sale limits is refused with
 * its own code and records nothing (D-095).
 */
import { randomUUID } from 'node:crypto';
import { marketTransactionSettings } from '@ipoint/database';
import { eq } from 'drizzle-orm';
import supertest from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TransactionService } from '../transaction.service.js';
import {
  startSaleTestbed,
  type SaleTestbed,
  type Shop,
} from './sale-ledger.helpers.js';

const REFUSED = {
  status: 409,
  response: { code: 'TRANSACTION_QUOTE_LIMITS_CHANGED' },
};

describe('Sale limits that change after a quote (real PostgreSQL)', () => {
  let bed: SaleTestbed;
  let sales: TransactionService;
  let shop: Shop;

  beforeAll(async () => {
    bed = await startSaleTestbed();
    sales = bed.app.get(TransactionService);
  });
  beforeEach(async () => {
    shop = await bed.createShop();
  });
  afterAll(async () => {
    await bed?.stop();
  });

  it.each([
    ['maximum is lowered', '600.00', { maximum: '500' }, '400.00'],
    ['minimum is raised', '5.00', { minimum: '10' }, '20.00'],
  ])(
    'records nothing when the %s, and a new quote works',
    async (_, amount, limits, allowed) => {
      const quoted = await quote(amount);
      const before = await recorded();
      await setLimits(limits);

      const key = randomUUID();
      await expect(confirm(quoted, key)).rejects.toMatchObject(REFUSED);
      await expect(confirm(quoted, key)).rejects.toMatchObject(REFUSED);
      expect(await recorded()).toEqual(before);
      expect(before).toMatchObject({ sales: 0, debits: 0, rewards: 0 });

      await expect(quote(amount)).rejects.toMatchObject({ status: 400 });
      const receipt = await confirm(await quote(allowed));
      expect(receipt).toMatchObject({ status: 'CONFIRMED', amount: allowed });
      expect(await recorded()).toMatchObject({
        sales: 1,
        debits: 1,
        rewards: 1,
      });
    },
  );

  it('confirms a quote that still fits the new limits', async () => {
    const quoted = await quote('500.00');
    await setLimits({ minimum: '500', maximum: '500' });
    expect(await confirm(quoted)).toMatchObject({ status: 'CONFIRMED' });
  });

  it('accepts the refused quote once the limits allow it again', async () => {
    const quoted = await quote('600.00');
    const key = randomUUID();
    await setLimits({ maximum: '500' });
    await expect(confirm(quoted, key)).rejects.toMatchObject(REFUSED);
    await setLimits({ maximum: '1000' });
    expect(await confirm(quoted, key)).toMatchObject({ status: 'CONFIRMED' });
  });

  it('still returns a sale that was recorded before the limits changed', async () => {
    const quoted = await quote('600.00');
    const key = randomUUID();
    const first = await confirm(quoted, key);
    await setLimits({ maximum: '500' });
    expect(await confirm(quoted, key)).toEqual(first);
    expect(await recorded()).toMatchObject({ sales: 1, debits: 1, rewards: 1 });
  });

  it('answers 409 with the code over HTTP', async () => {
    const password = `Synthetic-${randomUUID()}-Aa1!`;
    await bed.auth.setPassword(shop.ownerAccountId, password);
    const [owner] = await bed.rows<{ email: string }>(
      'SELECT email FROM accounts WHERE id = $1',
      [shop.ownerAccountId],
    );
    const { accessToken } = await bed.auth.login(owner!.email, password);
    const quoted = await quote('600.00');
    await setLimits({ maximum: '500' });

    const refused = await supertest(bed.app.getHttpServer())
      .post(`/api/v1/merchant/transactions/${quoted}/confirm`)
      .set('authorization', `Bearer ${accessToken}`)
      .set('idempotency-key', randomUUID())
      .set('x-market-id', shop.market.id)
      .send({})
      .expect(409);
    expect(refused.body).toMatchObject({
      error: { code: 'TRANSACTION_QUOTE_LIMITS_CHANGED' },
    });
  });

  async function quote(amount: string): Promise<string> {
    const preview = await sales.createPreview(
      shop.ownerAccountId,
      { amount, memberQrToken: shop.qrToken, marketId: shop.market.id },
      randomUUID(),
      shop.market.id,
      {},
    );
    return preview.previewSessionId;
  }

  function confirm(reference: string, key: string = randomUUID()) {
    return sales.confirm(shop.ownerAccountId, reference, {}, key, {});
  }

  async function setLimits(limits: { minimum?: string; maximum?: string }) {
    await bed.database.db
      .update(marketTransactionSettings)
      .set({
        ...(limits.minimum ? { minimumTransactionAmount: limits.minimum } : {}),
        ...(limits.maximum ? { maximumTransactionAmount: limits.maximum } : {}),
      })
      .where(eq(marketTransactionSettings.marketId, shop.market.id));
  }

  /** Everything a sale writes, with the merchant's MCP balance. */
  async function recorded() {
    const [found] = await bed.rows(
      `SELECT (SELECT count(*)::int FROM transactions WHERE merchant_branch_id = $1) AS sales,
              (SELECT count(*)::int FROM mcp_ledger_entries e
                 JOIN mcp_accounts a ON a.id = e.mcp_account_id
                WHERE a.merchant_branch_id = $1
                  AND e.entry_type = 'TRANSACTION_DEDUCTION') AS debits,
              (SELECT available_balance::text FROM mcp_accounts
                WHERE merchant_branch_id = $1) AS balance,
              (SELECT count(*)::int FROM reward_plans WHERE merchant_id = $1) AS rewards,
              (SELECT count(*)::int FROM transaction_commission_dispatch d
                 JOIN transactions t ON t.id = d.transaction_id
                WHERE t.merchant_branch_id = $1) AS commissions,
              (SELECT count(*)::int FROM transaction_idempotency_records
                WHERE merchant_branch_id = $1 AND operation = 'CONFIRM') AS keys`,
      [shop.branchId],
    );
    return found!;
  }
});
