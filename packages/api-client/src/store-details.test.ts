import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AdminStoreDetailsApiClient,
  ApiClient,
  MerchantStoreDetailsApiClient,
} from './index.js';

describe('store details', () => {
  afterEach(() => vi.unstubAllGlobals());

  function stub() {
    const fetch = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response('{}', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', fetch);
    return (call: number) => {
      const [url, init] = fetch.mock.calls[call]!;
      return {
        url,
        method: init?.method,
        headers: new Headers(init?.headers),
        body: init?.body ? (JSON.parse(init.body as string) as unknown) : null,
      };
    };
  }

  it('sends the market and key of the merchant', async () => {
    const sent = stub();
    const client = new MerchantStoreDetailsApiClient(
      new ApiClient('http://api.test'),
    );
    const input = {
      category: 'pets',
      business_mode: 'online',
      coordinates: null,
    } as const;
    await client.getStoreDetails('store', 'market');
    await client.submitStoreDetails('store', 'market', input, 'key-1');
    expect(sent(0)).toMatchObject({ method: 'GET' });
    expect(sent(1)).toMatchObject({ method: 'POST', body: input });
    for (const call of [0, 1]) {
      expect(sent(call).url).toMatch(
        /\/merchant\/branches\/store\/store-details$/u,
      );
      expect(sent(call).headers.get('x-market-id')).toBe('market');
    }
    expect(sent(1).headers.get('idempotency-key')).toBe('key-1');
  });

  it('lists and reviews requests of the selected market', async () => {
    const sent = stub();
    const client = new AdminStoreDetailsApiClient(
      new ApiClient('http://api.test'),
    );
    const decision = { decision: 'REJECT', reason: 'Wrong street' } as const;
    await client.listStoreDetailsRequests('market', 100);
    await client.reviewStoreDetails('market', 'request', decision);
    expect(sent(0).url).toMatch(
      /\/admin\/markets\/market\/store-details\?offset=100$/u,
    );
    expect(sent(1)).toMatchObject({ method: 'POST', body: decision });
    expect(sent(1).url).toMatch(
      /\/admin\/markets\/market\/store-details\/request\/review$/u,
    );
  });
});
