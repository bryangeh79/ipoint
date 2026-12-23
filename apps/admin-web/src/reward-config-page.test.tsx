import axe from 'axe-core';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminApp, createAdminMemoryRouter } from './admin-app.js';
import { adminApi } from './admin-api.js';
import type { AdminRewardCheckoutUse } from '@ipoint/api-client';
import {
  rewardOpsMarketA,
  rewardScheduleFixture,
} from './test/reward-config-fixtures.js';
import { mockRewardConfigApi } from './test/reward-config-mock.js';
import { contentLoaded } from './test/content-loaded.js';

const REWARD_URL = `/admin/${rewardOpsMarketA}/config/reward-rates`;

beforeEach(() => {
  // The schedule fixture takes effect in October 2026.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-09-01T00:00:00Z'));
  adminApi.onSessionExpired = null;
  adminApi.clearSession();
});

afterEach(() => vi.useRealTimers());

async function signIn() {
  render(<AdminApp router={createAdminMemoryRouter([REWARD_URL])} />);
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
  await screen.findByText('Bryan Admin');
}

describe('P7-S6B reward configuration page', () => {
  it('renders the schedule with exact decimal rates, statuses and UTC', async () => {
    mockRewardConfigApi();
    await signIn();

    await screen.findByRole('heading', {
      name: 'Reward rate configuration',
    });
    await contentLoaded();
    // Exact decimal strings straight from the adapter (the B rate 0.025 and
    // the A rate 0.0125 also appear in the maxima table, so use getAllBy).
    expect((await screen.findAllByText('0.025')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('0.0125').length).toBeGreaterThan(0);
    // Every rule shows its cap; one without a cap is marked.
    expect(
      screen.getByTestId('reward-cap-22222222-2222-4222-8222-222222222222'),
    ).toHaveTextContent(/^100% of purchase$/u);
    expect(
      screen.getByTestId('reward-cap-22222222-2222-4222-8222-222222222223'),
    ).toHaveTextContent('No cap Not usable at checkout');
    // Window statuses as badges.
    expect(screen.getByText('Scheduled')).toBeInTheDocument();
    expect(screen.getByText('Superseded')).toBeInTheDocument();
    // Market-local AND resolved UTC both shown.
    expect(screen.getByText('2026-09-01 00:00:00 → open')).toBeInTheDocument();
    expect(screen.getByText('2026-08-31T16:00:00.000Z')).toBeInTheDocument();
    // Package maxima table.
    expect(screen.getByText('Package rate maxima (§7.1)')).toBeInTheDocument();
    expect(screen.getByTestId('reward-max-A')).toHaveTextContent('A');
  });

  it('shows loading, then error with retry when the schedule read fails', async () => {
    mockRewardConfigApi({
      permissions: ['reward.rule.read'],
      scheduleFails: { status: 503, code: 'DASHBOARD_DATA_UNAVAILABLE' },
    });
    await signIn();

    expect(
      await screen.findByText('Reward configuration unavailable'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('denies the read surface without the reward.rule.read permission', async () => {
    mockRewardConfigApi({ permissions: ['dashboard.view'] });
    await signIn();

    expect(await screen.findByText(/reward\.rule\.read/)).toBeInTheDocument();
  });

  it('shows the blocked state without the SUPER_ADMIN schedule permission', async () => {
    mockRewardConfigApi({ permissions: ['reward.rule.read'] });
    await signIn();

    await screen.findByRole('heading', {
      name: 'Reward rate configuration',
    });
    await contentLoaded();
    expect(
      await screen.findByText('Scheduling reward rates is Super Admin only'),
    ).toBeInTheDocument();
    // The read table still renders (server authority, not UI hiding).
    expect(screen.getAllByText('0.025').length).toBeGreaterThan(0);
    expect(
      screen.queryByRole('button', {
        name: 'Schedule reward rate (Super Admin, audited)',
      }),
    ).not.toBeInTheDocument();
  });

  it('schedules a rate with the mandatory reason and an Idempotency-Key', async () => {
    const mock = mockRewardConfigApi();
    await signIn();

    await screen.findByRole('heading', {
      name: 'Reward rate configuration',
    });
    await contentLoaded();
    fireEvent.change(await screen.findByLabelText('Rate percent per day'), {
      target: { value: '0.0125' },
    });
    fireEvent.change(await screen.findByLabelText('Activation date'), {
      target: { value: '2026-10-01' },
    });
    fireEvent.change(await screen.findByLabelText('Reason'), {
      target: { value: 'Q4 rate review' },
    });
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Schedule reward rate (Super Admin, audited)',
      }),
    );

    await waitFor(() =>
      expect(
        mock.fetchSpy.mock.calls.some(([url, init]) => {
          const method = (init as RequestInit | undefined)?.method ?? 'GET';
          return (
            method === 'POST' &&
            String(url).endsWith(
              `/admin/reward-ops/markets/${rewardOpsMarketA}/rules`,
            )
          );
        }),
      ).toBe(true),
    );
    const [url, init] = mock.fetchSpy.mock.calls.find(
      ([callUrl, callInit]) =>
        (callInit as RequestInit | undefined)?.method === 'POST' &&
        String(callUrl).endsWith(
          `/admin/reward-ops/markets/${rewardOpsMarketA}/rules`,
        ),
    ) ?? [undefined, undefined];
    expect(String(url)).toContain('/admin/reward-ops/markets/');
    const headers = new Headers((init as RequestInit | undefined)?.headers);
    expect(headers.get('idempotency-key')).toBeTruthy();
    expect(JSON.parse(String((init as RequestInit | undefined)?.body))).toEqual(
      {
        package_reference: 'C',
        rate: '0.0125',
        cap_percent: '100',
        effective_date: '2026-10-01',
        reason: 'Q4 rate review',
      },
    );
    expect(
      await screen.findByText(/Reward rate scheduled for package C/iu),
    ).toBeInTheDocument();
  });

  it('asks for confirmation before sending a cap above 100%', async () => {
    const mock = mockRewardConfigApi();
    await signIn();
    const cap = await screen.findByLabelText('Cap percent of purchase amount');
    expect(cap).toHaveValue('100');
    fireEvent.change(screen.getByLabelText('Rate percent per day'), {
      target: { value: '0.02' },
    });
    fireEvent.change(screen.getByLabelText('Activation date'), {
      target: { value: '2026-10-01' },
    });
    fireEvent.change(screen.getByLabelText('Reason'), {
      target: { value: 'Promotion' },
    });
    const submit = () =>
      userEvent.click(
        screen.getByRole('button', {
          name: 'Schedule reward rate (Super Admin, audited)',
        }),
      );
    const posts = () =>
      mock.fetchSpy.mock.calls.filter(
        ([url, init]) =>
          init?.method === 'POST' && String(url).endsWith('/rules'),
      );

    fireEvent.change(cap, { target: { value: '0' } });
    await submit();
    expect(screen.getByText(/cap must be above 0%/iu)).toBeInTheDocument();

    fireEvent.change(cap, { target: { value: '150' } });
    await submit();
    expect(
      screen.getByText('Confirm the cap above 100% before scheduling.'),
    ).toBeInTheDocument();
    expect(posts()).toHaveLength(0);

    await userEvent.click(screen.getByLabelText(/I confirm a cap of 150%/u));
    await submit();
    await screen.findByText(/Reward rate scheduled for package C/iu);
    expect(posts()).toHaveLength(1);
    expect(JSON.parse(String(posts()[0]?.[1]?.body))).toMatchObject({
      cap_percent: '150',
      cap_above_100_confirmed: true,
    });
  });

  describe('a rate for one store', () => {
    const store = {
      branch_id: '44444444-4444-4444-8444-444444444444',
      merchant_id: 'SP001',
      name: 'Special Store',
      status: 'ACTIVE',
      market_id: rewardOpsMarketA,
      created_at: '2026-08-01T00:00:00.000Z',
      application_status: null,
      kyc_status: null,
      mcp_account_id: null,
      available_balance: null,
    };

    async function fill(cap = '100') {
      await userEvent.selectOptions(
        await screen.findByLabelText('Rate applies to'),
        'STORE',
      );
      expect(screen.queryByLabelText('Package reference')).toBeNull();
      fireEvent.change(screen.getByLabelText('Rate percent per day'), {
        target: { value: '0.03' },
      });
      fireEvent.change(
        screen.getByLabelText('Cap percent of purchase amount'),
        { target: { value: cap } },
      );
      fireEvent.change(screen.getByLabelText('Activation date'), {
        target: { value: '2026-10-01' },
      });
      fireEvent.change(screen.getByLabelText('Reason'), {
        target: { value: 'Special fee store' },
      });
    }
    async function chooseStore() {
      await userEvent.type(screen.getByLabelText('Find a store'), 'Special');
      await userEvent.click(
        screen.getByRole('button', { name: 'Search stores' }),
      );
      await userEvent.selectOptions(
        await screen.findByLabelText('Store'),
        store.branch_id,
      );
    }
    const submit = () =>
      userEvent.click(
        screen.getByRole('button', { name: /Schedule reward rate/u }),
      );
    const posts = (mock: ReturnType<typeof mockRewardConfigApi>) =>
      mock.fetchSpy.mock.calls.filter(
        ([url, init]) =>
          init?.method === 'POST' && String(url).endsWith('/rules'),
      );

    it('needs a store, then sends that store and no package', async () => {
      const mock = mockRewardConfigApi({ stores: [store] });
      await signIn();
      await fill();
      await submit();
      expect(
        screen.getByText('Choose the store for this rate.'),
      ).toBeInTheDocument();
      expect(posts(mock)).toHaveLength(0);

      await chooseStore();
      await submit();
      await screen.findByText('Reward rate scheduled for Special Store.');
      expect(posts(mock)).toHaveLength(1);
      expect(JSON.parse(String(posts(mock)[0]?.[1]?.body))).toEqual({
        merchant_branch_id: store.branch_id,
        rate: '0.03',
        cap_percent: '100',
        effective_date: '2026-10-01',
        reason: 'Special fee store',
      });
      expect(
        await screen.findByText('Store: Special Store'),
      ).toBeInTheDocument();
    });

    it('shows the store limit for the start date and refuses a rate above it', async () => {
      const mock = mockRewardConfigApi({
        stores: [store],
        storeLimit: (date) =>
          date === '2026-10-01'
            ? { max_rate_per_day: '0.0125', package_reference: 'A' }
            : { max_rate_per_day: '0.05', package_reference: null },
      });
      await signIn();
      await fill();
      await chooseStore();
      expect(await screen.findByTestId('reward-store-limit')).toHaveTextContent(
        'Highest rate for this store: 0.0125% per day, the maximum of package A, which it sells.',
      );
      await submit();
      expect(screen.getByText(/This rate is too high/u)).toBeInTheDocument();
      expect(posts(mock)).toHaveLength(0);

      fireEvent.change(screen.getByLabelText('Activation date'), {
        target: { value: '2026-10-02' },
      });
      await waitFor(() =>
        expect(screen.getByTestId('reward-store-limit')).toHaveTextContent(
          '0.05% per day. Its special fee has no package maximum.',
        ),
      );
      await submit();
      await screen.findByText('Reward rate scheduled for Special Store.');
      expect(posts(mock)).toHaveLength(1);
    });

    it('keeps showing the chosen store when the form comes back after going offline', async () => {
      mockRewardConfigApi({ stores: [store] });
      await signIn();
      await fill();
      await chooseStore();
      const online = vi
        .spyOn(navigator, 'onLine', 'get')
        .mockReturnValue(false);
      fireEvent(window, new Event('offline'));
      await waitFor(() => expect(screen.queryByLabelText('Store')).toBeNull());
      online.mockRestore();
      fireEvent(window, new Event('online'));
      expect(await screen.findByLabelText('Store')).toHaveDisplayValue(
        'Special Store',
      );
    });

    it('explains a refusal by the server when the limit did not load', async () => {
      mockRewardConfigApi({
        stores: [store],
        createFails: {
          status: 422,
          code: 'REWARD_RATE_EXCEEDS_PACKAGE_MAX',
          details: { packageReference: 'B', maxRatePerDay: '0.025' },
        },
      });
      await signIn();
      await fill();
      await chooseStore();
      expect(await screen.findByTestId('reward-store-limit')).toHaveTextContent(
        'could not be loaded',
      );
      await submit();
      expect(
        await screen.findByText(
          'The rate is above the maximum of package B, which is 0.025% per day.',
        ),
      ).toBeInTheDocument();
    });

    it('refuses a cap above 100% without offering a confirmation', async () => {
      const mock = mockRewardConfigApi({ stores: [store] });
      await signIn();
      await fill('100.000001');
      await chooseStore();
      expect(screen.queryByLabelText(/I confirm a cap/u)).toBeNull();
      await submit();
      expect(screen.getByText(/at most 100%/u)).toBeInTheDocument();
      expect(posts(mock)).toHaveLength(0);
    });

    it('retries an unanswered request with the same key, a changed one with a new key', async () => {
      const mock = mockRewardConfigApi({
        stores: [store],
        createFails: { status: 500, code: 'INTERNAL_ERROR' },
      });
      await signIn();
      await fill();
      await chooseStore();
      const key = (index: number) =>
        new Headers(posts(mock)[index]?.[1]?.headers).get('idempotency-key');
      await submit();
      await screen.findByText(/will not be scheduled twice/u);
      await submit();
      await waitFor(() => expect(posts(mock)).toHaveLength(2));
      expect(key(1)).toBe(key(0));
      fireEvent.change(screen.getByLabelText('Rate percent per day'), {
        target: { value: '0.04' },
      });
      await submit();
      await waitFor(() => expect(posts(mock)).toHaveLength(3));
      expect(key(2)).not.toBe(key(0));
    });
  });

  it('names the packages a store rate is not used for', async () => {
    const [base] = rewardScheduleFixture.rules;
    const row = (
      id: string,
      use: AdminRewardCheckoutUse,
      above?: string[],
    ) => ({
      ...base!,
      id,
      checkout_use: use,
      ...(above ? { above_max_for_packages: above } : {}),
    });
    mockRewardConfigApi({
      scheduleBody: {
        ...rewardScheduleFixture,
        rules: [
          row('unused', 'RATE_NOT_USED', ['A']),
          row('partly', 'OWN_CAP', ['A', 'B']),
          row('used', 'OWN_CAP'),
        ],
      },
    });
    await signIn();
    expect(await screen.findByTestId('reward-rate-unused')).toHaveTextContent(
      'Not used for package A: above the maximum',
    );
    expect(screen.getByTestId('reward-cap-unused')).toHaveTextContent(
      /^100% of purchase$/u,
    );
    expect(screen.getByTestId('reward-rate-partly')).toHaveTextContent(
      'Not used for package A or B: above the maximum',
    );
    expect(screen.getByTestId('reward-rate-used')).toHaveTextContent(
      /^0\.025$/u,
    );
  });

  it('labels each rule by what checkout does with it', async () => {
    const [base] = rewardScheduleFixture.rules;
    const row = (id: string, use: AdminRewardCheckoutUse | null) => ({
      ...base!,
      id,
      cap_type: 'NONE',
      cap_percent: null,
      checkout_use: use,
    });
    mockRewardConfigApi({
      scheduleBody: {
        ...rewardScheduleFixture,
        rules: [
          row('shared', 'SHARED_CAP'),
          row('blocked', 'NO_CAP'),
          row('market', 'RATE_NOT_USED'),
          row('ended', null),
        ],
      },
    });
    await signIn();
    expect(await screen.findByTestId('reward-cap-shared')).toHaveTextContent(
      'No cap Uses the package or market cap',
    );
    expect(screen.getByTestId('reward-cap-blocked')).toHaveTextContent(
      'No cap Not usable at checkout',
    );
    expect(screen.getByTestId('reward-cap-market')).toHaveTextContent(
      'No cap Rate not used at checkout',
    );
    expect(screen.getByTestId('reward-cap-ended')).toHaveTextContent(
      /^No cap$/u,
    );
  });

  it('rejects an invalid rate locally before any server call', async () => {
    const mock = mockRewardConfigApi();
    await signIn();

    await screen.findByRole('heading', {
      name: 'Reward rate configuration',
    });
    await contentLoaded();
    // Package A max is 0.0125: 0.0126 must be rejected client-side.
    fireEvent.change(await screen.findByLabelText('Package reference'), {
      target: { value: 'A' },
    });
    fireEvent.change(await screen.findByLabelText('Rate percent per day'), {
      target: { value: '0.0126' },
    });
    fireEvent.change(await screen.findByLabelText('Activation date'), {
      target: { value: '2026-10-01' },
    });
    fireEvent.change(await screen.findByLabelText('Reason'), {
      target: { value: 'Q4 rate review' },
    });
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Schedule reward rate (Super Admin, audited)',
      }),
    );

    expect(
      await screen.findByText(/exceeds the A package maximum of 0\.0125%/iu),
    ).toBeInTheDocument();
    expect(
      mock.fetchSpy.mock.calls.some(([callUrl, callInit]) => {
        const method = (callInit as RequestInit | undefined)?.method ?? 'GET';
        return (
          method === 'POST' &&
          String(callUrl).includes('/admin/reward-ops/markets/')
        );
      }),
    ).toBe(false);
  });

  it('requires a reason before scheduling', async () => {
    const mock = mockRewardConfigApi();
    await signIn();

    await screen.findByRole('heading', {
      name: 'Reward rate configuration',
    });
    await contentLoaded();
    fireEvent.change(await screen.findByLabelText('Rate percent per day'), {
      target: { value: '0.02' },
    });
    fireEvent.change(await screen.findByLabelText('Activation date'), {
      target: { value: '2026-10-01' },
    });
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Schedule reward rate (Super Admin, audited)',
      }),
    );

    expect(
      await screen.findByText(/reason is mandatory/iu),
    ).toBeInTheDocument();
    expect(
      mock.fetchSpy.mock.calls.some(([callUrl, callInit]) => {
        const method = (callInit as RequestInit | undefined)?.method ?? 'GET';
        return (
          method === 'POST' &&
          String(callUrl).includes('/admin/reward-ops/markets/')
        );
      }),
    ).toBe(false);
  });

  it('shows the resolved UTC preview of the chosen activation date', async () => {
    mockRewardConfigApi();
    await signIn();

    await screen.findByRole('heading', {
      name: 'Reward rate configuration',
    });
    await contentLoaded();
    fireEvent.change(await screen.findByLabelText('Activation date'), {
      target: { value: '2026-10-01' },
    });
    expect(await screen.findByTestId('reward-utc-preview')).toHaveTextContent(
      '2026-10-01 00:00:00 (Asia/Kuala_Lumpur) = 2026-09-30T16:00:00.000Z UTC',
    );
  });

  it('runs axe with zero critical or serious violations', async () => {
    mockRewardConfigApi();
    await signIn();
    await screen.findByRole('heading', {
      name: 'Reward rate configuration',
    });
    await contentLoaded();
    const results = await axe.run(document.body, {
      rules: { region: { enabled: false } },
    });
    const serious = results.violations.filter(
      (violation) =>
        violation.impact === 'critical' || violation.impact === 'serious',
    );
    expect(serious).toEqual([]);
  });
});
