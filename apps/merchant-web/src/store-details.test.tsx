// @vitest-environment jsdom
import {
  ApiError,
  type MerchantStoreDetailsDto,
  type StoreDetailsDto,
} from '@ipoint/api-client';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StoreDetailsHint, StoreDetailsPage } from './store-details';

const mocks = vi.hoisted(() => ({ get: vi.fn(), submit: vi.fn() }));
vi.mock('./api/client', () => ({
  merchantStoreDetailsApi: {
    getStoreDetails: mocks.get,
    submitStoreDetails: mocks.submit,
  },
}));

const context = { branchId: 'branch-1', marketId: 'market-1' };
const empty: StoreDetailsDto = {
  category: null,
  business_mode: null,
  coordinates: null,
};
const cafe: StoreDetailsDto = {
  category: { code: 'food-drink', name: 'Food and Beverage' },
  business_mode: 'in_store',
  coordinates: { latitude: 3.139, longitude: 101.6869 },
};
const pets: StoreDetailsDto = {
  category: { code: 'pets', name: 'Pet Supplies and Services' },
  business_mode: 'online',
  coordinates: null,
};
type Request = NonNullable<MerchantStoreDetailsDto['latest_request']>;
const answer = (
  approved: StoreDetailsDto,
  status?: Request['status'],
  details = pets,
): MerchantStoreDetailsDto => ({
  branch_id: 'branch-1',
  approved,
  latest_request: status
    ? {
        id: `request-${status}`,
        status,
        details,
        review_note: status === 'REJECTED' ? 'The pin is in the sea.' : null,
        submitted_at: '2026-12-23T02:00:00.000Z',
        reviewed_at: status === 'PENDING' ? null : '2026-12-23T03:00:00.000Z',
      }
    : null,
});

const user = userEvent.setup();
const send = () =>
  user.click(screen.getByRole('button', { name: 'Send for review' }));
const locate = () =>
  user.click(screen.getByRole('button', { name: 'Use my current location' }));

async function open(value: MerchantStoreDetailsDto) {
  mocks.get.mockResolvedValue(value);
  render(<StoreDetailsPage context={context} />);
  await screen.findByRole('heading', { name: 'Approved details' });
}
async function choose(category: string, mode: string) {
  await user.selectOptions(screen.getByLabelText('Category'), category);
  await user.selectOptions(screen.getByLabelText('Store type'), mode);
}

function geolocation(
  ask: (
    success: PositionCallback,
    failure: (error: { code: number }) => void,
  ) => void,
) {
  vi.stubGlobal('isSecureContext', true);
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: { getCurrentPosition: vi.fn(ask) },
  });
}
const position = (accuracy: number) =>
  ({
    coords: { latitude: 3.13912345678, longitude: 101.6869, accuracy },
  }) as GeolocationPosition;

beforeEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe('StoreDetailsPage', () => {
  it('sends the first details and then shows them as waiting', async () => {
    await open(answer(empty));
    expect(screen.getAllByText('Not given yet')).toHaveLength(3);
    expect(screen.queryByLabelText('Latitude')).toBeNull();
    await choose('food-drink', 'both');
    await user.type(screen.getByLabelText('Latitude'), '3.139');
    await user.type(screen.getByLabelText('Longitude'), '101.6869');
    mocks.submit.mockResolvedValue(answer(empty, 'PENDING', cafe));
    await send();
    expect(mocks.submit).toHaveBeenCalledWith(
      'branch-1',
      'market-1',
      {
        category: 'food-drink',
        business_mode: 'both',
        coordinates: { latitude: 3.139, longitude: 101.6869 },
      },
      expect.any(String),
    );
    expect(await screen.findByText('Sent for review')).toBeInTheDocument();
    expect(screen.getByText('3.139, 101.6869')).toBeInTheDocument();
    // The approved details do not change before the review.
    expect(screen.getAllByText('Not given yet')).toHaveLength(3);
    expect(
      screen.queryByRole('button', { name: 'Send for review' }),
    ).toBeNull();
  });

  it('sends no location for an online store', async () => {
    await open(answer(cafe));
    await choose('food-drink', 'online');
    expect(screen.queryByText('Use my current location')).toBeNull();
    mocks.submit.mockResolvedValue(answer(cafe, 'PENDING'));
    await send();
    expect(mocks.submit.mock.calls[0]![2]).toMatchObject({
      business_mode: 'online',
      coordinates: null,
    });
    await screen.findByText('Sent for review');
  });

  it('shows the reason after a rejection and lets the merchant send again', async () => {
    await open(
      answer(empty, 'REJECTED', {
        ...cafe,
        coordinates: { latitude: 1, longitude: 100 },
      }),
    );
    expect(
      screen.getByText('Reason: The pin is in the sea.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Category')).toHaveValue('food-drink');
    const latitude = screen.getByLabelText('Latitude');
    expect(latitude).toHaveValue('1');
    await user.clear(latitude);
    await user.click(latitude);
    await user.paste('3.139, 101.6869');
    expect(screen.getByLabelText('Longitude')).toHaveValue('101.6869');
    mocks.submit.mockResolvedValue(answer(empty, 'PENDING', cafe));
    await send();
    expect(mocks.submit.mock.calls[0]![2]).toMatchObject({
      coordinates: cafe.coordinates,
    });
    expect(await screen.findByText('Sent for review')).toBeInTheDocument();
    expect(screen.queryByText(/The pin is in the sea/)).toBeNull();
  });

  it.each([
    ['', '101.6', 'Enter the latitude.'],
    ['3,139', '101.6', /number with a decimal point/],
    ['101.6', '3.1', 'The latitude must be between -90 and 90.'],
    ['3.1', '181', 'The longitude must be between -180 and 180.'],
  ])(
    'does not send latitude "%s" with longitude "%s"',
    async (lat, lng, text) => {
      await open(answer(empty));
      await choose('pets', 'in_store');
      if (lat) await user.type(screen.getByLabelText('Latitude'), lat);
      await user.type(screen.getByLabelText('Longitude'), lng);
      await send();
      expect(screen.getByRole('alert')).toHaveTextContent(text);
      expect(mocks.submit).not.toHaveBeenCalled();
    },
  );

  it('does not ask for a review when nothing changed', async () => {
    await open(answer(cafe, 'APPROVED', cafe));
    await send();
    expect(screen.getByRole('alert')).toHaveTextContent('already approved');
    expect(mocks.submit).not.toHaveBeenCalled();
  });

  it('repeats a lost request with the same key, and changed details with a new one', async () => {
    await open(answer(empty));
    await choose('pets', 'online');
    mocks.submit.mockRejectedValue(new ApiError(0, {}));
    await send();
    expect(await screen.findByText(/could not confirm/)).toBeInTheDocument();
    await send();
    await waitFor(() => expect(mocks.submit).toHaveBeenCalledTimes(2));
    await choose('other', 'online');
    await send();
    await waitFor(() => expect(mocks.submit).toHaveBeenCalledTimes(3));
    const keys = mocks.submit.mock.calls.map((call) => call[3] as string);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('shows the waiting request when another tab sent one first', async () => {
    await open(answer(empty));
    await choose('pets', 'online');
    mocks.get.mockResolvedValue(answer(empty, 'PENDING', cafe));
    mocks.submit.mockRejectedValue(
      new ApiError(409, { code: 'MERCHANT_STORE_DETAILS_PENDING' }),
    );
    await send();
    expect(
      await screen.findByRole('heading', { name: 'Waiting for review' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Food and Beverage')).toBeInTheDocument();
  });

  it('explains a category the market does not offer', async () => {
    await open(answer(empty));
    await choose('pets', 'online');
    mocks.submit.mockRejectedValue(
      new ApiError(409, { code: 'MERCHANT_STORE_CATEGORY_UNAVAILABLE' }),
    );
    await send();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Choose another one.',
    );
  });

  it('can load again after a failure', async () => {
    mocks.get.mockRejectedValueOnce(new ApiError(503, { message: 'Busy.' }));
    render(<StoreDetailsPage context={context} />);
    expect(
      await screen.findByText('Store details could not be loaded'),
    ).toBeInTheDocument();
    mocks.get.mockResolvedValue(answer(cafe));
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('3.139, 101.6869')).toBeInTheDocument();
    expect(screen.queryByText('Store details could not be loaded')).toBeNull();
  });
});

describe('Use my current location', () => {
  const start = async () => {
    await open(answer(empty));
    await choose('pets', 'in_store');
  };

  it('fills in the location of the device', async () => {
    geolocation((success) => success(position(12.3)));
    await start();
    await locate();
    expect(screen.getByLabelText('Latitude')).toHaveValue('3.139123');
    expect(screen.getByLabelText('Longitude')).toHaveValue('101.6869');
    expect(screen.getByText(/exact to about 13 m/)).toBeInTheDocument();
  });

  it('warns when the location is not exact', async () => {
    geolocation((success) => success(position(4200)));
    await start();
    await locate();
    expect(screen.getByText(/can be 5 km off/)).toBeInTheDocument();
  });

  it.each([
    [1, /did not allow access/],
    [3, /could not be found/],
  ])('lets the merchant type after error %i', async (code, text) => {
    geolocation((_, failure) => failure({ code }));
    await start();
    await locate();
    expect(screen.getByText(text)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Latitude'), '3.1');
    expect(screen.getByLabelText('Latitude')).toHaveValue('3.1');
  });

  it('says so when the browser has no location', async () => {
    vi.stubGlobal('isSecureContext', false);
    await start();
    await locate();
    expect(screen.getByText(/cannot share its location/)).toBeInTheDocument();
  });

  it('never replaces what was typed while it was searching', async () => {
    let found: PositionCallback = () => undefined;
    geolocation((success) => {
      found = success;
    });
    await start();
    await locate();
    await user.type(screen.getByLabelText('Latitude'), '5.4');
    found(position(5));
    await screen.findByRole('button', { name: 'Use my current location' });
    expect(screen.getByLabelText('Latitude')).toHaveValue('5.4');
    expect(screen.getByLabelText('Longitude')).toHaveValue('');
  });
});

describe('StoreDetailsHint', () => {
  const show = (value: MerchantStoreDetailsDto) => {
    mocks.get.mockResolvedValue(value);
    const onOpen = vi.fn();
    const view = render(<StoreDetailsHint context={context} onOpen={onOpen} />);
    return { onOpen, ...view };
  };

  it('names what is missing without calling it a listing condition', async () => {
    const { onOpen } = show(answer(empty));
    expect(
      await screen.findByText(
        /Missing: category, online or physical store, map location\. Your store can be listed without them\./,
      ),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: 'Open store details' }),
    );
    expect(onOpen).toHaveBeenCalled();
  });

  it.each([
    ['PENDING', empty, /waiting for review/],
    ['REJECTED', cafe, /did not approve/],
  ] as const)('follows a %s request', async (status, approved, text) => {
    show(answer(approved, status));
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it.each([
    ['complete details', cafe, undefined],
    ['an online store without a location', pets, undefined],
    ['a change to complete details', cafe, 'PENDING'],
  ] as const)('stays away for %s', async (_, approved, status) => {
    const { container } = show(answer(approved, status));
    await waitFor(() => expect(mocks.get).toHaveBeenCalled());
    await Promise.resolve();
    expect(container).toBeEmptyDOMElement();
  });

  it('stays away when the check fails', async () => {
    mocks.get.mockRejectedValue(new ApiError(500, {}));
    const { container } = render(
      <StoreDetailsHint context={context} onOpen={vi.fn()} />,
    );
    await waitFor(() => expect(mocks.get).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});
