// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MerchantApp } from './merchant-app';
import { loadedBuild } from '@ipoint/ui/loaded-build';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  detail: vi.fn(),
  preview: vi.fn(),
  confirm: vi.fn(),
  stores: vi.fn(),
  api: {
    tokens: {
      accessToken: 'test-token',
      accessExpiresAt: '2099-01-01T00:00:00.000Z',
      refreshExpiresAt: '2099-01-01T00:00:00.000Z',
    },
    request: vi.fn(),
    get: vi.fn(),
    login: vi.fn(),
    clearSession: vi.fn(),
    restoreSession: vi.fn(),
    logout: vi.fn(),
    onSessionExpired: null as ((code?: string) => void) | null,
  },
}));

vi.mock('./api/client', () => ({
  api: mocks.api,
  merchantStoreDetailsApi: {
    getStoreDetails: () => new Promise(() => undefined),
  },
  merchantStoresApi: {
    listStores: mocks.stores,
    listRegistrationMarkets: () => new Promise(() => undefined),
  },
  merchantTransactionApi: {
    list: mocks.list,
    detail: mocks.detail,
    preview: mocks.preview,
    confirm: mocks.confirm,
  },
}));

const listMock = mocks.list as ReturnType<typeof vi.fn>;
const requestMock = mocks.api.request as ReturnType<typeof vi.fn>;

function createStorageMock() {
  let storage: Record<string, string> = {};
  return {
    getItem: (key: string) => storage[key] ?? null,
    setItem: (key: string, value: string) => {
      storage[key] = value;
    },
    removeItem: (key: string) => {
      delete storage[key];
    },
    clear: () => {
      storage = {};
    },
    length: 0,
    key: () => null,
  };
}

describe('MerchantApp navigation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    mocks.api.restoreSession.mockResolvedValue('restored');
    const storage = createStorageMock();
    vi.stubGlobal('localStorage', storage);
    storage.setItem(
      'ipoint.merchant.context',
      JSON.stringify({ branchId: 'branch-1', marketId: 'market-1' }),
    );
    mocks.stores.mockResolvedValue([
      {
        branch_id: 'branch-1',
        market_id: 'market-1',
        name: 'Branch 1',
        merchant_id: 'M1',
        market_name: 'Malaysia',
        status: 'ACTIVE',
        access: 'full',
      },
    ]);
    listMock.mockResolvedValue({ items: [], nextCursor: null });
    // Overview is the default page; give it minimal live data so the
    // default render does not crash.
    requestMock.mockImplementation((path: string) => {
      if (path.endsWith('/profile')) {
        return Promise.resolve({ display_name: 'Branch 1' });
      }
      if (path.endsWith('/application')) {
        return Promise.resolve({
          status: 'APPROVED',
          application_id: 'internal-application-id',
          submissions: [],
          reviews: [],
        });
      }
      if (path.endsWith('/kyc')) {
        return Promise.resolve({ current: null, previous: null });
      }
      if (path.endsWith('/packages')) {
        return Promise.resolve({ items: [] });
      }
      if (path.endsWith('/listing')) {
        return Promise.resolve({
          is_listed: true,
          visible_to_members: true,
          can_be_listed: false,
          reasons: [],
        });
      }
      return Promise.resolve({ available_balance: '0' });
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('preserves desktop navigation and arranges the five merchant mobile tabs', async () => {
    render(<MerchantApp />);
    await screen.findByText('MCP available');
    const side = await screen.findByRole('navigation', {
      name: 'Merchant navigation',
    });
    expect(within(side).getByText('Transactions')).toBeInTheDocument();
    const bottom = screen.getByLabelText('Merchant mobile navigation');
    expect(
      within(bottom)
        .getAllByRole('link', { hidden: true })
        .map((tab) => tab.textContent),
    ).toEqual(['Home', 'Transaction', 'Wallet', 'Ads', 'More']);
  });

  it('shows MCP without the zeros at the end and keeps the exact value', async () => {
    const answer = requestMock.getMockImplementation() as (
      path: string,
    ) => Promise<unknown>;
    requestMock.mockImplementation((path: string) => {
      if (path.endsWith('/mcp'))
        return Promise.resolve({
          available_balance: '5000.0000000000',
          total_balance: '5000.1234567891',
          status: 'ACTIVE',
        });
      if (path.endsWith('/mcp/ledger'))
        return Promise.resolve({
          items: [
            {
              id: '1',
              sequence: '1',
              direction: 'DEBIT',
              amount: '10.5000000000',
            },
          ],
        });
      return answer(path);
    });
    mocks.api.get.mockResolvedValue({ data: { destination: null, items: [] } });
    const user = userEvent.setup();
    render(<MerchantApp />);
    expect(
      await screen.findByRole('heading', { name: '5000' }),
    ).toBeInTheDocument();
    const page = screen.getByRole('main');
    expect(page).toHaveTextContent('5000.1234567891');
    expect(page).not.toHaveTextContent('5000.0000000000');

    await user.click(
      within(screen.getByLabelText('Merchant navigation')).getByText('MCP'),
    );
    expect(
      await screen.findByRole('heading', { name: '5000.1234567891' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '10.5' })).toBeInTheDocument();
    expect(page).not.toHaveTextContent('0000');
  });

  it('keeps the overview and scanning when only the listing check fails', async () => {
    const answer = requestMock.getMockImplementation() as (
      path: string,
    ) => Promise<unknown>;
    requestMock.mockImplementation((path: string) =>
      path.endsWith('/listing')
        ? Promise.reject(new TypeError('Failed to fetch'))
        : answer(path),
    );
    render(<MerchantApp />);
    expect(
      await screen.findByText(
        'We could not check whether members can find your store.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('MCP available')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Scan Member QR' }),
    ).toBeEnabled();
  });

  it('labels Access with the loaded merchant artifact', async () => {
    const user = userEvent.setup();
    render(<MerchantApp />);
    const nav = await screen.findByRole('navigation', {
      name: 'Merchant navigation',
    });
    await user.click(within(nav).getByText('Access'));
    expect(loadedBuild.buildId).toBe('merchant-dev');
    expect(
      screen.getByText(
        `Version ${loadedBuild.version} · Build ${loadedBuild.buildId}`,
      ),
    ).toBeVisible();
  });

  it('navigates to the Transactions page and loads history', async () => {
    const user = userEvent.setup();
    render(<MerchantApp />);
    const side = await screen.findByRole('navigation', {
      name: 'Merchant navigation',
    });
    await user.click(within(side).getByText('Transactions'));
    expect(await screen.findByText('No transactions yet')).toBeInTheDocument();
    expect(listMock).toHaveBeenCalledWith({
      limit: 20,
      branchId: 'branch-1',
    });
  });

  it('shows an approved application separately from unsubmitted KYC without raw data', async () => {
    const user = userEvent.setup();
    render(<MerchantApp />);
    await user.click(
      within(
        await screen.findByRole('navigation', {
          name: 'Merchant navigation',
        }),
      ).getByText('Verification'),
    );
    expect(
      await screen.findByRole('heading', { name: 'Application · Approved' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'KYC · Not submitted' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Real document upload is unavailable. Use test information only.',
      ),
    ).toBeVisible();
    expect(
      screen.queryByText(/internal-application-id|"previous": null/),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText('Open test KYC form').closest('details'),
    ).not.toHaveAttribute('open');
  });
});
