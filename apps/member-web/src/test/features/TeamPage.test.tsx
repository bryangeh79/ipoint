// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { ApiError } from '@ipoint/api-client';
import { TeamPage } from '../../pages/TeamPage';

// Mock i18next
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      const translations: Record<string, string> = {
        'team.title': 'My Team',
        'team.subtitle': 'Referrals, agent status and commissions',
        'team.referralTitle': 'Referral',
        'team.referralCode': 'My referral code',
        'team.inviteLink': 'Registration link',
        'team.copyInviteLink': 'Copy link',
        'team.inviteQr': 'Registration QR code',
        'team.copyCode': 'Copy',
        'team.copied': 'Copied',
        'team.agentUnavailable': 'Agent status could not be loaded',
        'team.copyManually': 'The code is selected.',
        'team.referrer': 'Referred by',
        'team.noReferrer': 'No referrer',
        'team.agentBadge': 'Agent',
        'team.directReferrals': 'Direct referrals (G1)',
        'team.indirectReferrals': 'Indirect referrals (G2)',
        'team.g1Agents': 'Direct agents',
        'team.g2Agents': 'Indirect agents',
        'team.agentStatusTitle': 'Agent status',
        'team.agentStatus.ACTIVE': 'Active',
        'team.agentStatus.NOT_APPLIED': 'Not applied',
        'team.agentStatus.PENDING_PAYMENT': 'Pending payment',
        'team.agentStatus.PAYMENT_CONFIRMED': 'Payment confirmed',
        'team.agentStatus.COURSE_PENDING': 'Course pending',
        'team.agentStatus.COURSE_COMPLETED': 'Course completed',
        'team.agentStatus.PENDING_APPROVAL': 'Pending approval',
        'team.agentStatus.SUSPENDED': 'Suspended',
        'team.agentStatus.DEACTIVATED': 'Deactivated',
        'team.agentStatus.REJECTED': 'Rejected',
        'team.notApplied': 'Not applied',
        'team.notAppliedDescription':
          'You have not applied for agent activation yet.',
        'team.activationFee': 'Activation fee',
        'team.activatedAt': 'Activated',
        'team.commissionSummary': 'Commission summary',
        'team.summaryUnavailable': 'Commission summary unavailable',
        'team.summaryUnavailableDescription':
          'The commission summary could not be loaded right now.',
        'team.marketTotal': 'Earned - {market}',
        'team.entryCount': '{count} entries',
        'team.grandTotal': 'Grand total',
        'team.commissionLedger': 'Commission ledger',
        'team.noCommission': 'No commission entries yet',
        'team.noCommissionDescription':
          'Commissions from your referrals will appear here.',
        'team.showing': 'Showing {from}-{to} of {total}',
        'team.pageOf': 'Page {page} of {total}',
        'team.previous': 'Previous',
        'team.next': 'Next',
        'team.loadError': 'Failed to load your team data',
        'errors.marketAccess': 'Market access required',
        'errors.marketAccessDescription': 'Select a market to view this page.',
        'common.loading': 'Loading...',
        'common.error': 'Something went wrong',
        'common.retry': 'Retry',
      };
      if (options) {
        const defaultValue = options.defaultValue;
        const resolved =
          translations[key] ??
          (typeof defaultValue === 'string' ? defaultValue : key);
        return resolved.replace(/\{(\w+)\}/g, (_, k: string) => {
          const value = options[k];
          return typeof value === 'string' || typeof value === 'number'
            ? String(value)
            : '';
        });
      }
      return translations[key] ?? key;
    },
    i18n: { language: 'en' },
  }),
}));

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
  memberRewardApi: { plans: vi.fn() },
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

import { memberTeamApi as mockedTeamApi } from '../../api/client';

const MOCK_TREE = {
  myCode: 'ABCD1234',
  referrer: { maskedReference: 'AB***', isAgent: true },
  referrals: { g1Count: 2, g2Count: 5, g1Agents: 1, g2Agents: 2 },
};

const MOCK_AGENT_STATUS = {
  activationId: 'act-1',
  status: 'ACTIVE',
  market: 'MY',
  activatedAt: '2026-07-01T00:00:00.000Z',
  currency: 'MYR',
  feeRateVersionId: 'rate-1',
  activationFee: '100.0000000000',
  activationFeeCurrency: 'MYR',
  paymentReference: 'PAY-1',
  courseReference: 'CRS-1',
  rejectionReason: null,
  revocationReason: null,
  createdAt: '2026-06-01T00:00:00.000Z',
  updatedAt: '2026-07-01T00:00:00.000Z',
};

const MOCK_SUMMARY = {
  memberId: 'member-1',
  markets: [
    {
      market: 'MY',
      currency: 'MYR',
      totalEarned: '250.0000000000',
      entryCount: 3,
    },
    {
      market: 'SG',
      currency: 'SGD',
      totalEarned: '10.0000000000',
      entryCount: 1,
    },
  ],
  grandTotal: '260.0000000000',
  currency: 'MYR',
};

const MOCK_LEDGER = {
  entries: [
    {
      id: 'ledger-1',
      publicReference: 'REF-1001',
      beneficiaryId: 'member-1',
      sourceType: 'AGENT_UPGRADE',
      sourceReference: 'src-1',
      market: 'MY',
      currency: 'MYR',
      amount: '50.0000000000',
      generation: 1,
      entryType: 'COMMISSION',
      postingStatus: 'EARNED',
      effectiveTime: '2026-07-01T00:00:00.000Z',
      createdAt: '2026-07-01T00:00:00.000Z',
      reversalLinkage: null,
      auditLinkage: null,
      notes: null,
    },
  ],
  total: 1,
  limit: 20,
  offset: 0,
};

function renderTeamPage() {
  return render(
    <MemoryRouter initialEntries={['/team']}>
      <TeamPage />
    </MemoryRouter>,
  );
}

describe('TeamPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (mockedTeamApi.referralTree as ReturnType<typeof vi.fn>).mockResolvedValue(
      MOCK_TREE,
    );
    (mockedTeamApi.agentStatus as ReturnType<typeof vi.fn>).mockResolvedValue(
      MOCK_AGENT_STATUS,
    );
    (
      mockedTeamApi.commissionSummary as ReturnType<typeof vi.fn>
    ).mockResolvedValue(MOCK_SUMMARY);
    (
      mockedTeamApi.commissionLedger as ReturnType<typeof vi.fn>
    ).mockResolvedValue(MOCK_LEDGER);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders referral code and anonymized tree counts', async () => {
    renderTeamPage();
    expect(
      await screen.findByRole('textbox', { name: 'My referral code' }),
    ).toHaveValue('ABCD1234');
    expect(screen.getByText('AB***')).toBeInTheDocument();
    expect(screen.getByText('Agent')).toBeInTheDocument();
    const counts = screen.getByTestId('team-referral-counts');
    expect(counts.textContent).toContain('2');
    expect(counts.textContent).toContain('5');
    expect(counts.textContent).toContain('1');
  });

  it('renders and copies a registration link for the current member and shows its QR', async () => {
    const user = userEvent.setup();
    const copy = vi.spyOn(navigator.clipboard, 'writeText');
    renderTeamPage();
    const link = await screen.findByRole('textbox', {
      name: 'Registration link',
    });
    const inviteUrl = `${window.location.origin}/register?ref=ABCD1234`;
    expect(link).toHaveValue(inviteUrl);
    expect(
      screen.getByRole('img', { name: 'Registration QR code' }),
    ).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(copy).toHaveBeenCalledWith(inviteUrl);
  });

  it('renders agent status with exact activation fee', async () => {
    renderTeamPage();
    await screen.findByText('Active');
    const status = await screen.findByTestId('team-agent-status');
    expect(status.textContent).toContain('Active');
    expect(status.textContent).toContain('MYR 100');
    expect(status.textContent).toContain('MY');
  });

  it('shows not-applied state when agent status is null', async () => {
    (mockedTeamApi.agentStatus as ReturnType<typeof vi.fn>).mockResolvedValue(
      null,
    );
    renderTeamPage();
    expect(await screen.findByText('Not applied')).toBeInTheDocument();
    expect(
      screen.getByText('You have not applied for agent activation yet.'),
    ).toBeInTheDocument();
  });

  it('keeps commission totals in their actual currencies', async () => {
    renderTeamPage();
    const summary = await screen.findByTestId('team-commission-summary');
    expect(summary.textContent).not.toContain('MYR 260');
    expect(summary.textContent).toContain('MYR 250');
    expect(summary.textContent).toContain('SGD 10');
  });

  it.each(['REF-1001', 'COM-20261215-99999', 'COM-20261215-00100000'])(
    'renders commission %s with exact amounts',
    async (publicReference) => {
      vi.spyOn(mockedTeamApi, 'commissionLedger').mockResolvedValue({
        ...MOCK_LEDGER,
        entries: [{ ...MOCK_LEDGER.entries[0]!, publicReference }],
      });
      renderTeamPage();
      const rows = await screen.findAllByTestId('team-ledger-entry');
      expect(rows).toHaveLength(1);
      expect(rows[0]!.textContent).toContain(publicReference);
      expect(rows[0]!.textContent).toContain('EARNED');
      expect(rows[0]!.textContent).toContain('MYR 50');
      expect(rows[0]!.textContent).toContain('AGENT_UPGRADE');
    },
  );

  it('keeps the referral code available when agent status fails', async () => {
    vi.mocked(mockedTeamApi.agentStatus).mockRejectedValue(
      new Error('Unavailable'),
    );
    renderTeamPage();
    expect(
      await screen.findByText('Agent status could not be loaded'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('textbox', { name: 'My referral code' }),
    ).toHaveValue('ABCD1234');
  });

  it('selects the referral code when the browser denies clipboard access', async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(
      new Error('Denied'),
    );
    renderTeamPage();
    const code = await screen.findByRole<HTMLInputElement>('textbox', {
      name: 'My referral code',
    });
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(
      await screen.findByText('The code is selected.'),
    ).toBeInTheDocument();
    expect(code.selectionStart).toBe(0);
    expect(code.selectionEnd).toBe(code.value.length);
  });

  it('shows empty state for commission ledger without rows', async () => {
    (
      mockedTeamApi.commissionLedger as ReturnType<typeof vi.fn>
    ).mockResolvedValue({
      entries: [],
      total: 0,
      limit: 20,
      offset: 0,
    });
    renderTeamPage();
    expect(
      await screen.findByText('No commission entries yet'),
    ).toBeInTheDocument();
  });

  it('shows market gate on referral 403 market error', async () => {
    (mockedTeamApi.referralTree as ReturnType<typeof vi.fn>).mockRejectedValue(
      new ApiError(403, { code: 'MARKET_ACCESS_DENIED', message: 'No market' }),
    );
    renderTeamPage();
    expect(
      await screen.findByText('Market access required'),
    ).toBeInTheDocument();
  });

  it('shows retry on referral error', async () => {
    (mockedTeamApi.referralTree as ReturnType<typeof vi.fn>).mockRejectedValue(
      new ApiError(0, { message: 'Network failure' }),
    );
    renderTeamPage();
    expect(
      await screen.findByText('Failed to load your team data'),
    ).toBeInTheDocument();
    expect(screen.getByText('Retry')).toBeInTheDocument();
  });
});
