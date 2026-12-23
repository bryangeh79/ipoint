/** Receiving bank account of a market (D-100) on a private PostgreSQL database. */
import { randomUUID } from 'node:crypto';
import supertest from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  sha256,
  startSaleTestbed,
  type Admin,
  type SaleTestbed,
  type Shop,
} from '../transaction/__tests__/sale-ledger.helpers.js';
import type { MarketBankAccount } from './mcp-bank-account.service.js';

const PASSWORD = 'Bank-Account-Password-123!';
const PROPOSE = 'merchant.mcp.topup.verify';
const APPROVE = 'merchant.mcp.topup.approve';
const first = {
  currency: 'MYR',
  bank_name: 'Synthetic Bank',
  account_name: 'Synthetic iPoint',
  account_number: '0000-1111-2222',
  mcp_per_currency_unit: '1.5',
};
const second = {
  ...first,
  bank_name: 'Another Synthetic Bank',
  account_number: '9999888877',
  mcp_per_currency_unit: '2',
};

interface Options {
  as?: Admin;
  key?: string;
  /** Null sends no grant. */
  grant?: string | null;
  market?: string;
}

describe('Receiving bank account (real PostgreSQL)', () => {
  let bed: SaleTestbed;
  let shop: Shop;
  let maker: Admin;
  let checker: Admin;
  let owner: string;
  let signIns = 0;

  beforeAll(async () => {
    bed = await startSaleTestbed();
  });

  beforeEach(async () => {
    shop = await bed.createShop();
    maker = await bed.createAdmin(shop.market, 'FINANCE_OPERATOR');
    checker = await bed.createAdmin(shop.market, 'FINANCE_APPROVER');
    await bed.auth.setPassword(shop.ownerAccountId, PASSWORD);
    const [account] = await bed.rows<{ email: string }>(
      'UPDATE accounts SET email_verified_at = now() WHERE id = $1 RETURNING email',
      [shop.ownerAccountId],
    );
    ({ accessToken: owner } = await bed.auth.login(account!.email, PASSWORD, {
      ipAddress: `10.0.1.${++signIns}`,
    }));
  });

  afterAll(async () => {
    await bed?.stop();
  });

  it('shows an account to merchants only after another person approves it', async () => {
    expect(await view()).toEqual({
      current: null,
      pending: null,
      history: [],
      history_total: 0,
    });
    const id = await proposed(first);
    expect(await view()).toMatchObject({
      current: null,
      pending: {
        id,
        status: 'PENDING',
        account: first,
        reason: 'Synthetic request',
        requested_by: { id: maker.adminUserId, name: 'FINANCE_OPERATOR' },
        reviewed_by: null,
        in_use: false,
      },
    });
    expect(await seenByMerchant()).toBeNull();

    const { body } = await expecting(200, review(id, 'APPROVE'));
    expect(body).toEqual({ id, status: 'APPROVED' });
    const state = await view(checker);
    expect(state).toMatchObject({
      current: first,
      pending: null,
      history: [
        {
          id,
          status: 'APPROVED',
          review_reason: 'Synthetic decision',
          reviewed_by: { id: checker.adminUserId, name: 'FINANCE_APPROVER' },
          in_use: true,
        },
      ],
      history_total: 1,
    });
    expect(state.history[0]!.reviewed_at).toMatch(/^\d{4}-\d\d-\d\dT/u);
    expect(await seenByMerchant()).toMatchObject({
      id: state.current!.id,
      accountNumber: first.account_number,
      mcpPerCurrencyUnit: '1.5000000000',
    });
  });

  it('keeps the current account when a change is rejected', async () => {
    await approved(first);
    const id = await proposed(second);
    expect((await seenByMerchant())?.bankName).toBe(first.bank_name);
    await expecting(200, review(id, 'REJECT'));
    expect(await view()).toMatchObject({
      current: first,
      pending: null,
      history: [
        { id, status: 'REJECTED', in_use: false },
        { status: 'APPROVED', in_use: true },
      ],
    });
    await proposed(second);
  });

  it('finishes earlier top-ups on the old account and refuses new ones for it', async () => {
    const old = await approved(first);
    const key = randomUUID();
    const sent = await topup(old, 'BANKREF1', key).expect(201);
    const current = await approved(second);

    const stale = await topup(old, 'BANKREF2').expect(409);
    expect(code(stale)).toBe('MCP_BANK_ACCOUNT_CHANGED');
    // Repeating the first request still finds it.
    expect((await topup(old, 'BANKREF1', key).expect(201)).body).toEqual(
      sent.body,
    );
    await topup(current, 'BANKREF3').expect(201);
    expect(
      await bed.rows(
        `SELECT destination_id, mcp_amount::text AS mcp FROM mcp_bank_topups
          WHERE branch_id = $1 ORDER BY created_at`,
        [shop.branchId],
      ),
    ).toEqual([
      { destination_id: old, mcp: '150.0000000000' },
      { destination_id: current, mcp: '200.0000000000' },
    ]);

    const { id } = sent.body as { id: string };
    await post(maker, `bank-topups/${id}/verify`, {
      amount: '100.00',
      bankReference: 'BANKREF1',
      reason: 'Synthetic match',
    }).expect(200);
    await post(
      checker,
      `bank-topups/${id}/decision`,
      { decision: 'APPROVE', reason: 'Synthetic credit' },
      { grant: await verify(checker, APPROVE, id) },
    ).expect(200);
    expect(
      await bed.rows(
        `SELECT balance_delta::numeric(18,2)::text AS credit FROM mcp_ledger_entries
          WHERE source_id = $1`,
        [id],
      ),
    ).toEqual([{ credit: '150.00' }]);
  });

  it('never records a top-up on the new account when both arrive together', async () => {
    const old = await approved(first);
    const change = await proposed(second);
    const [decision, ...sent] = await Promise.all([
      review(change, 'APPROVE'),
      ...['RACE1', 'RACE2', 'RACE3', 'RACE4'].map((ref) => topup(old, ref)),
    ]);
    expect(decision.status).toBe(200);
    for (const response of sent)
      if (response.status !== 201)
        expect([response.status, code(response)]).toEqual([
          409,
          'MCP_BANK_ACCOUNT_CHANGED',
        ]);
    const recorded = await bed.rows(
      'SELECT destination_id, mcp_amount::int AS mcp FROM mcp_bank_topups WHERE branch_id = $1',
      [shop.branchId],
    );
    expect(recorded).toEqual(
      sent
        .filter(({ status }) => status === 201)
        .map(() => ({ destination_id: old, mcp: 150 })),
    );
  });

  it('needs two people, also when both permissions are in one role', async () => {
    const both = await bed.createAdmin(shop.market, 'SUPER_ADMIN');
    const id = await proposed(first, { as: both });
    for (const decision of ['APPROVE', 'REJECT'] as const)
      expect(
        code(await expecting(403, review(id, decision, { as: both }))),
      ).toBe('MCP_BANK_ACCOUNT_OWN_CHANGE');
    expect((await view()).pending?.id).toBe(id);
    const other = await bed.createAdmin(shop.market, 'SUPER_ADMIN');
    await expecting(200, review(id, 'APPROVE', { as: other }));
  });

  it('keeps one change for repeated and simultaneous requests', async () => {
    const key = randomUUID();
    const [one, two] = await Promise.all([
      propose(first, { key }),
      propose(first, { key }),
    ]);
    expect([one.status, two.status]).toEqual([201, 201]);
    expect(one.body).toEqual(two.body);
    expect(code(await expecting(409, propose(second, { key })))).toBe(
      'IDEMPOTENCY_KEY_CONFLICT',
    );
    await expecting(200, review((one.body as { id: string }).id, 'REJECT'));

    const other = await bed.createAdmin(shop.market, 'SUPER_ADMIN');
    const race = await Promise.all([
      propose(first),
      propose(second, { as: other }),
    ]);
    expect(race.map(({ status }) => status).sort()).toEqual([201, 409]);
    expect(code(race.find(({ status }) => status === 409)!)).toBe(
      'MCP_BANK_ACCOUNT_CHANGE_PENDING',
    );
  });

  it('keeps one decision when people decide at the same time', async () => {
    const id = await proposed(first);
    const other = await bed.createAdmin(shop.market, 'SUPER_ADMIN');
    const responses = await Promise.all([
      review(id, 'APPROVE'),
      review(id, 'APPROVE', { as: other }),
    ]);
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(code(responses.find(({ status }) => status === 409)!)).toBe(
      'MCP_BANK_ACCOUNT_CHANGE_ALREADY_REVIEWED',
    );
    const winner = responses[0].status === 200 ? checker : other;
    await expecting(200, review(id, 'APPROVE', { as: winner }));
    await expecting(409, review(id, 'REJECT', { as: winner }));
    expect(
      await bed.rows(
        'SELECT active FROM mcp_bank_topup_destinations WHERE market_id = $1',
        [shop.market.id],
      ),
    ).toEqual([{ active: true }]);
  });

  it('needs the right permission and a fresh check for exactly this step', async () => {
    const reviewer = await bed.createAdmin(shop.market, 'KYC_REVIEWER');
    await get(reviewer).expect(403);
    for (const as of [reviewer, checker])
      expect(code(await expecting(403, propose(first, { as })))).toBe(
        'PERMISSION_DENIED',
      );
    for (const grant of [null, await verify(maker, APPROVE)])
      expect(code(await expecting(403, propose(first, { grant })))).toBe(
        'MFA_STEP_UP_REQUIRED',
      );
    const id = await proposed(first);
    expect(
      code(await expecting(403, review(id, 'APPROVE', { as: maker }))),
    ).toBe('PERMISSION_DENIED');
    const used = await verify(checker, APPROVE, id);
    await expecting(403, review(randomUUID(), 'APPROVE', { grant: used }));
    for (const grant of [null, await verify(checker, APPROVE, randomUUID())])
      expect(code(await expecting(403, review(id, 'APPROVE', { grant })))).toBe(
        'MFA_STEP_UP_REQUIRED',
      );
    await expecting(200, review(id, 'APPROVE', { grant: used }));
    await expecting(403, review(id, 'APPROVE', { grant: used }));
  });

  it('stays inside the market', async () => {
    const other = await bed.createShop();
    const id = await proposed(first);
    for (const response of [
      await propose(first, { market: other.market.id }),
      await review(id, 'APPROVE', { market: other.market.id }),
    ])
      expect([response.status, code(response)]).toEqual([
        409,
        'MARKET_CONTEXT_MISMATCH',
      ]);
    const elsewhere = await bed.createAdmin(other.market, 'FINANCE_APPROVER');
    const hidden = await expecting(
      404,
      review(id, 'APPROVE', {
        as: elsewhere,
        market: other.market.id,
      }),
    );
    expect(code(hidden)).toBe('MCP_BANK_ACCOUNT_CHANGE_NOT_FOUND');
    await expecting(200, review(id, 'APPROVE'));
    expect(
      await bed.rows(
        'SELECT id FROM mcp_bank_topup_destinations WHERE market_id = $1',
        [other.market.id],
      ),
    ).toEqual([]);
  });

  it('follows the currency and sale limits of the market', async () => {
    const wrong = await expecting(409, propose({ ...first, currency: 'SGD' }));
    expect(code(wrong)).toBe('MCP_BANK_ACCOUNT_CURRENCY_MISMATCH');
    const id = await proposed(first);
    await bed.rows(
      'DELETE FROM market_transaction_settings WHERE market_id = $1',
      [shop.market.id],
    );
    expect(code(await expecting(409, review(id, 'APPROVE')))).toBe(
      'MCP_BANK_ACCOUNT_SALE_LIMITS_MISSING',
    );
    await expecting(200, review(id, 'REJECT'));
    expect(code(await expecting(409, propose(first)))).toBe(
      'MCP_BANK_ACCOUNT_SALE_LIMITS_MISSING',
    );
  });

  it.each([
    ['no rate', { mcp_per_currency_unit: undefined }],
    ['a rate of zero', { mcp_per_currency_unit: '0.0' }],
    ['a rate as number', { mcp_per_currency_unit: 1 }],
    ['a rate above the limit', { mcp_per_currency_unit: '1000000.1' }],
    ['a short account number', { account_number: '1234' }],
    ['letters outside the format', { account_number: '12345<b>' }],
    ['no reason', { reason: ' ' }],
    ['an unknown field', { active: true }],
  ])('refuses %s', async (_name, change) => {
    const response = await expecting(400, propose({ ...first, ...change }));
    expect(code(response)).toBe('VALIDATION_ERROR');
  });

  it('needs an idempotency key and a reason for the decision', async () => {
    await expecting(400, propose(first, { key: '' }));
    const id = await proposed(first);
    await expecting(400, review(id, 'APPROVE', {}, ' '));
    expect((await view()).pending?.id).toBe(id);
  });

  it('keeps the full account number out of the audit log and stored responses', async () => {
    await approved(first);
    await approved(second);
    const audits = await bed.rows<{ action: string; row: string }>(
      `SELECT action, to_jsonb(a)::text AS row FROM audit_logs a
        WHERE market_id = $1 AND action LIKE 'MCP_BANK_ACCOUNT_%'
        ORDER BY occurred_at`,
      [shop.market.id],
    );
    expect(audits.map(({ action }) => action)).toEqual([
      'MCP_BANK_ACCOUNT_CHANGE_REQUESTED',
      'MCP_BANK_ACCOUNT_CHANGE_APPROVED',
      'MCP_BANK_ACCOUNT_CHANGE_REQUESTED',
      'MCP_BANK_ACCOUNT_CHANGE_APPROVED',
    ]);
    expect(audits[3]!.row).toContain('****2222');
    expect(audits[3]!.row).toContain('****8877');
    const stored = await bed.rows<{ row: string }>(
      `SELECT to_jsonb(k)::text AS row FROM merchant_api_idempotency_keys k
        WHERE scope LIKE $1`,
      [`admin.mcp-bank-account:${shop.market.id}:%`],
    );
    expect(stored).toHaveLength(2);
    for (const { row } of [...audits, ...stored]) {
      expect(row).not.toContain(first.account_number);
      expect(row).not.toContain(second.account_number);
    }
  });

  it('cannot be rewritten in the database', async () => {
    await approved(first);
    const market = [shop.market.id];
    for (const statement of [
      `UPDATE mcp_bank_topup_destinations SET account_number = '55555' WHERE market_id = $1`,
      `UPDATE mcp_bank_topup_destinations SET mcp_per_currency_unit = 9 WHERE market_id = $1`,
      `DELETE FROM mcp_bank_topup_destinations WHERE market_id = $1`,
      `UPDATE mcp_bank_account_changes SET review_reason = 'x' WHERE market_id = $1`,
      `DELETE FROM mcp_bank_account_changes WHERE market_id = $1`,
    ])
      await expect(bed.rows(statement, market)).rejects.toThrow(/immutable/u);
    await approved(second);
    await expect(
      bed.rows(
        `UPDATE mcp_bank_topup_destinations SET active = true
          WHERE market_id = $1 AND NOT active`,
        market,
      ),
    ).rejects.toThrow(/immutable/u);
    const id = await proposed(first);
    await expect(
      bed.rows(
        `UPDATE mcp_bank_account_changes SET account_number = '55555' WHERE id = $1`,
        [id],
      ),
    ).rejects.toThrow(/immutable/u);
  });

  function post(as: Admin, path: string, input: object, options: Options = {}) {
    return supertest(bed.app.getHttpServer())
      .post(
        `/api/v1/admin/markets/${options.market ?? shop.market.id}/mcp/${path}`,
      )
      .set({
        authorization: `Bearer ${as.token}`,
        'idempotency-key': options.key ?? randomUUID(),
        ...(options.grant ? { 'x-step-up-token': options.grant } : {}),
      })
      .send(input);
  }

  async function propose(account: object, options: Options = {}) {
    const as = options.as ?? maker;
    const grant =
      options.grant === undefined ? await verify(as, PROPOSE) : options.grant;
    return await post(
      as,
      'bank-account/changes',
      { reason: 'Synthetic request', ...account },
      { ...options, grant },
    );
  }

  async function review(
    id: string,
    decision: 'APPROVE' | 'REJECT',
    options: Options = {},
    reason = 'Synthetic decision',
  ) {
    const as = options.as ?? checker;
    const grant =
      options.grant === undefined
        ? await verify(as, APPROVE, id)
        : options.grant;
    return await post(
      as,
      `bank-account/changes/${id}/review`,
      { decision, reason },
      { ...options, grant },
    );
  }

  async function expecting(status: number, call: Promise<supertest.Response>) {
    const response = await call;
    expect(response.status, JSON.stringify(response.body)).toBe(status);
    return response;
  }

  async function proposed(account: object, options: Options = {}) {
    const { body } = await expecting(201, propose(account, options));
    return (body as { id: string }).id;
  }

  /** Puts an account in use and returns its ID. */
  async function approved(account: object) {
    await expecting(200, review(await proposed(account), 'APPROVE'));
    return (await view()).current!.id;
  }

  /** A fresh verification, as the step-up endpoint would record it. */
  async function verify(as: Admin, actionClass: string, target?: string) {
    const token = `stepup_${randomUUID()}`;
    await bed.rows(
      `INSERT INTO admin_step_up_grants
         (grant_hash, session_id, admin_user_id, factor_id, action_class,
          market_id, target_hash, issued_at, expires_at)
       SELECT $1, $2, $3, f.id, $4, s.current_admin_market_id, $5, now(),
              now() + interval '9 minutes'
         FROM admin_mfa_factors f, sessions s
        WHERE f.admin_user_id = $3 AND s.id = $2`,
      [
        sha256(token),
        as.sessionId,
        as.adminUserId,
        actionClass,
        target ? sha256(target) : null,
      ],
    );
    return token;
  }

  function get(as: Admin) {
    return supertest(bed.app.getHttpServer())
      .get(`/api/v1/admin/markets/${shop.market.id}/mcp/bank-account`)
      .set({ authorization: `Bearer ${as.token}` });
  }

  async function view(as = maker): Promise<MarketBankAccount> {
    const { body } = await get(as).expect(200);
    return body as MarketBankAccount;
  }

  function merchantHeaders() {
    return { authorization: `Bearer ${owner}`, 'x-market-id': shop.market.id };
  }

  async function seenByMerchant() {
    const { body } = await supertest(bed.app.getHttpServer())
      .get(`/api/v1/merchant/branches/${shop.branchId}/mcp/bank-topups`)
      .set(merchantHeaders())
      .expect(200);
    return (body as { destination: Record<string, string> | null }).destination;
  }

  /** Sends a transfer of 100.00 for the account the merchant saw. */
  function topup(destinationId: string, reference: string, key?: string) {
    return supertest(bed.app.getHttpServer())
      .post(`/api/v1/merchant/branches/${shop.branchId}/mcp/bank-topups`)
      .set({ ...merchantHeaders(), 'idempotency-key': key ?? randomUUID() })
      .field({ destinationId, amount: '100.00', bankReference: reference })
      .attach('file', Buffer.from(`%PDF-1.4 ${reference}\n%%EOF`), {
        filename: 'receipt.pdf',
        contentType: 'application/pdf',
      });
  }

  function code(response: supertest.Response) {
    return (response.body as { error: { code: string } }).error.code;
  }
});
