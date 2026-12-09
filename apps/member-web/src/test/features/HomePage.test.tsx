// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { AuthProvider } from '../../auth/AuthProvider';
import { HomePage } from '../../pages/HomePage';
import { ApiClient, ApiError } from '@ipoint/api-client';
import {
  apiClient as globalApiClient,
  memberAdsContentApi as globalContentApi,
  memberWalletApi as globalWalletApi,
} from '../../api/client';

// Mock i18next
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      const translations: Record<string, string> = {
        'home.title': 'Welcome to iPoint',
        'home.subtitle': 'Earn rewards on your everyday spending',
        'home.welcomeMessage': 'Welcome, {name}',
        'home.myQr': 'Show my QR',
        'home.merchantDiscovery': 'Merchant Discovery',
        'home.merchantDiscoveryDescription': 'Find merchants near you',
        'home.kycStatus': 'KYC Status',
        'home.kycStatusDescription':
          'Complete verification to unlock full features',
        'home.kycVerifyNow': 'Verify Now',
        'home.kycApprovedLabel': 'Verified',
        'home.walletTitle': 'iPoint Wallet',
        'home.walletEmpty': 'No wallet yet for this market.',
        'home.walletUnavailable': 'Could not load your balance.',
        'home.openWallet': 'View wallet',
        'home.accountCountryLabel': 'Account Country',
        'home.currentMarketLabel': 'Current Market',
        'home.switchMarket': 'Switch',
        'home.quickActions': 'Quick Actions',
        'home.marketHighlights': 'Market highlights',
        'home.contentUnavailable': 'Market highlights are unavailable',
        'home.sponsored': 'Sponsored',
        'home.promoted': 'Promoted',
        'home.learnMore': 'Learn more',
        'wallet.availableBalance': 'Available',
        'wallet.pendingBalance': 'Pending balance',
        'profile.notProvided': 'Not provided',
        'profile.kycPending': 'Pending',
        'profile.kycRejected': 'Rejected',
        'profile.kycNotStarted': 'Not Started',
        'profile.kycApproved': 'Approved',
        'merchants.title': 'Merchant Discovery',
        'common.loading': 'Loading...',
        'common.error': 'Something went wrong',
        'common.retry': 'Retry',
        'common.comingSoonDescription':
          'This feature is not available yet. Stay tuned!',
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

// Mock the global apiClient that HomePage uses directly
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
  memberWalletApi: { listWallets: vi.fn() },
  memberAdsContentApi: {
    home: vi.fn().mockResolvedValue({
      market_id: 'market-a',
      as_of: '2026-08-08T00:00:00.000Z',
      ads: [],
      articles: [],
    }),
  },
}));

function createTestClient() {
  const client = new ApiClient('http://localhost:3000/api/v1');
  vi.spyOn(client, 'attemptSessionRestore').mockResolvedValue(false);
  return client;
}

function renderHomePage(client: ApiClient) {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <AuthProvider apiClient={client} autoRestore={false}>
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/qr" element={<div>QR page</div>} />
          <Route path="/wallet" element={<div>Wallet page</div>} />
          <Route
            path="/merchants"
            element={<div>Merchant discovery page</div>}
          />
          <Route path="/kyc" element={<div>KYC page</div>} />
          <Route path="/market" element={<div>Market switch page</div>} />
          <Route path="/profile" element={<div>Profile page</div>} />
        </Routes>
      </AuthProvider>
    </MemoryRouter>,
  );
}

describe('HomePage', () => {
  let client: ApiClient;
  let user: ReturnType<typeof userEvent.setup>;

  beforeEach(() => {
    client = createTestClient();
    user = userEvent.setup();
    vi.spyOn(globalWalletApi, 'listWallets').mockReset().mockResolvedValue([]);
    (globalContentApi.home as ReturnType<typeof vi.fn>)
      .mockReset()
      .mockResolvedValue({
        market_id: 'market-a',
        as_of: '2026-08-08T00:00:00.000Z',
        ads: [],
        articles: [],
      });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('welcome message and market display', () => {
    it('renders sponsor and promoted labels from the active market content surface', async () => {
      (globalApiClient.get as ReturnType<typeof vi.fn>).mockResolvedValue({
        data: {
          id: 'u1',
          name: 'Jane',
          email: 'jane@example.com',
          countryCode: 'MY',
          marketCode: 'MY',
          kycStatus: 'approved',
          createdAt: '2024-01-01T00:00:00Z',
        },
      });
      (globalContentApi.home as ReturnType<typeof vi.fn>).mockResolvedValue({
        market_id: 'market-a',
        as_of: '2026-08-08T00:00:00.000Z',
        ads: [
          {
            public_id: 'ad-1',
            placement_code: 'HOME_HERO',
            title: 'Dining week',
            summary: 'Local offers',
            creative_media_url: 'https://cdn.example.test/ad.webp',
            creative_alt_text: 'Dining',
            target_url: null,
            is_sponsored: true,
            sponsor_label: 'Sponsored',
          },
        ],
        articles: [
          {
            public_id: 'article-1',
            slug: 'market-news',
            title: 'Market news',
            excerpt: 'Local update',
            cover_media_url: null,
            cover_alt_text: null,
            is_promoted: true,
            sponsor_label: 'Promoted',
            published_at: '2026-08-08T00:00:00.000Z',
          },
        ],
      });
      renderHomePage(client);
      expect(await screen.findByText('Sponsored')).toBeInTheDocument();
      expect(screen.getByText('Promoted')).toBeInTheDocument();
      expect(screen.getByText('Dining week')).toBeInTheDocument();
      expect(screen.getByText('Market news')).toBeInTheDocument();
    });

    it('shows welcome message with member name', async () => {
      (globalApiClient.get as ReturnType<typeof vi.fn>).mockImplementation(
        async (path: string) => {
          if (path === '/members/me') {
            return {
              data: {
                id: 'u1',
                name: 'Jane',
                email: 'jane@example.com',
                countryCode: 'MY',
                marketCode: 'SG',
                kycStatus: 'approved',
                createdAt: '2024-01-01T00:00:00Z',
              },
              requestId: 'req-1',
            };
          }
          throw new ApiError(404, { message: 'Not found' });
        },
      );

      renderHomePage(client);

      await waitFor(() => {
        expect(screen.getByText('Welcome, Jane')).toBeInTheDocument();
      });
      expect(globalApiClient.get).toHaveBeenCalledWith(
        '/members/me/market',
        expect.any(Object),
      );
    });

    it('shows Account Country and Current Market distinction', async () => {
      (globalApiClient.get as ReturnType<typeof vi.fn>).mockImplementation(
        async (path: string) => {
          if (path === '/members/me/market') {
            return {
              data: { currentMarket: { id: 'market-sg', code: 'SG' } },
              requestId: 'req-1',
            };
          }
          if (path === '/members/me') {
            return {
              data: {
                id: 'u1',
                name: 'Jane',
                email: 'jane@example.com',
                countryCode: 'MY',
                kycStatus: 'approved',
                createdAt: '2024-01-01T00:00:00Z',
              },
              requestId: 'req-1',
            };
          }
          throw new ApiError(404, { message: 'Not found' });
        },
      );

      renderHomePage(client);

      await waitFor(() => {
        expect(screen.getByText(/Account Country/)).toHaveTextContent('MY');
        expect(screen.getByText(/Current Market/)).toHaveTextContent('SG');
      });
    });
  });

  describe('KYC status card', () => {
    it('shows approved badge when KYC is approved', async () => {
      (globalApiClient.get as ReturnType<typeof vi.fn>).mockImplementation(
        async (path: string) => {
          if (path === '/members/me') {
            return {
              data: {
                id: 'u1',
                name: 'Jane',
                email: 'jane@example.com',
                countryCode: 'MY',
                marketCode: 'SG',
                kycStatus: 'approved',
                createdAt: '2024-01-01T00:00:00Z',
              },
              requestId: 'req-1',
            };
          }
          throw new ApiError(404, { message: 'Not found' });
        },
      );

      renderHomePage(client);

      await waitFor(() => {
        expect(screen.getByText('Verified')).toBeInTheDocument();
      });
    });

    it('shows "Verify Now" when KYC not started', async () => {
      (globalApiClient.get as ReturnType<typeof vi.fn>).mockImplementation(
        async (path: string) => {
          if (path === '/members/me') {
            return {
              data: {
                id: 'u1',
                name: 'Jane',
                email: 'jane@example.com',
                countryCode: 'MY',
                marketCode: 'SG',
                kycStatus: 'not_started',
                createdAt: '2024-01-01T00:00:00Z',
              },
              requestId: 'req-1',
            };
          }
          throw new ApiError(404, { message: 'Not found' });
        },
      );

      renderHomePage(client);

      await waitFor(() => {
        expect(screen.getByText('Verify Now')).toBeInTheDocument();
      });
    });

    it('shows "Pending" when KYC is pending', async () => {
      (globalApiClient.get as ReturnType<typeof vi.fn>).mockImplementation(
        async (path: string) => {
          if (path === '/members/me') {
            return {
              data: {
                id: 'u1',
                name: 'Jane',
                email: 'jane@example.com',
                countryCode: 'MY',
                marketCode: 'SG',
                kycStatus: 'pending',
                createdAt: '2024-01-01T00:00:00Z',
              },
              requestId: 'req-1',
            };
          }
          throw new ApiError(404, { message: 'Not found' });
        },
      );

      renderHomePage(client);

      await waitFor(() => {
        expect(screen.getByText('Pending')).toBeInTheDocument();
      });
    });
  });

  describe('home wallet summary', () => {
    const wallet = {
      id: 'wallet-1',
      memberId: 'u1',
      marketId: 'market-sg',
      version: 1,
      availableBalance: '1234567890.1234567890',
      pendingBalance: '1.200',
      reversedBalance: '0',
      createdAt: '2024-01-01T00:00:00Z',
      updatedAt: '2024-01-01T00:00:00Z',
    };

    beforeEach(() => {
      vi.spyOn(globalApiClient, 'get').mockImplementation((path) =>
        Promise.resolve({
          data:
            path === '/members/me/market'
              ? { currentMarket: { id: 'market-sg', code: 'SG' } }
              : {
                  id: 'u1',
                  name: 'Jane',
                  countryCode: 'MY',
                  kycStatus: 'approved',
                },
          requestId: 'request',
        }),
      );
    });

    it('shows the exact current-market balance and removes the empty promotions section', async () => {
      vi.spyOn(globalWalletApi, 'listWallets').mockResolvedValue([
        {
          ...wallet,
          id: 'wallet-2',
          marketId: 'market-my',
          availableBalance: '99',
        },
        wallet,
      ]);
      renderHomePage(client);
      const balance = screen.getByRole('region', { name: 'iPoint Wallet' });
      expect(
        await within(balance).findByText('1234567890.123456789'),
      ).toBeVisible();
      expect(within(balance).getByText('1.2')).toBeVisible();
      expect(within(balance).queryByText('99')).not.toBeInTheDocument();
      expect(
        screen.queryByRole('region', { name: 'Market highlights' }),
      ).not.toBeInTheDocument();
      await user.click(
        within(balance).getByRole('button', { name: 'View wallet' }),
      );
      expect(screen.getByText('Wallet page')).toBeVisible();
    });

    it('shows no wallet when the only wallet is from another market', async () => {
      vi.spyOn(globalWalletApi, 'listWallets').mockResolvedValue([
        { ...wallet, marketId: 'market-my' },
      ]);
      renderHomePage(client);
      expect(
        await screen.findByText('No wallet yet for this market.'),
      ).toBeVisible();
      expect(
        screen.queryByText('1234567890.123456789'),
      ).not.toBeInTheDocument();
    });

    it('keeps the QR action available on wallet failure and retries the wallet read', async () => {
      vi.spyOn(globalWalletApi, 'listWallets')
        .mockRejectedValueOnce(new ApiError(500, { message: 'Unavailable' }))
        .mockResolvedValueOnce([{ ...wallet, availableBalance: '0.000' }]);
      renderHomePage(client);
      expect(
        await screen.findByText('Could not load your balance.'),
      ).toBeVisible();
      expect(screen.getByRole('button', { name: 'Show my QR' })).toBeEnabled();
      await user.click(screen.getByRole('button', { name: 'Retry' }));
      expect(await screen.findByText('0', { exact: true })).toBeVisible();
    });
  });

  describe('quick action cards', () => {
    it('navigates to QR page from the primary action', async () => {
      (globalApiClient.get as ReturnType<typeof vi.fn>).mockImplementation(
        async (path: string) => {
          if (path === '/members/me') {
            return {
              data: {
                id: 'u1',
                name: 'Jane',
                email: 'jane@example.com',
                countryCode: 'MY',
                marketCode: 'SG',
                kycStatus: 'approved',
                createdAt: '2024-01-01T00:00:00Z',
              },
              requestId: 'req-1',
            };
          }
          throw new ApiError(404, { message: 'Not found' });
        },
      );

      renderHomePage(client);

      await waitFor(() => {
        expect(screen.getByText('Show my QR')).toBeInTheDocument();
      });

      await user.click(screen.getByRole('button', { name: 'Show my QR' }));

      await waitFor(() => {
        expect(screen.getByText('QR page')).toBeInTheDocument();
      });
    });

    it('navigates to KYC page on KYC Status click', async () => {
      (globalApiClient.get as ReturnType<typeof vi.fn>).mockImplementation(
        async (path: string) => {
          if (path === '/members/me') {
            return {
              data: {
                id: 'u1',
                name: 'Jane',
                email: 'jane@example.com',
                countryCode: 'MY',
                marketCode: 'SG',
                kycStatus: 'not_started',
                createdAt: '2024-01-01T00:00:00Z',
              },
              requestId: 'req-1',
            };
          }
          throw new ApiError(404, { message: 'Not found' });
        },
      );

      renderHomePage(client);

      await waitFor(() => {
        expect(screen.getByText('KYC Status')).toBeInTheDocument();
      });

      await user.click(screen.getByText('KYC Status'));

      await waitFor(() => {
        expect(screen.getByText('KYC page')).toBeInTheDocument();
      });
    });
  });

  describe('error handling', () => {
    it('shows retry on network error', async () => {
      (globalApiClient.get as ReturnType<typeof vi.fn>).mockRejectedValue(
        new ApiError(0, { message: 'Network failure' }),
      );

      renderHomePage(client);

      await waitFor(() => {
        const alert = screen.getByRole('alert');
        expect(alert.textContent).toContain('Something went wrong');
      });
    });
  });
});
