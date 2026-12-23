import { ApiError } from '@ipoint/api-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as adminApiModule from './admin-api.js';

const marketId = '11111111-1111-4111-8111-111111111111';
const sourceFiles = import.meta.glob<string>(
  ['./**/*.{ts,tsx}', '!./**/*.test.{ts,tsx}', '!./**/*.spec.ts'],
  { eager: true, import: 'default', query: '?raw' },
);

const { operationsApi, ...clients } = adminApiModule;

/** One read per exported client. A new export fails to compile until added. */
const reads: Record<keyof typeof clients, () => Promise<unknown>> = {
  adminApi: () => clients.adminApi.bootstrap(),
  adminMerchantApi: () => clients.adminMerchantApi.merchantList(marketId),
  adminAccessApi: () => clients.adminAccessApi.staff(),
  adminBankAccountApi: () =>
    clients.adminBankAccountApi.getBankAccount(marketId),
  adminStoreDetailsApi: () =>
    clients.adminStoreDetailsApi.listStoreDetailsRequests(marketId),
  adminMerchantListingApi: () =>
    clients.adminMerchantListingApi.setListing(
      marketId,
      marketId,
      { listed: true, reason: 'Ready' },
      'listing-key',
    ),
  adminKycOpsApi: () => clients.adminKycOpsApi.memberKycList(),
  adminPackageOpsApi: () => clients.adminPackageOpsApi.packageCatalog(marketId),
  adminRewardOpsApi: () => clients.adminRewardOpsApi.listRules(marketId),
  adminRedemptionOpsApi: () =>
    clients.adminRedemptionOpsApi.listRates(marketId),
  adminCommissionOpsApi: () =>
    clients.adminCommissionOpsApi.listRates(marketId),
  adminMarketOpsApi: () => clients.adminMarketOpsApi.getMarket(marketId),
  adminIpointAdjustOpsApi: () =>
    clients.adminIpointAdjustOpsApi.listAdjustments(marketId),
  adminAgentOpsApi: () => clients.adminAgentOpsApi.listAgents(marketId),
  adminRedemptionFulfilmentOpsApi: () =>
    clients.adminRedemptionFulfilmentOpsApi.queueOverview(marketId),
  adminAuditOpsApi: () => clients.adminAuditOpsApi.listEntries(marketId),
  adminReportOpsApi: () => clients.adminReportOpsApi.listReports(marketId),
  adminAdsContentApi: () => clients.adminAdsContentApi.placements(marketId),
  adminSaleRefundApi: () => clients.adminSaleRefundApi.pending(marketId),
};

const fetchMock = vi.fn<typeof fetch>();

function respond(status: number, body: unknown) {
  fetchMock.mockImplementation(() =>
    Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    ),
  );
}

function sentAuthorization() {
  return fetchMock.mock.calls.map(([, init]) =>
    new Headers(init?.headers).get('authorization'),
  );
}

describe('admin API clients share the signed-in session', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    operationsApi.setTokens({
      accessToken: 'signed-in-token',
      refreshToken: 'refresh-token',
      accessExpiresAt: '2099-01-01T00:00:00.000Z',
      refreshExpiresAt: '2099-01-01T00:00:00.000Z',
    });
  });

  afterEach(() => {
    operationsApi.clearSession();
    fetchMock.mockReset();
    vi.unstubAllGlobals();
  });

  it('covers every exported client', () => {
    expect(Object.keys(reads).sort()).toEqual(Object.keys(clients).sort());
  });

  it.each(Object.entries(reads))(
    '%s sends the token and drops it after sign-out',
    async (_name, read) => {
      respond(200, { items: [] });
      await read();
      expect(sentAuthorization()).toEqual(['Bearer signed-in-token']);

      fetchMock.mockClear();
      operationsApi.clearSession();
      respond(401, { code: 'AUTH_SESSION_INVALID' });
      await expect(read()).rejects.toBeInstanceOf(ApiError);
      expect(sentAuthorization().every((value) => value === null)).toBe(true);
    },
  );

  it.each(Object.entries(reads))(
    '%s reports a denied permission without ending the session',
    async (_name, read) => {
      respond(403, { code: 'RBAC_PERMISSION_DENIED' });
      await expect(read()).rejects.toMatchObject({ status: 403 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(operationsApi.isAuthenticated).toBe(true);
    },
  );

  it('creates exactly one ApiClient in the admin app', () => {
    const owners = Object.entries(sourceFiles).flatMap(([file, source]) =>
      Array.from(source.matchAll(/new ApiClient\s*\(/gu), () => file),
    );
    expect(owners).toEqual(['./admin-api.ts']);
  });
});
