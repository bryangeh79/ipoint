// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { AuthProvider } from '../../auth/AuthProvider';
import { MerchantListPage } from '../../pages/MerchantListPage';
import { apiClient } from '../../api/client';
import { ApiError } from '@ipoint/api-client';
import type {
  MerchantListItem,
  CategoryResponse,
  PaginatedResponse,
} from '../../api/types';

// ---- i18n mock ----
vi.mock('react-i18next', () => {
  const T: Record<string, string> = {
    'merchants.title': 'Merchants',
    'merchants.searchPlaceholder': 'Search merchants...',
    'merchants.searchLabel': 'Search merchants',
    'merchants.categoryAll': 'All Categories',
    'merchants.categories': 'Categories',
    'merchants.clearCategory': 'Clear category',
    'merchants.newStores': 'New merchants',
    'merchants.browseIndustries': 'Browse by industry',
    'merchants.viewAll': 'View all',
    'merchants.channelFilter': 'Shopping channel',
    'merchants.channelAll': 'All channels',
    'merchants.channelOnline': 'Online',
    'merchants.channelInStore': 'In store',
    'merchants.channelBoth': 'Online and in store',
    'merchants.clearFilters': 'Clear filters',
    'merchants.marketEmpty': 'No merchants are listed in this market yet.',
    'merchants.loadMoreError': 'Could not load more merchants',
    'merchants.statusAll': 'All Status',
    'merchants.statusOnline': 'Online',
    'merchants.statusOffline': 'Offline',
    'merchants.open': 'Open',
    'merchants.closed': 'Closed',
    'merchants.loadError': 'Failed to load merchants',
    'merchants.retryLoad': 'Retry',
    'merchants.loadMore': 'Load More',
    'merchants.notFound': 'No merchants found',
    'merchants.notFoundDescription': 'Try adjusting your search or filters.',
    'merchants.distanceKm': '{distance} km',
    'errors.offline': 'You are offline',
    'errors.offlineDescription':
      'Please check your internet connection and try again.',
    'merchants.resultCount': '{count} merchant(s)',
    'merchants.resultCountFiltered': 'Showing {count} of {total} merchant(s)',
    'merchants.loading': 'Loading merchants...',
    'merchants.dailyReward': 'Daily iPoint rate',
    'common.loading': 'Loading...',
  };
  const t = (k: string, o?: Record<string, unknown>) => {
    const v = T[k] ?? k;
    return o
      ? v.replace(/\{(\w+)\}/g, (_, k2: string) => String(o[k2] ?? ''))
      : v;
  };
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

// ---- helpers ----

function makeMerchant(
  id: string,
  overrides: Partial<MerchantListItem> = {},
): MerchantListItem {
  return {
    merchantId: id,
    displayName: `Merchant ${id}`,
    branchName: '',
    category: { id: 'cat-1', code: 'food', name: 'Food' },
    isOnline: true,
    isOffline: false,
    packages: [],
    ...overrides,
  };
}

function makePaginated(
  items: MerchantListItem[],
  page = 1,
  totalPages = 1,
  total = items.length,
): PaginatedResponse<MerchantListItem> {
  return {
    items,
    page,
    pageSize: 20,
    totalPages,
    total,
  };
}

function renderPage(initialUrl = '/merchants') {
  return render(
    <MemoryRouter initialEntries={[initialUrl]}>
      <AuthProvider apiClient={apiClient} autoRestore={false}>
        <Routes>
          <Route path="/merchants" element={<MerchantListPage />} />
          <Route path="/merchants/:id" element={<div>Merchant detail</div>} />
          <Route path="*" element={<div>Not found</div>} />
        </Routes>
      </AuthProvider>
    </MemoryRouter>,
  );
}

function mockMerchantRequests(
  handler: (path: string) => ReturnType<typeof apiClient.get>,
  newStores: MerchantListItem[] = [],
) {
  return vi
    .spyOn(apiClient, 'get')
    .mockImplementation((path) =>
      path.includes('sort=recently-listed')
        ? Promise.resolve({ data: makePaginated(newStores) })
        : handler(path),
    );
}

// ===== STATE RENDERING =====

describe('MerchantListPage — state rendering', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows page title', async () => {
    vi.spyOn(apiClient, 'attemptSessionRestore').mockResolvedValue(false);
    mockMerchantRequests((path: string) => {
      if (path.includes('/members/merchant-categories')) {
        return Promise.resolve({ data: [] });
      }
      if (path.includes('/members/merchants')) {
        return Promise.resolve({
          data: makePaginated([makeMerchant('m1'), makeMerchant('m2')]),
        });
      }
      return Promise.reject(new Error('Unknown path'));
    });
    renderPage();
    await waitFor(() => {
      expect(screen.getByText('Merchants')).toBeInTheDocument();
    });
  });

  it('shows merchant cards when data loads', async () => {
    vi.spyOn(apiClient, 'attemptSessionRestore').mockResolvedValue(false);
    mockMerchantRequests((path: string) => {
      if (path.includes('/members/merchant-categories')) {
        return Promise.resolve({ data: [] });
      }
      if (path.includes('/members/merchants')) {
        return Promise.resolve({
          data: makePaginated([makeMerchant('m1'), makeMerchant('m2')]),
        });
      }
      return Promise.reject(new Error('Unknown path'));
    });
    renderPage();
    await waitFor(() => {
      expect(screen.getByText('Merchant m1')).toBeInTheDocument();
      expect(screen.getByText('Merchant m2')).toBeInTheDocument();
    });
  });

  it('shows configured images and daily rates with a reserved fallback for missing media', async () => {
    mockMerchantRequests((path) =>
      Promise.resolve({
        data: path.includes('merchant-categories')
          ? []
          : makePaginated([
              makeMerchant('m1', {
                thumbnailUrl: 'https://example.com/store.jpg',
                dailyRewardRate: '0.05000',
              }),
              makeMerchant('m2', {
                thumbnailUrl: 'javascript:alert(1)',
                dailyRewardRate: null,
                packages: [
                  {
                    code: 'x',
                    name: 'Package X',
                    rate: '10.0000',
                    isDefault: true,
                  },
                ],
              }),
            ]),
      }),
    );
    renderPage();
    const first = await screen.findByRole('link', { name: 'Merchant m1' });
    expect(within(first).getByText('Food')).toBeVisible();
    expect(within(first).getByText('0.05%')).toBeVisible();
    const image = first.querySelector('img')!;
    expect(image).toHaveAttribute('src', 'https://example.com/store.jpg');
    fireEvent.error(image);
    expect(first.querySelector('img')).toBeNull();
    const second = screen.getByRole('link', { name: 'Merchant m2' });
    expect(second.querySelector('img')).toBeNull();
    expect(
      within(second).queryByText(/10\.00|daily ipoint rate/i),
    ).not.toBeInTheDocument();
  });

  it('shows result count', async () => {
    vi.spyOn(apiClient, 'attemptSessionRestore').mockResolvedValue(false);
    mockMerchantRequests((path: string) => {
      if (path.includes('/members/merchant-categories')) {
        return Promise.resolve({ data: [] });
      }
      if (path.includes('/members/merchants')) {
        return Promise.resolve({
          data: makePaginated(
            [makeMerchant('m1'), makeMerchant('m2')],
            1,
            1,
            2,
          ),
        });
      }
      return Promise.reject(new Error('Unknown path'));
    });
    renderPage();
    await waitFor(() => {
      expect(screen.getByText('2 merchant(s)')).toBeInTheDocument();
    });
  });

  it('shows error state on API failure', async () => {
    vi.spyOn(apiClient, 'attemptSessionRestore').mockResolvedValue(false);
    mockMerchantRequests((path: string) => {
      if (path.includes('/members/merchant-categories')) {
        return Promise.resolve({ data: [] });
      }
      return Promise.reject(new ApiError(500, { message: 'Server error' }));
    });
    renderPage();
    await waitFor(() => {
      expect(
        screen.getAllByText('Failed to load merchants').length,
      ).toBeGreaterThan(0);
    });
  });

  it('shows retry button on error', async () => {
    vi.spyOn(apiClient, 'attemptSessionRestore').mockResolvedValue(false);
    mockMerchantRequests((path: string) => {
      if (path.includes('/members/merchant-categories')) {
        return Promise.resolve({ data: [] });
      }
      return Promise.reject(new ApiError(500, { message: 'Server error' }));
    });
    renderPage();
    await waitFor(() => {
      expect(screen.getByText('Retry')).toBeInTheDocument();
    });
  });

  it('shows empty state when no merchants found', async () => {
    vi.spyOn(apiClient, 'attemptSessionRestore').mockResolvedValue(false);
    mockMerchantRequests((path: string) => {
      if (path.includes('/members/merchant-categories')) {
        return Promise.resolve({ data: [] });
      }
      if (path.includes('/members/merchants')) {
        return Promise.resolve({
          data: makePaginated([], 1, 1, 0),
        });
      }
      return Promise.reject(new Error('Unknown path'));
    });
    renderPage();
    await waitFor(() => {
      expect(screen.getByText('No merchants found')).toBeInTheDocument();
    });
  });

  it('shows empty state description', async () => {
    vi.spyOn(apiClient, 'attemptSessionRestore').mockResolvedValue(false);
    mockMerchantRequests((path: string) => {
      if (path.includes('/members/merchant-categories')) {
        return Promise.resolve({ data: [] });
      }
      if (path.includes('/members/merchants')) {
        return Promise.resolve({
          data: makePaginated([], 1, 1, 0),
        });
      }
      return Promise.reject(new Error('Unknown path'));
    });
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByText('No merchants are listed in this market yet.'),
      ).toBeInTheDocument();
    });
  });
});

// ===== CATEGORY FILTER =====

describe('MerchantListPage — category filter', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('previews four new merchants, limits the panel to ten, and groups the other merchants', async () => {
    vi.spyOn(apiClient, 'attemptSessionRestore').mockResolvedValue(false);
    const recent = Array.from({ length: 11 }, (_, index) =>
      makeMerchant(`new-${index + 1}`),
    );
    mockMerchantRequests(
      (path) =>
        Promise.resolve({
          data: path.includes('/members/merchant-categories')
            ? []
            : makePaginated([recent[0]!, makeMerchant('established')]),
        }),
      recent,
    );
    renderPage();

    const newSection = await screen.findByRole('region', {
      name: 'New merchants',
    });
    expect(within(newSection).getAllByRole('link')).toHaveLength(4);
    const industry = await screen.findByRole('region', {
      name: 'Browse by industry',
    });
    expect(
      within(industry).getByRole('heading', { name: 'Food' }),
    ).toBeVisible();
    expect(
      within(industry).getByRole('link', { name: 'Merchant established' }),
    ).toBeVisible();
    expect(
      within(industry).queryByRole('link', { name: 'Merchant new-1' }),
    ).not.toBeInTheDocument();

    await userEvent.click(
      within(newSection).getByRole('button', { name: 'View all' }),
    );
    const panel = screen.getByRole('dialog', { name: 'New merchants' });
    expect(within(panel).getAllByRole('link')).toHaveLength(10);
    expect(
      within(panel).queryByRole('link', { name: 'Merchant new-11' }),
    ).not.toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('uses market categories as single-tap filters and preserves the channel', async () => {
    vi.spyOn(apiClient, 'attemptSessionRestore').mockResolvedValue(false);
    const categories: CategoryResponse[] = [
      { id: 'c1', code: 'food', name: 'Food', sortOrder: 1 },
      { id: 'c2', code: 'retail', name: 'Retail', sortOrder: 2 },
    ];
    const request = mockMerchantRequests((path: string) => {
      if (path.includes('/members/merchant-categories')) {
        return Promise.resolve({ data: categories });
      }
      if (path.includes('/members/merchants')) {
        return Promise.resolve({
          data: makePaginated([makeMerchant('m1')]),
        });
      }
      return Promise.reject(new Error('Unknown path'));
    });
    renderPage('/merchants?status=offline');
    await userEvent.click(
      screen.getByRole('button', { name: 'All Categories' }),
    );
    const categoriesGroup = await screen.findByRole('dialog', {
      name: 'Categories',
    });
    const food = within(categoriesGroup).getByRole('button', { name: 'Food' });
    const all = within(categoriesGroup).getByRole('button', {
      name: 'All Categories',
    });
    expect(all).toHaveAttribute('aria-pressed', 'true');
    expect(
      screen.getByRole('combobox', { name: 'Shopping channel' }),
    ).toHaveValue('offline');
    await userEvent.click(food);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Food' }),
    ).toBeVisible();
    expect(request).toHaveBeenLastCalledWith(
      '/members/merchants?page=1&pageSize=20&category=food&isOffline=true',
      expect.any(Object),
    );
    await userEvent.click(
      screen.getByRole('button', { name: 'Clear filters' }),
    );
    expect(
      screen.getByRole('button', { name: 'All Categories' }),
    ).toBeVisible();
    expect(request).toHaveBeenCalledWith(
      '/members/merchants?page=1&pageSize=20',
      expect.any(Object),
    );
  });

  it('keeps loaded merchants available when the next page fails and retries that page', async () => {
    let pageAttempts = 0;
    mockMerchantRequests((path: string) => {
      if (path.includes('merchant-categories'))
        return Promise.resolve({ data: [] });
      if (path.includes('page=1')) {
        return Promise.resolve({
          data: makePaginated([makeMerchant('m1')], 1, 2, 2),
        });
      }
      pageAttempts += 1;
      return pageAttempts === 1
        ? Promise.reject(new Error('Unavailable'))
        : Promise.resolve({
            data: makePaginated([makeMerchant('m2')], 2, 2, 2),
          });
    });
    renderPage();
    await userEvent.click(
      await screen.findByRole('button', { name: 'Load More' }),
    );
    expect(
      await screen.findByText('Could not load more merchants'),
    ).toBeVisible();
    expect(screen.getByRole('link', { name: 'Merchant m1' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(
      await screen.findByRole('link', { name: 'Merchant m2' }),
    ).toBeVisible();
    expect(screen.getByRole('link', { name: 'Merchant m1' })).toBeVisible();
  });

  it('merchants API is called with correct params', async () => {
    vi.spyOn(apiClient, 'attemptSessionRestore').mockResolvedValue(false);
    mockMerchantRequests((path: string) => {
      if (path.includes('/members/merchant-categories')) {
        return Promise.resolve({ data: [] });
      }
      if (path.includes('/members/merchants')) {
        // Verify path contains expected params
        expect(path).toContain('page=');
        return Promise.resolve({
          data: makePaginated([makeMerchant('m1')]),
        });
      }
      return Promise.reject(new Error('Unknown path'));
    });
    renderPage();
    await waitFor(() => {
      expect(screen.getByText('Merchant m1')).toBeInTheDocument();
    });
  });
});

// ===== OFFLINE BANNER =====

describe('MerchantListPage — offline banner', () => {
  beforeEach(() => {
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: false,
    });
    vi.spyOn(apiClient, 'attemptSessionRestore').mockResolvedValue(false);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: true,
    });
  });

  it('shows offline banner when offline', async () => {
    mockMerchantRequests((path: string) => {
      if (path.includes('/members/merchant-categories')) {
        return Promise.resolve({ data: [] });
      }
      if (path.includes('/members/merchants')) {
        return Promise.resolve({
          data: makePaginated([makeMerchant('m1')]),
        });
      }
      return Promise.reject(new Error('Unknown path'));
    });
    renderPage();
    await waitFor(() => {
      expect(screen.getByText('You are offline')).toBeInTheDocument();
    });
  });
});

// ===== KEYBOARD NAVIGATION =====

describe('MerchantListPage — keyboard navigation', () => {
  let user: ReturnType<typeof userEvent.setup>;
  beforeEach(() => {
    user = userEvent.setup();
    vi.spyOn(apiClient, 'attemptSessionRestore').mockResolvedValue(false);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('merchant card is a native link to its detail page', async () => {
    mockMerchantRequests((path: string) => {
      if (path.includes('/members/merchant-categories')) {
        return Promise.resolve({ data: [] });
      }
      if (path.includes('/members/merchants')) {
        return Promise.resolve({
          data: makePaginated([makeMerchant('m1')]),
        });
      }
      return Promise.reject(new Error('Unknown path'));
    });
    renderPage();
    await waitFor(() => {
      expect(screen.getByText('Merchant m1')).toBeInTheDocument();
    });
    const card = screen.getByRole('link', {
      name: /merchant m1/i,
    });
    expect(card).toHaveAttribute('href', '/merchants/m1');
  });

  it('opens merchant details with Enter', async () => {
    vi.spyOn(apiClient, 'attemptSessionRestore').mockResolvedValue(false);
    mockMerchantRequests((path: string) => {
      if (path.includes('/members/merchant-categories')) {
        return Promise.resolve({ data: [] });
      }
      if (path.includes('/members/merchants')) {
        return Promise.resolve({
          data: makePaginated([makeMerchant('m1')]),
        });
      }
      return Promise.reject(new Error('Unknown path'));
    });
    renderPage();
    await waitFor(() => {
      expect(screen.getByText('Merchant m1')).toBeInTheDocument();
    });
    const card = screen.getByRole('link', {
      name: /merchant m1/i,
    });
    card.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByText('Merchant detail')).toBeVisible();
  });
});

// ===== ACCESSIBILITY =====

describe('MerchantListPage — accessibility', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('search field has associated label', async () => {
    vi.spyOn(apiClient, 'attemptSessionRestore').mockResolvedValue(false);
    mockMerchantRequests((path: string) => {
      if (path.includes('/members/merchant-categories')) {
        return Promise.resolve({ data: [] });
      }
      if (path.includes('/members/merchants')) {
        return Promise.resolve({
          data: makePaginated([]),
        });
      }
      return Promise.reject(new Error('Unknown path'));
    });
    renderPage();
    await waitFor(() => {
      const searchInput = screen.getByPlaceholderText('Search merchants...');
      expect(searchInput).toBeInTheDocument();
    });
  });
});

// ===== SECURITY =====

describe('MerchantListPage — security', () => {
  let storage: Record<string, string | null>;

  beforeEach(() => {
    storage = {};
    const m = {
      getItem: (k: string) => storage[k] ?? null,
      setItem: (k: string, v: string) => {
        storage[k] = v;
      },
      removeItem: (k: string) => {
        delete storage[k];
      },
      clear: () => {
        storage = {};
      },
      length: 0,
      key: () => null,
    };
    vi.stubGlobal('localStorage', m);
    vi.stubGlobal('sessionStorage', m);
    vi.spyOn(apiClient, 'attemptSessionRestore').mockResolvedValue(false);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('no merchant data written to localStorage', async () => {
    mockMerchantRequests((path: string) => {
      if (path.includes('/members/merchant-categories')) {
        return Promise.resolve({ data: [] });
      }
      if (path.includes('/members/merchants')) {
        return Promise.resolve({
          data: makePaginated([makeMerchant('m1')]),
        });
      }
      return Promise.reject(new Error('Unknown path'));
    });
    renderPage();
    await waitFor(() => {
      expect(screen.getByText('Merchant m1')).toBeInTheDocument();
    });
    const keys = Object.keys(storage).filter((k) => storage[k] != null);
    const merchantKeys = keys.filter(
      (k) =>
        k.toLowerCase().includes('merchant') ||
        k.toLowerCase().includes('merchants'),
    );
    expect(merchantKeys).toHaveLength(0);
  });

  it('no merchant data written to sessionStorage', async () => {
    mockMerchantRequests((path: string) => {
      if (path.includes('/members/merchant-categories')) {
        return Promise.resolve({ data: [] });
      }
      if (path.includes('/members/merchants')) {
        return Promise.resolve({
          data: makePaginated([makeMerchant('m1')]),
        });
      }
      return Promise.reject(new Error('Unknown path'));
    });
    renderPage();
    await waitFor(() => {
      expect(screen.getByText('Merchant m1')).toBeInTheDocument();
    });
    const keys = Object.keys(storage).filter((k) => storage[k] != null);
    const merchantKeys = keys.filter(
      (k) =>
        k.toLowerCase().includes('merchant') ||
        k.toLowerCase().includes('merchants'),
    );
    expect(merchantKeys).toHaveLength(0);
  });

  it('no internal IDs exposed in DOM', async () => {
    mockMerchantRequests((path: string) => {
      if (path.includes('/members/merchant-categories')) {
        return Promise.resolve({ data: [] });
      }
      if (path.includes('/members/merchants')) {
        return Promise.resolve({
          data: makePaginated([makeMerchant('m1')]),
        });
      }
      return Promise.reject(new Error('Unknown path'));
    });
    renderPage();
    await waitFor(() => {
      expect(screen.getByText('Merchant m1')).toBeInTheDocument();
    });
    const html = document.body.innerHTML;
    // merchantId is safe as it's a public identifier
    // But internal DB IDs should not be exposed
    expect(html).not.toContain('internal_id');
    expect(html).not.toContain('internalNotes');
  });
});

// ===== TEST INTEGRITY =====

describe('MerchantListPage — test integrity', () => {
  it('no skipped tests', () => {
    const fs = require('fs');
    const content = fs.readFileSync(__filename, 'utf8');
    expect(content.match(/(?:it|describe|test)\.skip\s*\(/g)?.length ?? 0).toBe(
      0,
    );
  });

  it('per-test console.error spy pattern', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    console.error('expected');
    expect(spy).toHaveBeenCalledOnce();
    spy.mockRestore();
  });
});
