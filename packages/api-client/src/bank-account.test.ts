import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminBankAccountApiClient, ApiClient } from './index.js';

describe('receiving bank account', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads, asks for and decides on changes of the selected market', async () => {
    const fetch = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response('{}', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', fetch);
    const client = new AdminBankAccountApiClient(
      new ApiClient('http://api.test'),
    );
    const change = {
      currency: 'MYR',
      bank_name: 'Synthetic Bank',
      account_name: 'Synthetic iPoint',
      account_number: '0000000001',
      mcp_per_currency_unit: '1.5',
      reason: 'New account',
    };
    const decision = { decision: 'APPROVE', reason: 'Checked' } as const;
    await client.getBankAccount('market', 100);
    await client.proposeBankAccount('market', change, {
      idempotencyKey: 'key-1',
      stepUpToken: 'grant-1',
    });
    await client.reviewBankAccount('market', 'change', decision, 'grant-2');

    const sent = fetch.mock.calls.map(([url, init]) => {
      const headers = new Headers(init?.headers);
      return [
        init?.method,
        url.slice(url.indexOf('/admin/')),
        init?.body ? (JSON.parse(init.body as string) as unknown) : null,
        headers.get('idempotency-key'),
        headers.get('x-step-up-token'),
      ];
    });
    const path = '/admin/markets/market/mcp/bank-account';
    expect(sent).toEqual([
      ['GET', `${path}?offset=100`, null, null, null],
      ['POST', `${path}/changes`, change, 'key-1', 'grant-1'],
      ['POST', `${path}/changes/change/review`, decision, null, 'grant-2'],
    ]);
  });
});
