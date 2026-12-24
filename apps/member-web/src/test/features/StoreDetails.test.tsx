// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { merchantIndustries } from '../../../../../packages/types/src/merchant-industry';
import i18n from '../../i18n';
import en from '../../i18n/locales/en/translation.json';
import zh from '../../i18n/locales/zh/translation.json';
import { apiClient } from '../../api/client';
import { MerchantDetailPage } from '../../pages/MerchantDetailPage';
import { MerchantListPage } from '../../pages/MerchantListPage';
import { NearbyPage } from '../../pages/NearbyPage';

const PETS = {
  id: 'c1',
  code: 'pets',
  name: 'Pet Supplies and Services',
  sortOrder: 0,
};
const LOCAL = {
  id: 'c2',
  code: 'local-only',
  name: 'Local only',
  sortOrder: 1,
};

let store: Record<string, unknown>;
let total: number;
const get = vi.fn();
const getCurrentPosition = vi.fn();

function locate(latitude = 3.139, longitude = 101.6869) {
  getCurrentPosition.mockImplementation((success: PositionCallback) =>
    success({ coords: { latitude, longitude } } as GeolocationPosition),
  );
}

function refuseLocation(code: number) {
  getCurrentPosition.mockImplementation(
    (_: PositionCallback, failure: PositionErrorCallback) =>
      failure({
        code,
        PERMISSION_DENIED: 1,
        POSITION_UNAVAILABLE: 2,
        TIMEOUT: 3,
      } as GeolocationPositionError),
  );
}

function open(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/merchants" element={<MerchantListPage />} />
        <Route path="/merchants/nearby" element={<NearbyPage />} />
        <Route path="/merchants/:id" element={<MerchantDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

/** The parameters of the last Nearby request. */
function lastNearby() {
  const path = get.mock.calls
    .map(([target]) => String(target))
    .filter((target) => target.startsWith('/members/merchants/nearby'))
    .at(-1);
  return Object.fromEntries(new URL(path!, 'http://api.test').searchParams);
}

describe('Store details', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en');
    store = {
      merchantId: 'M1',
      displayName: 'Paws',
      branchName: 'Paws',
      category: PETS,
      categories: [PETS],
      isOnline: false,
      isOffline: true,
      distance: 1.24,
      dailyRewardRate: null,
      packages: [],
      address: '1 Jalan Satu',
      coordinates: { latitude: 3.1, longitude: 101.6 },
    };
    total = 1;
    get.mockReset();
    get.mockImplementation((path: string) => {
      if (path === '/members/merchant-categories')
        return Promise.resolve({ data: [PETS, LOCAL] });
      if (path === '/members/merchants/M1')
        return Promise.resolve({ data: store });
      const page = Number(
        new URL(path, 'http://api.test').searchParams.get('page'),
      );
      return Promise.resolve({
        data: {
          items: [{ ...store, merchantId: page > 1 ? `M${page}` : 'M1' }],
          total,
          page,
          pageSize: 1,
          totalPages: total,
        },
      });
    });
    vi.spyOn(apiClient, 'get').mockImplementation(get);
    getCurrentPosition.mockReset();
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition },
    });
    locate();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('names every industry that a merchant can choose', () => {
    const labels = Object.fromEntries(
      merchantIndustries.map(({ code, label }) => [code, label]),
    );
    expect(en.industries).toEqual(labels);
    expect(Object.keys(zh.industries)).toEqual(Object.keys(labels));
    for (const name of Object.values(zh.industries))
      expect(name).toMatch(/\p{Script=Han}/u);
  });

  it('shows categories in Chinese, and the stored name without a translation', async () => {
    await i18n.changeLanguage('zh');
    open('/merchants/nearby');
    const filter = await screen.findByLabelText('分类');
    await within(filter).findByRole('option', { name: '宠物用品与服务' });
    within(filter).getByRole('option', { name: 'Local only' });
    const link = await screen.findByRole('link', { name: 'Paws' });
    expect(link).toHaveTextContent('宠物用品与服务');
    expect(link).toHaveTextContent('到店');
    expect(link).toHaveTextContent('1.2 公里');
  });

  it('opens Nearby from the merchant list', async () => {
    open('/merchants');
    await userEvent.click(await screen.findByRole('link', { name: 'Nearby' }));
    expect(
      await screen.findByRole('heading', { name: 'Nearby Merchants' }),
    ).toBeInTheDocument();
  });

  it('keeps the chosen radius and category after visiting a store', async () => {
    open('/merchants/nearby');
    await screen.findByRole('link', { name: 'Paws' });
    expect(lastNearby()).toMatchObject({
      latitude: '3.139',
      longitude: '101.6869',
      radius: '5',
    });
    await userEvent.selectOptions(screen.getByLabelText('Search radius'), '25');
    await userEvent.selectOptions(screen.getByLabelText('Category'), 'pets');
    await waitFor(() =>
      expect(lastNearby()).toMatchObject({ radius: '25', category: 'pets' }),
    );

    await userEvent.click(await screen.findByRole('link', { name: 'Paws' }));
    await userEvent.click(
      await screen.findByRole('button', { name: 'Back to nearby merchants' }),
    );
    expect(await screen.findByLabelText('Search radius')).toHaveValue('25');
    expect(await screen.findByLabelText('Category')).toHaveValue('pets');
    expect(getCurrentPosition).toHaveBeenCalledTimes(2);
  });

  it('can load every nearby store', async () => {
    total = 2;
    open('/merchants/nearby');
    await userEvent.click(
      await screen.findByRole('button', { name: 'Load More' }),
    );
    await waitFor(() =>
      expect(screen.getAllByRole('link', { name: 'Paws' })).toHaveLength(2),
    );
    expect(screen.queryByRole('button', { name: 'Load More' })).toBeNull();
  });

  it.each([
    ['denied', 1, 'Location access denied'],
    ['unavailable', 2, 'Location unavailable'],
    ['too slow', 3, 'Location request timed out'],
  ])(
    'explains a location that is %s and can try again',
    async (_, code, title) => {
      refuseLocation(code);
      open('/merchants/nearby');
      await screen.findByRole('heading', { name: title });
      expect(
        screen.getByRole('link', { name: 'Browse all merchants' }),
      ).toHaveAttribute('href', '/merchants');
      locate();
      await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(
        await screen.findByRole('link', { name: 'Paws' }),
      ).toBeInTheDocument();
    },
  );

  it('does not send members to a store that only sells online', async () => {
    store = { ...store, isOnline: true, isOffline: false };
    open('/merchants/M1');
    await screen.findByRole('heading', { name: 'Paws' });
    expect(screen.getByText('Online')).toBeInTheDocument();
    expect(screen.queryByText('1 Jalan Satu')).toBeNull();
    expect(
      screen.queryByRole('link', { name: /directions|waze/iu }),
    ).toBeNull();
  });

  describe('business hours', () => {
    const DAY = [{ opens: '09:00', closes: '18:00' }];

    async function hours(
      businessHours: unknown,
      openNow: string,
      today = 'wednesday',
    ) {
      store = { ...store, businessHours, openNow, today };
      open('/merchants/M1');
      await screen.findByRole('heading', { name: 'Paws' });
      return screen.queryAllByRole('listitem').map((row) => row.textContent);
    }

    it('shows the state of the page on the row of the market weekday', async () => {
      const rows = await hours({ tuesday: DAY, wednesday: DAY }, 'CLOSED');
      expect(rows).toHaveLength(7);
      expect(rows[1]).toBe('Tuesday09:00 – 18:00');
      expect(rows[2]).toBe('WednesdayTodayClosed09:00 – 18:00');
      expect(screen.getAllByText('Closed')).toHaveLength(2);
      expect(screen.queryByText('Open')).toBeNull();
    });

    it('translates weekdays and shows a day off', async () => {
      await i18n.changeLanguage('zh');
      const rows = await hours({ monday: DAY, wednesday: [] }, 'CLOSED');
      expect(rows[0]).toBe('星期一09:00 – 18:00');
      expect(rows[2]).toBe('星期三今天已打烊休息');
      expect(rows[6]).toBe('星期日休息');
    });

    it('shows several times and closing after midnight', async () => {
      const rows = await hours(
        {
          tuesday: [{ opens: '18:00', closes: '02:00' }],
          wednesday: [
            { opens: '09:00', closes: '12:00' },
            { opens: '14:00', closes: '18:00' },
          ],
        },
        'OPEN',
      );
      expect(rows[1]).toBe('Tuesday18:00 – 02:00 next day');
      expect(rows[2]).toBe('WednesdayTodayOpen09:00 – 12:00, 14:00 – 18:00');
    });

    it.each([
      ['en', 'Open all day', 'WednesdayTodayOpenOpen all day'],
      ['zh', '全天营业', '星期三今天营业中全天营业'],
    ])('names a whole day in %s', async (language, allDay, row) => {
      await i18n.changeLanguage(language);
      const whole = { opens: '00:00', closes: '00:00' };
      const rows = await hours(
        { tuesday: [whole, ...DAY], wednesday: [whole] },
        'OPEN',
      );
      expect(rows[1]).not.toContain(allDay);
      expect(rows[2]).toBe(row);
    });

    it('claims neither open nor closed when the hours are unclear', async () => {
      const rows = await hours(
        { tuesday: [{}], wednesday: [{ opens: '09:00', closes: '09:00' }] },
        'UNKNOWN',
      );
      expect(rows[1]).toBe('TuesdayUnknown');
      expect(rows[2]).toBe('WednesdayTodayUnknown');
      expect(screen.queryByText(/^(Open|Closed)$/u)).toBeNull();
    });

    it.each([
      ['no hours', null, 0],
      ['no days', {}, 1],
    ])('shows no timetable with %s', async (_, businessHours, sections) => {
      expect(await hours(businessHours, 'UNKNOWN')).toEqual([]);
      expect(screen.queryAllByText('Operating Hours')).toHaveLength(sections);
      expect(screen.queryByText(/^(Open|Closed)$/u)).toBeNull();
    });
  });

  it('says when a store sells both ways, and leads to it', async () => {
    store = { ...store, isOnline: true };
    open('/merchants/M1');
    expect(await screen.findByText('Online and in store')).toBeInTheDocument();
    expect(screen.getByText('1 Jalan Satu')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /directions/iu })).toHaveAttribute(
      'href',
      expect.stringContaining('destination=3.1%2C101.6'),
    );
    expect(screen.getByRole('link', { name: 'Waze' })).toHaveAttribute(
      'href',
      expect.stringContaining('ll=3.1%2C101.6'),
    );
  });
});
