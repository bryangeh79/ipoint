import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClient, MerchantStoresApiClient } from './index.js';

describe('merchant stores', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads the stores of the sign-in and the markets without it', async () => {
    const fetch = vi.fn((_url: string, _init?: RequestInit) =>
      Promise.resolve(Response.json({ items: [{ name: 'Kopitiam' }] })),
    );
    vi.stubGlobal('fetch', fetch);
    const client = new ApiClient('http://api.test');
    client.setTokens({
      accessToken: 'test-token',
      accessExpiresAt: '2099-01-01T00:00:00.000Z',
    });
    const stores = new MerchantStoresApiClient(client);
    expect(await stores.listStores()).toEqual([{ name: 'Kopitiam' }]);
    expect(await stores.listRegistrationMarkets()).toHaveLength(1);
    const authorization = fetch.mock.calls.map(([url, init]) => [
      new URL(url).pathname,
      new Headers(init?.headers).get('authorization'),
    ]);
    expect(authorization).toEqual([
      ['/merchant/stores', 'Bearer test-token'],
      ['/merchant/markets', null],
    ]);
  });
});
