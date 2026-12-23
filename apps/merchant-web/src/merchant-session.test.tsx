// @vitest-environment jsdom
import { ApiError } from '@ipoint/api-client';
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
  return { api, list: vi.fn() };
});
vi.mock('./api/client', () => ({
  api: mocks.api,
  merchantStoreDetailsApi: {
    getStoreDetails: () => new Promise(() => undefined),
  },
  merchantTransactionApi: { list: mocks.list },
}));
const { api } = mocks;

const contextKey = 'ipoint.merchant.context';
const accountKey = 'ipoint.merchant.account';
const pageKey = 'ipoint.merchant.page';
const store = { branchId: 'branch-1', marketId: 'market-1' };
const denied = (code: string) => new ApiError(403, { code });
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
    expect(api.request).toHaveBeenCalledWith(
      '/merchant/branches/branch-1/profile',
      { marketId: 'market-1' },
    );
  });

  it('shows the sign-in page without calling it expired', async () => {
    restore('signed-out');
    save(store, 'transactions');
    render(<MerchantApp />);
    expect(await loginEmail()).toBeInTheDocument();
    expect(screen.queryByText(/expired/i)).toBeNull();
    expect(api.request).not.toHaveBeenCalled();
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

  it.each(['MERCHANT_MARKET_MISMATCH', 'MERCHANT_OWNERSHIP_DENIED'])(
    'does not reuse a store the account cannot open (%s)',
    async (code) => {
      restore('restored');
      api.request.mockRejectedValue(denied(code));
      mocks.list.mockRejectedValue(
        denied('TRANSACTION_MERCHANT_ACCESS_DENIED'),
      );
      save();
      render(<MerchantApp />);
      expect(await heading('Select branch context')).toBeInTheDocument();
      expect(
        screen.getByText(/This account cannot open that store/),
      ).toBeInTheDocument();
      expect(localStorage.getItem(contextKey)).toBeNull();
    },
  );

  it('lets a cashier back in who may only work with sales', async () => {
    restore('restored');
    api.request.mockRejectedValue(denied('MERCHANT_OWNERSHIP_DENIED'));
    save(store, 'transactions');
    render(<MerchantApp />);
    expect(await heading('Transactions')).toBeInTheDocument();
  });

  describe('sales staff', () => {
    const menu = (name: string) =>
      within(screen.getByLabelText(name))
        .getAllByRole('link', { hidden: true })
        .map((link) => link.textContent);

    beforeEach(() => {
      api.request.mockRejectedValue(denied('MERCHANT_OWNERSHIP_DENIED'));
    });

    it('start on Transactions after sign-in and see only pages they can open', async () => {
      restore('signed-out');
      save();
      api.login.mockImplementation(() => {
        api.tokens = {};
        return Promise.resolve({ accountId: 'cashier-1' });
      });
      render(<MerchantApp />);
      await user.type(await loginEmail(), 'cashier@example.test');
      await user.type(
        screen.getAllByLabelText('Password')[0]!,
        'test-only-value',
      );
      await user.click(screen.getByRole('button', { name: 'Login' }));
      expect(await heading('Transactions')).toBeInTheDocument();
      expect(screen.queryByText('Permission denied')).toBeNull();
      expect(menu('Merchant navigation')).toEqual(['Access', 'Transactions']);
      expect(menu('Merchant mobile navigation')).toEqual([
        'Transaction',
        'More',
      ]);
      // Only the access check asked for the profile; no other page was tried.
      expect(api.request).toHaveBeenCalledTimes(1);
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

  it('keeps the store when the check gets no answer', async () => {
    restore('restored');
    api.request.mockRejectedValue(new ApiError(503, {}));
    save();
    render(<MerchantApp />);
    expect(await heading('iPoint cannot be reached')).toBeInTheDocument();
    expect(localStorage.getItem(contextKey)).not.toBeNull();
  });

  it('prefers the store of this tab over the one used last elsewhere', async () => {
    restore('restored');
    save({ branchId: 'branch-2', marketId: 'market-1' }, 'transactions');
    sessionStorage.setItem(contextKey, JSON.stringify(store));
    render(<MerchantApp />);
    await heading('Transactions');
    expect(api.request.mock.calls[0]?.[0]).toContain('branch-1');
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

  it('checks the store with the server when another account signs in', async () => {
    restore('signed-out');
    save();
    api.login.mockImplementation(() => {
      api.tokens = {};
      return Promise.resolve({ accountId: 'account-2' });
    });
    api.request.mockRejectedValue(denied('MERCHANT_OWNERSHIP_DENIED'));
    mocks.list.mockRejectedValue(denied('TRANSACTION_MERCHANT_ACCESS_DENIED'));
    render(<MerchantApp />);
    await user.type(await loginEmail(), 'other@example.test');
    await user.type(
      screen.getAllByLabelText('Password')[0]!,
      'test-only-value',
    );
    // The store of the last sign-in is still filled in.
    await user.click(screen.getByRole('button', { name: 'Login' }));
    expect(await heading('Select branch context')).toBeInTheDocument();
    expect(localStorage.getItem(accountKey)).toBe('account-2');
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
    await user.type(await loginEmail(), 'owner@example.test');
    await user.type(
      screen.getAllByLabelText('Password')[0]!,
      'test-only-value',
    );
    await user.type(screen.getByLabelText('Branch ID'), 'branch-1');
    await user.type(screen.getAllByLabelText('Market ID')[0]!, 'market-1');
    await user.click(screen.getByRole('button', { name: 'Login' }));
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
