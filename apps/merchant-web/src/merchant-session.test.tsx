// @vitest-environment jsdom
import { ApiError, type MerchantStoreDto } from '@ipoint/api-client';
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MerchantApp } from './merchant-app';

const mocks = vi.hoisted(() => {
  const api = {
    tokens: undefined as object | undefined,
    onSessionExpired: null as ((code?: string) => void) | null,
    request: vi.fn(),
    get: vi.fn(),
    login: vi.fn(),
    logout: vi.fn(),
    restoreSession: vi.fn(),
    // Same order as the real client: forget first, then tell the page.
    clearSession: vi.fn((code?: string) => {
      api.tokens = undefined;
      api.onSessionExpired?.(code);
    }),
  };
  return { api, list: vi.fn(), stores: vi.fn(), markets: vi.fn() };
});
vi.mock('./api/client', () => ({
  api: mocks.api,
  merchantStoreDetailsApi: {
    getStoreDetails: () => new Promise(() => undefined),
  },
  merchantStoresApi: {
    listStores: mocks.stores,
    listRegistrationMarkets: mocks.markets,
  },
  merchantTransactionApi: { list: mocks.list },
}));
const { api } = mocks;

const contextKey = 'ipoint.merchant.context';
const accountKey = 'ipoint.merchant.account';
const pageKey = 'ipoint.merchant.page';
const store = { branchId: 'branch-1', marketId: 'market-1' };
const listed = (
  id: number,
  name: string,
  access: 'full' | 'sales' = 'full',
): MerchantStoreDto => ({
  branch_id: `branch-${id}`,
  market_id: `market-${id}`,
  name,
  merchant_id: `M-${id}`,
  market_name: 'Malaysia',
  status: 'ACTIVE',
  access,
});
const kopitiam = listed(1, 'Kopitiam Main');
const bakery = listed(2, 'Bakery');
const heading = (name: string | RegExp) =>
  screen.findByRole('heading', { name });

/** Login comes first on the desktop page, before password reset. */
const loginEmail = async () =>
  (await screen.findAllByLabelText('Login email'))[0]!;

function restore(result: 'restored' | 'signed-out' | 'unavailable') {
  api.restoreSession.mockImplementation(() => {
    api.tokens = result === 'restored' ? {} : undefined;
    return Promise.resolve(result);
  });
}

async function login() {
  const user = userEvent.setup();
  await user.type(await loginEmail(), 'owner@example.test');
  await user.type(screen.getAllByLabelText('Password')[0]!, 'test-only-value');
  await user.click(screen.getByRole('button', { name: 'Login' }));
}

function save(context = store, page?: string) {
  localStorage.setItem(contextKey, JSON.stringify(context));
  if (page) sessionStorage.setItem(pageKey, page);
}

describe('staying signed in', () => {
  const user = userEvent.setup();

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    api.tokens = undefined;
    api.request.mockImplementation((path: string) =>
      Promise.resolve(
        path.endsWith('/profile')
          ? { display_name: 'Kopitiam Main' }
          : path.endsWith('/listing')
            ? { visible_to_members: true, reasons: [] }
            : { items: [], submissions: [], reviews: [] },
      ),
    );
    mocks.list.mockResolvedValue({ items: [], nextCursor: null });
    mocks.stores.mockResolvedValue([kopitiam]);
    mocks.markets.mockResolvedValue([
      { id: 'market-1', code: 'MY', name: 'Malaysia' },
    ]);
    api.login.mockImplementation(() => {
      api.tokens = {};
      return Promise.resolve({ accountId: 'account-1' });
    });
    api.logout.mockImplementation(() => {
      api.tokens = undefined;
      return Promise.resolve(true);
    });
  });

  it('shows neither the sign-in page nor store data until the answer is there', async () => {
    let answer: (value: string) => void = () => undefined;
    api.restoreSession.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    save();
    render(<MerchantApp />);
    expect(
      screen.getByLabelText('Loading merchant workspace'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Login' })).toBeNull();
    expect(screen.queryByRole('navigation')).toBeNull();
    await act(async () => {
      api.tokens = {};
      answer('restored');
      await Promise.resolve();
    });
    expect(await heading('Kopitiam Main')).toBeInTheDocument();
  });

  it('returns to the same store and page', async () => {
    restore('restored');
    save(store, 'transactions');
    render(<MerchantApp />);
    expect(await heading('Transactions')).toBeInTheDocument();
    expect(mocks.list).toHaveBeenCalledWith({
      limit: 20,
      branchId: 'branch-1',
    });
  });

  it('shows the sign-in page without calling it expired', async () => {
    restore('signed-out');
    save(store, 'transactions');
    render(<MerchantApp />);
    expect(await loginEmail()).toBeInTheDocument();
    expect(screen.queryByText(/expired/i)).toBeNull();
    expect(mocks.stores).not.toHaveBeenCalled();
    expect(screen.queryByLabelText(/Branch ID|Market ID/)).toBeNull();
  });

  it('offers a retry when the server cannot be reached', async () => {
    restore('unavailable');
    save();
    render(<MerchantApp />);
    expect(await heading('iPoint cannot be reached')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Login' })).toBeNull();
    restore('restored');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await heading('Kopitiam Main')).toBeInTheDocument();
  });

  it('tries again by itself when the connection returns', async () => {
    restore('unavailable');
    save();
    render(<MerchantApp />);
    await heading('iPoint cannot be reached');
    restore('restored');
    act(() => void window.dispatchEvent(new Event('online')));
    expect(await heading('Kopitiam Main')).toBeInTheDocument();
  });

  describe('sales staff', () => {
    const menu = (name: string) =>
      within(screen.getByLabelText(name))
        .getAllByRole('link', { hidden: true })
        .map((link) => link.textContent);

    beforeEach(() => {
      mocks.stores.mockResolvedValue([listed(1, 'Kopitiam Main', 'sales')]);
    });

    it('start on Transactions after sign-in and see only pages they can open', async () => {
      restore('signed-out');
      render(<MerchantApp />);
      await login();
      expect(await heading('Transactions')).toBeInTheDocument();
      expect(screen.queryByText('Permission denied')).toBeNull();
      expect(menu('Merchant navigation')).toEqual(['Access', 'Transactions']);
      expect(menu('Merchant mobile navigation')).toEqual([
        'Transaction',
        'More',
      ]);
      // No owner page was tried.
      expect(api.request).not.toHaveBeenCalled();
    });

    it.each(['overview', 'mcp'])(
      'open Transactions when the last page was %s',
      async (page) => {
        restore('restored');
        save(store, page);
        render(<MerchantApp />);
        expect(await heading('Transactions')).toBeInTheDocument();
      },
    );

    it('find only account access under More', async () => {
      restore('restored');
      save();
      render(<MerchantApp />);
      await heading('Transactions');
      await user.click(screen.getByText('More'));
      await heading('More');
      expect(
        within(screen.getByRole('main'))
          .getAllByRole('button')
          .map((button) => button.textContent),
      ).toEqual(['Account Access']);
    });
  });

  it('keeps the store when the list gets no answer', async () => {
    restore('restored');
    mocks.stores.mockRejectedValue(new ApiError(503, {}));
    save();
    render(<MerchantApp />);
    expect(await heading('iPoint cannot be reached')).toBeInTheDocument();
    expect(localStorage.getItem(contextKey)).not.toBeNull();
  });

  it('prefers the store of this tab over the one used last elsewhere', async () => {
    restore('restored');
    mocks.stores.mockResolvedValue([bakery, kopitiam]);
    save({ branchId: 'branch-2', marketId: 'market-2' }, 'transactions');
    sessionStorage.setItem(contextKey, JSON.stringify(store));
    render(<MerchantApp />);
    await heading('Transactions');
    expect(
      screen.getByRole('button', { name: /Store: Kopitiam Main/ }),
    ).toBeInTheDocument();
  });

  describe('finding the store', () => {
    const remembered = () =>
      JSON.parse(localStorage.getItem(contextKey) ?? 'null') as unknown;

    beforeEach(() => restore('signed-out'));

    it('opens the only store and asks for email and password alone', async () => {
      render(<MerchantApp />);
      await login();
      expect(await heading('Kopitiam Main')).toBeInTheDocument();
      expect(remembered()).toEqual(store);
      // One store: its name is shown, with nothing to change.
      expect(screen.queryByRole('button', { name: /Change store/ })).toBeNull();
      expect(screen.getByTitle('Kopitiam Main')).toBeInTheDocument();
    });

    it('lets the user choose, opens that one next time and changes it later', async () => {
      mocks.stores.mockResolvedValue([bakery, kopitiam]);
      render(<MerchantApp />);
      await login();
      expect(await heading('Choose a store')).toBeInTheDocument();
      expect(api.request).not.toHaveBeenCalled();
      expect(remembered()).toBeNull();
      await user.click(screen.getByRole('button', { name: /^Bakery/ }));
      await screen.findByText('MCP available');
      expect(remembered()).toEqual({
        branchId: 'branch-2',
        marketId: 'market-2',
      });
      cleanup();

      restore('restored');
      render(<MerchantApp />);
      await user.click(
        await screen.findByRole('button', { name: /Store: Bakery/ }),
      );
      expect(await heading('Choose a store')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /^Bakery/ })).toHaveAttribute(
        'aria-current',
        'true',
      );
      await user.click(screen.getByRole('button', { name: /^Kopitiam Main/ }));
      expect(
        await screen.findByRole('button', { name: /Store: Kopitiam Main/ }),
      ).toBeInTheDocument();
      expect(remembered()).toEqual(store);
      expect(screen.queryByText('Bakery')).toBeNull();
    });

    it('starts an open page again for the other store', async () => {
      mocks.stores.mockResolvedValue([bakery, kopitiam]);
      save(store, 'profile');
      restore('restored');
      render(<MerchantApp />);
      const name = await screen.findByLabelText('Display name');
      await user.clear(name);
      await user.type(name, 'Typed for the first store');
      await user.click(screen.getByRole('button', { name: /Change store/ }));
      await user.click(await screen.findByRole('button', { name: /^Bakery/ }));
      await screen.findByText('MCP available');
      await user.click(
        within(screen.getByLabelText('Merchant navigation')).getByText(
          'Profile',
        ),
      );
      expect(await screen.findByLabelText('Display name')).toHaveValue(
        'Kopitiam Main',
      );
      expect(api.request).toHaveBeenLastCalledWith(
        '/merchant/branches/branch-2/profile',
        { marketId: 'market-2' },
      );
    });

    it('offers Change store under More only when there are several', async () => {
      restore('restored');
      save(store, 'more');
      render(<MerchantApp />);
      await heading('More');
      expect(screen.queryByRole('button', { name: 'Change store' })).toBeNull();
      cleanup();
      mocks.stores.mockResolvedValue([bakery, kopitiam]);
      render(<MerchantApp />);
      await user.click(
        await screen.findByRole('button', { name: 'Change store' }),
      );
      expect(await heading('Choose a store')).toBeInTheDocument();
    });

    it('marks a store that is not active and a sale without a result', async () => {
      mocks.stores.mockResolvedValue([
        { ...bakery, status: 'SUSPENDED' },
        listed(1, 'Kopitiam Main', 'sales'),
      ]);
      render(<MerchantApp />);
      await login();
      expect(
        await screen.findByRole('button', { name: /^Bakery.*Suspended/ }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: /^Kopitiam Main.*Sales only/ }),
      ).toBeInTheDocument();
    });

    it('explains an account without a store and has nothing to fill in', async () => {
      mocks.stores.mockResolvedValue([]);
      render(<MerchantApp />);
      await login();
      expect(await heading('This account has no store')).toBeInTheDocument();
      expect(screen.queryByRole('textbox')).toBeNull();
      expect(screen.queryByLabelText('Merchant mobile navigation')).toBeNull();
      mocks.stores.mockResolvedValue([kopitiam]);
      await user.click(screen.getByRole('button', { name: 'Check again' }));
      expect(await heading('Kopitiam Main')).toBeInTheDocument();
    });

    it('does not call a failed read an account without a store', async () => {
      mocks.stores.mockRejectedValueOnce(new ApiError(503, {}));
      render(<MerchantApp />);
      await login();
      expect(
        await heading('Your stores could not be loaded'),
      ).toBeInTheDocument();
      expect(screen.queryByText('This account has no store')).toBeNull();
      await user.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await heading('Kopitiam Main')).toBeInTheDocument();
      expect(api.login).toHaveBeenCalledTimes(1);
    });

    it('never opens or names the store of the account before', async () => {
      save();
      mocks.stores.mockResolvedValue([bakery, listed(3, 'Third')]);
      render(<MerchantApp />);
      await login();
      expect(await heading('Choose a store')).toBeInTheDocument();
      expect(screen.queryByText('Kopitiam Main')).toBeNull();
      expect(api.request).not.toHaveBeenCalled();
    });

    it('drops the list of an account that signed out before it arrived', async () => {
      let answer: (value: MerchantStoreDto[]) => void = () => undefined;
      mocks.stores.mockReturnValue(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
      render(<MerchantApp />);
      await login();
      await waitFor(() => expect(mocks.stores).toHaveBeenCalled());
      act(() => api.clearSession('SESSION_REVOKED'));
      await act(async () => {
        answer([kopitiam]);
        await Promise.resolve();
      });
      expect(screen.queryByText('Kopitiam Main')).toBeNull();
      expect(remembered()).toBeNull();
    });

    it('leaves a store that was taken away while it was open', async () => {
      restore('restored');
      save(store, 'more');
      mocks.stores.mockResolvedValueOnce([bakery, kopitiam]);
      render(<MerchantApp />);
      mocks.stores.mockResolvedValue([bakery, listed(3, 'Third')]);
      await user.click(
        await screen.findByRole('button', { name: 'Change store' }),
      );
      expect(
        await screen.findByRole('button', { name: /^Third/ }),
      ).toBeInTheDocument();
      expect(screen.queryByText('Kopitiam Main')).toBeNull();
    });
  });

  describe('registration', () => {
    const market = () => screen.getByLabelText('Market');
    const singapore = { id: 'market-9', code: 'SG', name: 'Singapore' };

    async function fillIn() {
      const form = screen
        .getByRole('button', { name: 'Issue email OTP' })
        .closest('form')!;
      const field = within(form);
      await user.type(field.getByLabelText('Email'), 'new@example.test');
      await user.type(field.getByLabelText('Password'), 'test-only-value');
      await user.type(
        field.getByLabelText('Business display name'),
        'New Store',
      );
    }

    beforeEach(() => {
      restore('signed-out');
      api.request.mockImplementation((path: string) =>
        Promise.resolve(
          path.includes('otp') && path.endsWith('/verify')
            ? {}
            : path.includes('otp')
              ? { otp_id: 'otp-1', code: '' }
              : path === '/merchant/register'
                ? { branch_id: 'branch-2' }
                : { display_name: 'New Store' },
        ),
      );
    });

    it('fills in the only market and opens the new store', async () => {
      // The account already had a store, and this device remembers it.
      save();
      mocks.stores.mockResolvedValue([bakery, kopitiam]);
      render(<MerchantApp />);
      await waitFor(() => expect(market()).toHaveValue('market-1'));
      await fillIn();
      await user.click(screen.getByRole('button', { name: 'Issue email OTP' }));
      await user.type(await screen.findByLabelText('OTP code'), '123456');
      await user.click(
        await screen.findByRole('button', { name: 'Verify OTP and register' }),
      );
      expect(await heading('Profile and media')).toBeInTheDocument();
      const sent = api.request.mock.calls.find(
        ([path]) => path === '/merchant/register',
      )![1] as { body: { market_id: string } };
      expect(sent.body.market_id).toBe('market-1');
      expect(
        screen.getByRole('button', { name: /Store: Bakery/ }),
      ).toBeInTheDocument();
    });

    it('asks which market when there are several', async () => {
      mocks.markets.mockResolvedValue([
        { id: 'market-1', code: 'MY', name: 'Malaysia' },
        singapore,
      ]);
      render(<MerchantApp />);
      await screen.findByRole('option', { name: 'Singapore' });
      expect(market()).toHaveValue('');
      expect(market()).toBeRequired();
      await user.selectOptions(market(), 'Singapore');
      expect(market()).toHaveValue('market-9');
    });

    it('can load the markets again', async () => {
      mocks.markets.mockRejectedValueOnce(new ApiError(503, {}));
      render(<MerchantApp />);
      await user.click(
        await screen.findByRole('button', { name: 'Load markets again' }),
      );
      await waitFor(() => expect(market()).toHaveValue('market-1'));
    });
  });

  it('signs out on the server and leaves nothing on the screen', async () => {
    restore('restored');
    save();
    localStorage.setItem(accountKey, 'account-1');
    render(<MerchantApp />);
    await heading('Kopitiam Main');
    await user.click(screen.getByText('Access'));
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(api.logout).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Signed out')).toBeInTheDocument();
    expect(localStorage.getItem(accountKey)).toBeNull();
    expect(sessionStorage.getItem(pageKey)).toBeNull();
    await user.click(screen.getByText('Overview'));
    expect(screen.queryByText('Kopitiam Main')).toBeNull();
    expect(await heading('Sign in required')).toBeInTheDocument();
  });

  it('says when the sign-out could not reach the server', async () => {
    restore('restored');
    save();
    api.logout.mockImplementation(() => {
      api.tokens = undefined;
      return Promise.resolve(false);
    });
    render(<MerchantApp />);
    await heading('Kopitiam Main');
    await user.click(screen.getByText('Access'));
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(
      await screen.findByText('Signed out on this device'),
    ).toBeInTheDocument();
  });

  it.each([
    [null, 'Signed out'],
    ['account-2', 'Another account signed in'],
  ])(
    'clears this tab when another tab changes the account to %s',
    async (newValue, title) => {
      restore('restored');
      save();
      render(<MerchantApp />);
      await heading('Kopitiam Main');
      act(
        () =>
          void window.dispatchEvent(
            new StorageEvent('storage', {
              key: accountKey,
              oldValue: 'account-1',
              newValue,
            }),
          ),
      );
      expect(await screen.findByText(title)).toBeInTheDocument();
      expect(screen.queryByText('Kopitiam Main')).toBeNull();
      expect(await loginEmail()).toBeInTheDocument();
    },
  );

  it.each([
    ['SESSION_ACCOUNT_CHANGED', 'Another account signed in'],
    ['SESSION_REVOKED', 'Session expired'],
  ])('returns to sign-in after %s', async (code, title) => {
    restore('restored');
    save();
    render(<MerchantApp />);
    await heading('Kopitiam Main');
    act(() => api.clearSession(code));
    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(screen.queryByText('Kopitiam Main')).toBeNull();
  });

  it('stores no credential', async () => {
    restore('signed-out');
    api.login.mockImplementation(() => {
      api.tokens = {};
      return Promise.resolve({
        accountId: 'account-1',
        accessToken: 'secret-access',
      });
    });
    render(<MerchantApp />);
    await login();
    await heading('Kopitiam Main');
    const kept = [localStorage, sessionStorage]
      .flatMap((storage) =>
        Array.from({ length: storage.length }, (_, index) =>
          storage.getItem(storage.key(index)!),
        ),
      )
      .join();
    expect(kept).toContain('branch-1');
    expect(kept).not.toMatch(/secret-access|test-only-value|owner@/);
    await waitFor(() => expect(api.login).toHaveBeenCalledTimes(1));
    cleanup();
  });
});
