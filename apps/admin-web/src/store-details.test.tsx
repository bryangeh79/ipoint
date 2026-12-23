import type {
  StoreDetailsDto,
  StoreDetailsReviewItemDto,
} from '@ipoint/api-client';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminApp, createAdminMemoryRouter } from './admin-app.js';
import { adminApi } from './admin-api.js';
import { missingStoreDetails } from './store-details.js';
import { json, mockMarketConfigApi } from './test/market-config-mock.js';
import { marketConfigMarketA } from './test/market-config-fixtures.js';

const none: StoreDetailsDto = {
  category: null,
  business_mode: null,
  coordinates: null,
};
const cafe: StoreDetailsDto = {
  category: { code: 'food-drink', name: 'Food and drinks' },
  business_mode: 'in_store',
  coordinates: { latitude: 3.139, longitude: 101.6869 },
};
const request = (id: string, name: string): StoreDetailsReviewItemDto => ({
  id,
  branch_id: `branch-${id}`,
  branch_name: name,
  submitted_at: '2026-12-23T01:02:03.004Z',
  approved: { ...cafe, coordinates: null, business_mode: 'online' },
  requested: cafe,
});

const root = `/admin/markets/${marketConfigMarketA}`;

function mockReview({
  refuse,
  total,
  keep = false,
}: {
  refuse?: { status: number; code: string };
  total?: number;
  /** The request still waits after a refusal. */
  keep?: boolean;
} = {}) {
  const { fetchSpy } = mockMarketConfigApi({
    permissions: ['content.manage'],
  });
  const shell = fetchSpy.getMockImplementation()!;
  let waiting = [request('r-1', 'Kopi One'), request('r-2', 'Kopi Two')];
  const sent: Array<{ path: string; body: unknown }> = [];
  const lists: string[] = [];
  fetchSpy.mockImplementation(async (input, init) => {
    const path = String(input).replace(/^.*\/api\/v1/u, '');
    if (path.startsWith(`${root}/storefront?`)) return json([]);
    if (path.startsWith(`${root}/store-details?`)) {
      lists.push(path);
      return json({ items: waiting, total: total ?? waiting.length });
    }
    if (path.startsWith(`${root}/store-details/`)) {
      sent.push({ path, body: JSON.parse(String(init?.body)) });
      // Also when it is refused: somebody else has decided.
      if (!keep) waiting = waiting.filter(({ id }) => !path.includes(id));
      return refuse
        ? json({ error: { code: refuse.code, message: 'no' } }, refuse.status)
        : json({ id: 'r-1', status: 'APPROVED' });
    }
    return shell(input, init);
  });
  return { sent, lists };
}

async function open() {
  render(
    <AdminApp
      router={createAdminMemoryRouter([
        `/admin/${marketConfigMarketA}/storefront-review`,
      ])}
    />,
  );
  fireEvent.change(await screen.findByLabelText('Admin email'), {
    target: { value: 'admin@example.com' },
  });
  fireEvent.change(await screen.findByLabelText('Password'), {
    target: { value: 'Admin-Password-123!' },
  });
  await userEvent.click(
    screen.getByRole('button', { name: 'Continue securely' }),
  );
  fireEvent.change(await screen.findByLabelText('Authentication code'), {
    target: { value: '123456' },
  });
  await userEvent.click(
    screen.getByRole('button', { name: 'Open Admin workspace' }),
  );
  await screen.findByRole('heading', { name: 'Kopi One' });
}

const button = (name: string) => screen.getAllByRole('button', { name })[0]!;

beforeEach(() => {
  adminApi.onSessionExpired = null;
  adminApi.clearSession();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('store details review', () => {
  it('compares the current and the sent details, and approves', async () => {
    const { sent } = mockReview();
    await open();
    const table = within(screen.getByRole('table', { name: 'Kopi One' }));
    expect(table.getAllByRole('row').map((row) => row.textContent)).toEqual([
      'DetailMembers see nowSent for review',
      'CategoryFood and drinksFood and drinks ',
      'SellsOnlineIn store Changed',
      'Map locationNot needed for an online storeLatitude 3.139, longitude 101.6869 Changed',
    ]);
    expect((await axe.run(document.body)).violations).toEqual([]);
    await userEvent.click(button('Approve details'));
    expect(
      await screen.findByText(/The details of Kopi One were approved/u),
    ).toBeVisible();
    expect(sent).toEqual([
      {
        path: `${root}/store-details/r-1/review`,
        body: { decision: 'APPROVE' },
      },
    ]);
    expect(
      screen.queryByRole('heading', { name: 'Kopi One' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Kopi Two' })).toBeVisible();
  });

  it('needs a reason to reject', async () => {
    const { sent } = mockReview();
    await open();
    expect(button('Reject details')).toBeDisabled();
    const reason = screen.getAllByLabelText('Reason for rejecting')[0]!;
    await userEvent.type(reason, '   ');
    expect(button('Reject details')).toBeDisabled();
    await userEvent.type(reason, 'The location is in the sea ');
    await userEvent.click(button('Reject details'));
    expect(
      await screen.findByText(/The merchant can read your reason/u),
    ).toBeVisible();
    expect(sent[0]!.body).toEqual({
      decision: 'REJECT',
      reason: 'The location is in the sea',
    });
  });

  it.each([
    [409, 'MERCHANT_STORE_DETAILS_ALREADY_REVIEWED', /Someone else already/u],
    [404, 'MERCHANT_STORE_DETAILS_NOT_FOUND', /no longer available/u],
  ])('explains a %i and loads the list again', async (status, code, text) => {
    const { lists } = mockReview({ refuse: { status, code } });
    await open();
    const before = lists.length;
    await userEvent.click(button('Approve details'));
    expect(await screen.findByText(text)).toBeVisible();
    expect(
      await screen.findByRole('heading', { name: 'Kopi Two' }),
    ).toBeVisible();
    expect(lists.length).toBeGreaterThan(before);
    expect(
      screen.queryByRole('heading', { name: 'Kopi One' }),
    ).not.toBeInTheDocument();
  });

  it('keeps the request when the server fails', async () => {
    mockReview({ refuse: { status: 500, code: 'INTERNAL_ERROR' }, keep: true });
    await open();
    await userEvent.click(button('Approve details'));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Kopi One' })).toBeVisible();
  });

  it('is view only on a phone', async () => {
    mockReview();
    await open();
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query) =>
        ({
          matches: false,
          media: query,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        }) as unknown as MediaQueryList,
    );
    cleanup();
    adminApi.clearSession();
    await open();
    expect(screen.getByText('View only')).toBeVisible();
    await userEvent.type(
      screen.getAllByLabelText('Reason for rejecting')[0]!,
      'x',
    );
    expect(button('Approve details')).toBeDisabled();
    expect(button('Reject details')).toBeDisabled();
  });

  it('loads further pages and refreshes', async () => {
    const { lists } = mockReview({ total: 150 });
    await open();
    await userEvent.click(
      within(
        screen.getByRole('navigation', { name: 'Store details pages' }),
      ).getByRole('button', { name: 'Next page' }),
    );
    expect(await screen.findByText('Page 2, 150 waiting')).toBeVisible();
    expect(lists.at(-1)).toBe(`${root}/store-details?offset=100`);
    const before = lists.length;
    await userEvent.click(button('Refresh'));
    await vi.waitFor(() => expect(lists.length).toBe(before + 1));
  });
});

describe('missing store details', () => {
  it('names only what members need', () => {
    expect(missingStoreDetails(cafe)).toEqual([]);
    expect(missingStoreDetails(none)).toHaveLength(3);
    expect(
      missingStoreDetails({
        ...cafe,
        business_mode: 'online',
        coordinates: null,
      }),
    ).toEqual([]);
    expect(missingStoreDetails({ ...cafe, coordinates: null })).toEqual([
      'Map location is missing, so it does not appear in Nearby.',
    ]);
  });
});
