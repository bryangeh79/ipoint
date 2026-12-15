// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { ApiError } from '@ipoint/api-client';
import { WalletPage } from '../../pages/WalletPage';

// Mock i18next
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      const translations: Record<string, string> = {
        'wallet.title': 'Wallet',
        'wallet.subtitle': 'Your iPoint wallet balance and activity',
        'wallet.marketLabel': 'Market',
        'wallet.viewingMarket': 'View market',
        'wallet.ipointWallet': 'iPoint Wallet',
        'wallet.commissionWallet': 'Commission Wallet',
        'wallet.commissionEarned': 'Total posted commission',
        'wallet.noEarnedCommission': 'No posted commission yet',
        'wallet.commissionPendingUnavailable': 'Amount unavailable',
        'wallet.viewPointRecords': 'iPoint records',
        'wallet.viewCommissionRecords': 'View commission records',
        'wallet.pointLedger': 'iPoint ledger',
        'wallet.redeemPoints': 'Redeem iPoint',
        'wallet.switchToRedeem': 'Switch market to redeem',
        'wallet.commissionPosted': 'Posted',
        'wallet.commissionEntryTypes.MEMBER_CONSUMPTION_G1_EARN':
          'Direct purchase commission',
        'wallet.entryTypes.REDEMPTION_DEBIT': 'Points redeemed',
        'team.commissionLedger': 'Commission ledger',
        'team.noCommission': 'No commission entries yet',
        'team.summaryUnavailable': 'Commission summary unavailable',
        'wallet.currencyUnknown': '-',
        'wallet.availableBalance': 'Available',
        'wallet.pendingBalance': 'Pending',
        'wallet.reversedBalance': 'Reversed',
        'wallet.ledgerTitle': 'Ledger history',
        'wallet.entryGeneric': 'Wallet entry',
        'wallet.refundTransaction': 'Transaction #{number}',
        'wallet.entryTypes.PENDING': 'Pending',
        'wallet.entryTypes.AVAILABLE': 'Available',
        'wallet.entryTypes.REVERSED': 'Reversed',
        'wallet.entryTypes.COMPENSATION': 'Compensation',
        'wallet.entryTypes.TRANSACTION_REFUND': 'Points deducted for refund',
        'wallet.entryTypes.ADJUSTMENT': 'Adjustment',
        'wallet.balanceAfter': 'After',
        'wallet.showing': 'Showing {from}-{to} of {total}',
        'wallet.pageOf': 'Page {page} of {total}',
        'wallet.previous': 'Previous',
        'wallet.next': 'Next',
        'wallet.noWallet': 'No wallet yet',
        'wallet.noWalletDescription':
          'Your iPoint wallet will appear here once available.',
        'wallet.noEntries': 'No records',
        'wallet.noEntriesDescription': 'Your wallet activity will appear here.',
        'wallet.loadError': 'Failed to load wallet',
        'wallet.rewardSummary': 'Reward activity',
        'wallet.rewardSummaryDescription':
          'View your iPoint reward plans and earnings',
        'wallet.viewRewards': 'View rewards',
        'wallet.marketNote': 'Balances are shown per market.',
        'errors.marketAccess': 'Market access required',
        'errors.marketAccessDescription': 'Select a market to view this page.',
        'errors.selectMarket': 'Select market',
        'common.loading': 'Loading...',
        'common.error': 'Something went wrong',
        'common.retry': 'Retry',
      };
      if (options) {
        const resolved = translations[key] ?? key;
        return resolved.replace(/\{(\w+)\}/g, (_, k) =>
          String(options[k] ?? ''),
        );
      }
      return translations[key] ?? key;
    },
    i18n: { language: 'en' },
  }),
}));

// Mock the api client module used by WalletPage
vi.mock('../../api/client', () => ({
  apiClient: {
    get: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
    login: vi.fn(),
    setTokens: vi.fn(),
    clearSession: vi.fn(),
    attemptSessionRestore: vi.fn().mockResolvedValue(false),
    isAuthenticated: false,
    onSessionExpired: null,
  },
  memberAdsContentApi: { home: vi.fn() },
  memberWalletApi: {
    listWallets: vi.fn(),
    getWallet: vi.fn(),
    walletEntries: vi.fn(),
  },
  memberRewardApi: { plans: vi.fn(), purchases: vi.fn() },
  memberTeamApi: {
    referralTree: vi.fn(),
    agentStatus: vi.fn(),
    commissionSummary: vi.fn(),
    commissionLedger: vi.fn(),
  },
  memberRedemptionApi: {
    catalog: vi.fn(),
    itemDetail: vi.fn(),
    quote: vi.fn(),
    confirmOrder: vi.fn(),
  },
}));

import {
  apiClient as mockedApiClient,
  memberRewardApi as mockedRewardApi,
  memberTeamApi as mockedTeamApi,
  memberWalletApi as mockedWalletApi,
} from '../../api/client';

const MOCK_MARKETS = [
  {
    id: 'market-my',
    code: 'MY',
    name: 'Malaysia',
    isEnabled: true,
    isCurrent: true,
    sortOrder: 1,
  },
];

const SG_MARKET = {
  id: 'market-sg',
  code: 'SG',
  name: 'Singapore',
  isEnabled: true,
};

const ACTIVE_AGENT = {
  activationId: 'synthetic-activation',
  status: 'ACTIVE',
  market: 'MY',
  activatedAt: '2026-12-12T00:00:00.000Z',
  currency: 'MYR',
  feeRateVersionId: null,
  activationFee: null,
  activationFeeCurrency: 'MYR',
  paymentReference: null,
  courseReference: null,
  rejectionReason: null,
  revocationReason: null,
  createdAt: '2026-12-12T00:00:00.000Z',
  updatedAt: '2026-12-12T00:00:00.000Z',
};

const EMPTY_COMMISSION = {
  memberId: 'member-1',
  markets: [],
  grandTotal: '0.00',
  currency: 'MYR',
};

const COMMISSION_PAGE = {
  entries: [
    {
      id: 'commission-1',
      publicReference: 'CP-MY-001',
      beneficiaryId: 'member-1',
      sourceType: 'MEMBER_CONSUMPTION',
      sourceReference: 'tx-1',
      market: 'MY',
      entryType: 'MEMBER_CONSUMPTION_G1_EARN',
      postingStatus: 'EARNED',
      currency: 'MYR',
      amount: '4.85',
      generation: 1,
      effectiveTime: '2026-08-01T00:00:00Z',
      createdAt: '2026-08-01T00:00:00Z',
      reversalLinkage: null,
      auditLinkage: null,
      notes: null,
    },
  ],
  limit: 20,
  offset: 0,
  total: 1,
};

const MOCK_WALLETS = [
  {
    id: 'wallet-1',
    memberId: 'member-1',
    marketId: 'market-my',
    pendingBalance: '12.5000000000',
    availableBalance: '187.0000000000',
    reversedBalance: '0.0000000000',
    version: 3,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-08-01T00:00:00.000Z',
  },
];

const MOCK_ENTRIES = {
  entries: [
    {
      id: 'entry-1',
      walletAccountId: 'wallet-1',
      memberId: 'member-1',
      marketId: 'market-my',
      entrySequence: 2,
      entryType: 'AVAILABLE',
      amount: '10.0000000000',
      balanceBefore: '177.0000000000',
      balanceAfter: '187.0000000000',
      idempotencyKey: 'idem-1',
      referenceType: 'REWARD',
      referenceId: 'ref-1',
      description: 'Reward accrual',
      reason: null,
      actorId: null,
      marketTimezone: null,
      createdAt: '2026-08-01T00:00:00.000Z',
    },
  ],
  total: 1,
  limit: 20,
  offset: 0,
};

function renderWalletPage() {
  return render(
    <MemoryRouter initialEntries={['/wallet']}>
      <Routes>
        <Route path="/wallet" element={<WalletPage />} />
        <Route path="/market" element={<div>Market switch page</div>} />
        <Route path="/reward" element={<div>Rewards page</div>} />
        <Route path="/redemption" element={<div>Redemption page</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('WalletPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(mockedTeamApi.agentStatus).mockResolvedValue(null);
    vi.mocked(mockedRewardApi.purchases).mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 5,
      totalPages: 0,
      nextCredit: null,
      estimatedRemaining: '0.0000000000',
      awaitingEstimate: false,
    });
    (mockedApiClient.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { currentMarket: MOCK_MARKETS[0], enabledMarkets: MOCK_MARKETS },
    });
    (mockedWalletApi.listWallets as ReturnType<typeof vi.fn>).mockResolvedValue(
      MOCK_WALLETS,
    );
    (
      mockedWalletApi.walletEntries as ReturnType<typeof vi.fn>
    ).mockResolvedValue(MOCK_ENTRIES);
    vi.spyOn(mockedTeamApi, 'commissionSummary')
      .mockReset()
      .mockResolvedValue(EMPTY_COMMISSION);
    vi.spyOn(mockedTeamApi, 'commissionLedger')
      .mockReset()
      .mockResolvedValue({ ...COMMISSION_PAGE, entries: [], total: 0 });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([false, true])(
    'keeps long-term projections on purchase rows (uncertain next credit: %s)',
    async (awaitingEstimate) => {
      vi.mocked(mockedRewardApi.purchases).mockResolvedValue({
        page: 1,
        pageSize: 5,
        total: 1,
        totalPages: 1,
        awaitingEstimate,
        nextCredit: { businessDate: '2026-12-14', amount: '0.5000000000' },
        estimatedRemaining: '999.5000000000',
        items: [
          {
            id: 'reward-47',
            transactionNumber: '47',
            merchantName: 'Demo Market',
            purchaseDate: '2026-12-13',
            purchaseAmount: '1000.0000000000',
            currency: 'MYR',
            status: 'SCHEDULED',
            totalEarned: '0.0000000000',
            capAmount: '1000.0000000000',
            remainingToCap: '999.5000000000',
            includedInRemainingEstimate: true,
            scheduledBusinessDate: '2026-12-14',
            awaitingEstimate: false,
            nextCredit: {
              businessDate: '2026-12-14',
              amount: '0.5000000000',
              dailyRate: '0.0500000000',
            },
          },
        ],
      });
      renderWalletPage();
      const row = await screen.findByTestId('wallet-purchase-reward');
      expect(within(row).getByText('Demo Market')).toBeVisible();
      expect(within(row).getByText('MYR 1000')).toBeVisible();
      expect(within(row).getByText('0.05%')).toBeVisible();
      expect(within(row).getByText('999.5 iPoint')).toBeVisible();
      const estimate = screen.getByTestId('wallet-reward-estimate');
      expect(
        within(estimate).queryByText('999.5 iPoint'),
      ).not.toBeInTheDocument();
      if (awaitingEstimate) {
        expect(
          within(estimate).queryByText('0.5 iPoint'),
        ).not.toBeInTheDocument();
        expect(
          within(estimate).queryByText('2026-12-14'),
        ).not.toBeInTheDocument();
        expect(
          within(estimate).getByText('wallet.rewardEstimateUnavailable'),
        ).toBeVisible();
      } else {
        expect(within(estimate).getByText('0.5 iPoint')).toBeVisible();
        expect(within(estimate).getByText('2026-12-14')).toBeVisible();
      }
      expect(mockedRewardApi.purchases).toHaveBeenCalledWith(
        { marketId: 'market-my', page: 1, pageSize: 5 },
        expect.any(AbortSignal),
      );
    },
  );

  it('shows a transaction refund clawback as a deduction and preserves ordinary compensation', async () => {
    const common = MOCK_ENTRIES.entries[0]!;
    vi.mocked(mockedWalletApi.walletEntries).mockResolvedValue({
      ...MOCK_ENTRIES,
      total: 2,
      entries: [
        {
          ...common,
          id: 'refund-entry',
          entryType: 'COMPENSATION',
          referenceType: 'TRANSACTION_CORRECTION',
          reason: 'TRANSACTION_REFUND',
          description: 'REFUND compensation for transaction 50',
          amount: '10.2840000000',
          balanceBefore: '309.4242600000',
          balanceAfter: '299.1402600000',
        },
        { ...common, entryType: 'COMPENSATION', description: 'Support credit' },
      ],
    });

    renderWalletPage();

    const [refund, credit] = await screen.findAllByTestId(
      'wallet-ledger-entry',
    );
    expect(
      within(refund!).getByText('Points deducted for refund'),
    ).toBeVisible();
    expect(within(refund!).getByText('Transaction #50')).toBeVisible();
    expect(within(refund!).getByText('−10.284 iPoint')).toBeVisible();
    expect(within(refund!).getByText('After 299.14026')).toBeVisible();
    expect(within(credit!).getByText('Compensation')).toBeVisible();
    expect(within(credit!).getByText('10 iPoint')).toBeVisible();
  });

  it('renders balance with exact decimal string and trimmed display', async () => {
    renderWalletPage();
    expect(
      await screen.findByTestId('wallet-balance-card'),
    ).toBeInTheDocument();
    // '187.0000000000' renders losslessly as '187', pending '12.5', reversed '0'
    expect(screen.getByText('187', { exact: true })).toHaveTextContent(
      '187 iPoint',
    );
    expect(screen.getByText('12.5')).toBeInTheDocument();
    expect(screen.getByText('0')).toBeInTheDocument();
    expect(screen.getByText('Malaysia (MY)')).toBeInTheDocument();
  });

  it('renders ledger entries with exact amounts and balance-after', async () => {
    renderWalletPage();
    const rows = await screen.findAllByTestId('wallet-ledger-entry');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.textContent).toContain('Available');
    expect(rows[0]!.textContent).toContain('Reward accrual');
    expect(rows[0]!.textContent).toContain('10');
    expect(rows[0]!.textContent).toContain('187');
  });

  it('shows empty state when ledger has no entries', async () => {
    (
      mockedWalletApi.walletEntries as ReturnType<typeof vi.fn>
    ).mockResolvedValue({ entries: [], total: 0, limit: 20, offset: 0 });
    renderWalletPage();
    expect(await screen.findByText('No records')).toBeInTheDocument();
    expect(
      screen.getByText('Your wallet activity will appear here.'),
    ).toBeInTheDocument();
  });

  it('shows empty state when there are no wallets', async () => {
    (mockedWalletApi.listWallets as ReturnType<typeof vi.fn>).mockResolvedValue(
      [],
    );
    renderWalletPage();
    expect(await screen.findByText('No wallet yet')).toBeInTheDocument();
  });

  it('shows market gate on 403 market error', async () => {
    (mockedWalletApi.listWallets as ReturnType<typeof vi.fn>).mockRejectedValue(
      new ApiError(403, { code: 'MARKET_ACCESS_DENIED', message: 'No market' }),
    );
    renderWalletPage();
    expect(
      await screen.findByText('Market access required'),
    ).toBeInTheDocument();
    expect(screen.getByText('Select market')).toBeInTheDocument();
  });

  it('shows retry on generic error', async () => {
    (mockedWalletApi.listWallets as ReturnType<typeof vi.fn>).mockRejectedValue(
      new ApiError(0, { message: 'Network failure' }),
    );
    renderWalletPage();
    expect(
      await screen.findByText('Failed to load wallet'),
    ).toBeInTheDocument();
    expect(screen.getByText('Retry')).toBeInTheDocument();
  });

  it('shows loading skeleton while fetching', async () => {
    let resolveWallets: (value: unknown) => void = () => {};
    (mockedWalletApi.listWallets as ReturnType<typeof vi.fn>).mockReturnValue(
      new Promise((resolve) => {
        resolveWallets = resolve;
      }),
    );
    renderWalletPage();
    const card = await screen.findByTestId('wallet-balance-card');
    expect(
      within(card).getByRole('status', { name: 'Loading...' }),
    ).toBeInTheDocument();
    resolveWallets(MOCK_WALLETS);
    await waitFor(() => {
      expect(screen.getByText('187', { exact: true })).toHaveTextContent(
        '187 iPoint',
      );
    });
  });

  it('links to the reward page from the reward summary card', async () => {
    const user = userEvent.setup();
    renderWalletPage();
    expect(await screen.findByText('Reward activity')).toBeInTheDocument();
    await user.click(screen.getByText('View rewards'));
    expect(await screen.findByText('Rewards page')).toBeInTheDocument();
  });

  const references = [
    'CP-MY-001',
    'COM-20261215-99999',
    'COM-20261215-00100000',
  ];
  it.each(references)('shows wallet commission %s', async (publicReference) => {
    const user = userEvent.setup();
    vi.mocked(mockedTeamApi.agentStatus).mockResolvedValue(ACTIVE_AGENT);
    vi.spyOn(mockedTeamApi, 'commissionSummary').mockResolvedValue({
      ...EMPTY_COMMISSION,
      markets: [
        { market: 'MY', currency: 'MYR', entryCount: 1, totalEarned: '4.85' },
        {
          market: 'SG',
          currency: 'SGD',
          entryCount: 1,
          totalEarned: '92.00',
        },
      ],
      grandTotal: '96.85',
    });
    const ledger = vi
      .spyOn(mockedTeamApi, 'commissionLedger')
      .mockResolvedValue({
        ...COMMISSION_PAGE,
        entries: [{ ...COMMISSION_PAGE.entries[0]!, publicReference }],
      });
    renderWalletPage();
    const points = await screen.findByTestId('wallet-balance-card');
    const commission = await screen.findByTestId('commission-wallet-card');
    expect(await within(commission).findByText('4.85')).toHaveTextContent(
      'MYR 4.85',
    );
    expect(
      within(commission).queryByText(/92\.00|96\.85/),
    ).not.toBeInTheDocument();
    expect(within(commission).getByText('Amount unavailable')).toBeVisible();
    expect(
      within(commission).queryByRole('link', { name: /redeem/i }),
    ).not.toBeInTheDocument();
    expect(await screen.findByTestId('wallet-ledger-entry')).toBeVisible();
    await user.click(
      within(commission).getByRole('button', {
        name: 'View commission records',
      }),
    );
    expect(
      screen.getByRole('heading', { name: 'Ledger history' }),
    ).toHaveFocus();
    expect(
      await screen.findByTestId('commission-ledger-entry'),
    ).toHaveTextContent(publicReference);
    expect(screen.queryByTestId('wallet-ledger-entry')).not.toBeInTheDocument();
    expect(ledger).toHaveBeenCalledWith({
      market: 'MY',
      limit: 20,
      offset: 0,
    });
    await user.click(
      within(points).getByRole('link', { name: 'Redeem iPoint' }),
    );
    expect(await screen.findByText('Redemption page')).toBeInTheDocument();
  });

  it('keeps another market scoped and discards commission results from the previous market', async () => {
    const user = userEvent.setup();
    vi.mocked(mockedTeamApi.agentStatus).mockImplementation(async (market) =>
      market === 'MY' ? ACTIVE_AGENT : null,
    );
    vi.spyOn(mockedApiClient, 'get').mockResolvedValue({
      data: {
        currentMarket: MOCK_MARKETS[0],
        enabledMarkets: [...MOCK_MARKETS, SG_MARKET],
      },
      requestId: 'market',
    });
    let completeMy = (_page: typeof COMMISSION_PAGE) => {};
    vi.spyOn(mockedTeamApi, 'commissionLedger').mockImplementation(
      ({ market } = {}) =>
        market === 'MY'
          ? new Promise((resolve) => {
              completeMy = resolve;
            })
          : Promise.resolve({ ...COMMISSION_PAGE, entries: [], total: 0 }),
    );
    renderWalletPage();
    await user.click(
      await screen.findByRole('button', { name: 'View commission records' }),
    );
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'View market' }),
      'market-sg',
    );
    await waitFor(() =>
      expect(mockedTeamApi.agentStatus).toHaveBeenCalledWith('SG'),
    );
    expect(
      screen.queryByTestId('commission-wallet-card'),
    ).not.toBeInTheDocument();
    expect(mockedTeamApi.commissionLedger).not.toHaveBeenCalledWith(
      expect.objectContaining({ market: 'SG' }),
    );
    expect(
      screen.getByRole('link', { name: 'Switch market to redeem' }),
    ).toHaveAttribute('href', '/market');
    expect(
      screen.queryByRole('link', { name: 'Redeem iPoint' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText('187', { exact: true })).not.toBeInTheDocument();
    await act(() => {
      completeMy(COMMISSION_PAGE);
    });
    expect(screen.queryByText('CP-MY-001')).not.toBeInTheDocument();
  });

  it('preserves iPoint balances and records when the commission summary fails', async () => {
    vi.mocked(mockedTeamApi.agentStatus).mockResolvedValue(ACTIVE_AGENT);
    vi.spyOn(mockedTeamApi, 'commissionSummary').mockRejectedValue(
      new ApiError(500, { message: 'Unavailable' }),
    );
    renderWalletPage();
    expect(
      await screen.findByText('Commission summary unavailable'),
    ).toBeVisible();
    expect(await screen.findByTestId('wallet-ledger-entry')).toHaveTextContent(
      'Reward accrual',
    );
    expect(screen.getByText('187', { exact: true })).toHaveTextContent(
      '187 iPoint',
    );
  });

  it.each([
    null,
    { ...ACTIVE_AGENT, status: 'SUSPENDED' },
    { ...ACTIVE_AGENT, market: 'SG' },
  ])(
    'does not request or render commissions for an ineligible wallet (%j)',
    async (agent) => {
      vi.mocked(mockedTeamApi.agentStatus).mockResolvedValue(agent);
      renderWalletPage();
      const estimate = await screen.findByText('wallet.noUpcomingReward');
      expect(estimate).toBeVisible();
      expect(mockedTeamApi.agentStatus).toHaveBeenCalledWith('MY');
      expect(
        screen.queryByTestId('commission-wallet-card'),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Commission ledger' }),
      ).not.toBeInTheDocument();
      expect(mockedTeamApi.commissionSummary).not.toHaveBeenCalled();
      expect(mockedTeamApi.commissionLedger).not.toHaveBeenCalled();
    },
  );
});
