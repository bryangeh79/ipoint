// @vitest-environment jsdom
import { ApiError, type MerchantListingDto } from '@ipoint/api-client';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StoreListingStatus } from './store-listing';

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('./api/client', () => ({
  api: { request: mocks.request },
  // The details hint has its own tests.
  merchantStoreDetailsApi: {
    getStoreDetails: () => new Promise(() => undefined),
  },
}));

const context = { branchId: 'branch-1', marketId: 'market-1' };
const navigate = vi.fn();

function reply(listing: Partial<Omit<MerchantListingDto, 'reasons'>>) {
  return (...reasons: string[]) =>
    mocks.request.mockResolvedValue({
      branch_id: 'branch-1',
      is_listed: false,
      visible_to_members: false,
      can_be_listed: false,
      ...listing,
      reasons,
    });
}

function show(props: Partial<Parameters<typeof StoreListingStatus>[0]> = {}) {
  return render(
    <StoreListingStatus context={context} onNavigate={navigate} {...props} />,
  );
}

const steps = async () =>
  within(await screen.findByRole('list'))
    .getAllByRole('listitem')
    .map((item) => item.querySelector('span')?.textContent);

describe('StoreListingStatus', () => {
  beforeEach(() => {
    mocks.request.mockReset();
    navigate.mockReset();
  });

  it('says when members can find the store', async () => {
    reply({ is_listed: true, visible_to_members: true })();
    show();
    expect(
      screen.getByText('Checking whether members can find your store…'),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('heading', {
        name: 'Members can find your store',
      }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
    expect(mocks.request).toHaveBeenCalledWith(
      '/merchant/branches/branch-1/listing',
      { marketId: 'market-1' },
    );
  });

  it('tells a ready store to wait for iPoint and offers no listing button', async () => {
    reply({ can_be_listed: true })('NOT_LISTED_YET');
    show();
    expect(await steps()).toEqual([
      'Your store is ready and is waiting for iPoint to list it. There is nothing you need to do now.',
    ]);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('puts what the merchant can do before the iPoint step', async () => {
    reply({})(
      'NOT_LISTED_YET',
      'STORE_NOT_ACTIVE',
      'STORE_PAGE_NOT_APPROVED',
      'NO_ACTIVE_PACKAGE',
    );
    const { container } = show();
    const shown = await steps();
    expect(shown).toHaveLength(4);
    expect(shown[0]).toContain('Your store is not active.');
    expect(shown[1]).toContain('no approved content');
    expect(shown[2]).toContain('no service fee package');
    expect(shown[3]).toBe('After that, iPoint can list your store.');
    expect(container.textContent).not.toMatch(/[A-Z]+_[A-Z]+/);

    const user = userEvent.setup();
    for (const name of [
      'Open verification',
      'Open store content',
      'Open packages',
    ])
      await user.click(screen.getByRole('button', { name }));
    expect(navigate.mock.calls).toEqual([
      ['verification'],
      ['ads'],
      ['packages'],
    ]);
  });

  it('does not tell a store without a package that nothing is left to do', async () => {
    reply({ can_be_listed: true })('NOT_LISTED_YET', 'NO_ACTIVE_PACKAGE');
    show();
    expect((await steps())[1]).toBe(
      'Your store is also waiting for iPoint to list it.',
    );
    expect(screen.queryByText(/nothing you need to do/)).toBeNull();
  });

  it.each([
    ['PENDING_APPLICATION', 'business application', 'Open verification'],
    ['PENDING_KYC', 'KYC verification', 'Open verification'],
    ['PENDING_MCP', 'first top-up', 'Open MCP'],
    ['SUSPENDED', 'suspended', undefined],
    ['CLOSED', 'closed', undefined],
    ['SOMETHING_NEW', 'not active', 'Open verification'],
  ])('explains an inactive store that is %s', async (status, text, button) => {
    reply({ is_listed: true })('STORE_NOT_ACTIVE');
    show({ storeStatus: status });
    expect((await steps())[0]).toContain(text);
    expect(
      screen.getByRole('heading', {
        name: 'Members cannot find your store right now',
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryAllByRole('button').map((item) => item.textContent),
    ).toEqual(button ? [button] : []);
  });

  it('explains a store that iPoint took off the list', async () => {
    reply({ can_be_listed: true })('UNLISTED');
    show();
    expect(
      await screen.findByRole('heading', {
        name: 'Members cannot find your store right now',
      }),
    ).toBeInTheDocument();
    expect(await steps()).toEqual([
      'iPoint took your store off the member list. Contact iPoint to ask about listing it again.',
    ]);
  });

  it.each([[['BRAND_NEW_REASON', 'ANOTHER_REASON']], [[]]])(
    'gives one general explanation for reasons %j',
    async (reasons) => {
      reply({ is_listed: true })(...reasons);
      const { container } = show();
      expect(await steps()).toEqual([
        'Something else still needs attention. Contact iPoint to find out what is missing.',
      ]);
      expect(container.textContent).not.toContain('_REASON');
    },
  );

  it('does not link to the page it is shown on', async () => {
    reply({})('NOT_LISTED_YET', 'STORE_PAGE_NOT_APPROVED');
    show({ currentPage: 'ads' });
    expect(await steps()).toHaveLength(2);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('can be tried again after a failure', async () => {
    mocks.request.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    show();
    const retry = await screen.findByRole('button', { name: 'Try again' });
    reply({ is_listed: true, visible_to_members: true })();
    await userEvent.setup().click(retry);
    expect(
      await screen.findByText('Members can find your store'),
    ).toBeInTheDocument();
  });

  it('shows nothing to people who are not the owner', async () => {
    mocks.request.mockRejectedValue(
      new ApiError(403, {
        code: 'MERCHANT_OWNERSHIP_DENIED',
        message: 'Denied',
      }),
    );
    const { container } = show();
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it('never shows the answer for another store', async () => {
    let answer: (value: unknown) => void = () => undefined;
    mocks.request.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const view = show();
    reply({ can_be_listed: true })('NOT_LISTED_YET');
    view.rerender(
      <StoreListingStatus
        context={{ ...context, branchId: 'branch-2' }}
        onNavigate={navigate}
      />,
    );
    expect(await steps()).toHaveLength(1);
    answer({ is_listed: true, visible_to_members: true, reasons: [] });
    await Promise.resolve();
    expect(screen.queryByText('Members can find your store')).toBeNull();
  });
});
