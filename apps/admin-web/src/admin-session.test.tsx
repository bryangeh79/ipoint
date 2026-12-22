import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { adminApi, operationsApi } from './admin-api.js';
import { AdminSessionProvider, useAdminSession } from './admin-session.js';

const market = { id: 'market-1', code: 'MY', name: 'Malaysia' };
let current: string | null;
let authorized: (typeof market)[];
let expiredToken: string | null;
let calls: string[];

function reply(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

beforeEach(() => {
  current = market.id;
  authorized = [market];
  expiredToken = null;
  calls = [];
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    const path = url.replace('/api/v1', '');
    calls.push(path);
    if (path === '/auth/refresh') {
      expiredToken = null;
      return Promise.resolve(
        reply(200, { accessToken: 'renewed', refreshToken: 'renewed' }),
      );
    }
    if (
      expiredToken &&
      new Headers(init?.headers).get('authorization') ===
        `Bearer ${expiredToken}`
    )
      return Promise.resolve(
        reply(401, { error: { code: 'AUTH_SESSION_INVALID' } }),
      );
    const markets = {
      items: authorized,
      currentMarketId: current,
      contextVersion: 2,
    };
    if (path === '/admin/me/markets')
      return Promise.resolve(reply(200, markets));
    if (path === '/admin/bootstrap')
      return Promise.resolve(
        reply(200, {
          accessibleMarkets: authorized,
          currentMarket: authorized.find(({ id }) => id === current) ?? null,
        }),
      );
    return Promise.resolve(reply(200, {}));
  });
  operationsApi.setTokens({
    accessToken: 'first',
    refreshToken: 'first',
    accessExpiresAt: '2026-08-01T12:15:00.000Z',
  });
});

afterEach(() => {
  cleanup();
  adminApi.clearSession();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

const statuses: string[] = [];
function Shown() {
  const session = useAdminSession();
  statuses.push(session.status);
  return <p>{session.bootstrap?.currentMarket?.name ?? 'No market'}</p>;
}

async function openAndRenew(beforeRenewal = () => {}) {
  render(
    <AdminSessionProvider>
      <Shown />
    </AdminSessionProvider>,
  );
  await screen.findByText('Malaysia');
  statuses.length = 0;
  calls.length = 0;
  beforeRenewal();
  expiredToken = 'first';
  await act(async () => {
    await operationsApi.get('/anything');
  });
}

it('leaves the open page alone when the market is kept', async () => {
  await openAndRenew();
  await waitFor(() => expect(calls).toContain('/admin/me/markets'));
  expect(calls.filter((path) => path === '/auth/refresh')).toHaveLength(1);
  expect(calls).not.toContain('/admin/bootstrap');
  expect(statuses).not.toContain('loading');
  expect(screen.getByText('Malaysia')).toBeVisible();
});

it('asks for a market again when the renewed sign-in has none', async () => {
  await openAndRenew(() => {
    current = null;
    authorized = [];
  });
  expect(await screen.findByText('No market')).toBeVisible();
  expect(window.localStorage.getItem('ipoint.admin.market-hint')).toBeNull();
});
