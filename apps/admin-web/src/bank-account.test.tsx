import type {
  BankAccountChangeDto,
  BankAccountDetailsDto,
} from '@ipoint/api-client';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminApp, createAdminMemoryRouter } from './admin-app.js';
import { adminApi } from './admin-api.js';
import {
  mcpForHundred,
  validAccountNumber,
  validMcpRate,
} from './bank-account-model.js';
import { json, mockMarketConfigApi } from './test/market-config-mock.js';
import { marketConfigMarketA } from './test/market-config-fixtures.js';

// Invented bank details only.
const old: BankAccountDetailsDto = {
  currency: 'MYR',
  bank_name: 'Example Bank',
  account_name: 'Example Old',
  account_number: '0000-1111',
  mcp_per_currency_unit: '1.5',
};
const next = {
  ...old,
  account_name: 'Example New',
  account_number: '0000-2222',
};
const change = (
  by: string,
  extra: Partial<BankAccountChangeDto> = {},
): BankAccountChangeDto => ({
  id: 'change-1',
  status: 'PENDING',
  account: next,
  reason: 'Account moved',
  requested_by: { id: by, name: 'Maker Mei' },
  requested_at: '2026-12-23T01:02:03.004Z',
  review_reason: null,
  reviewed_by: null,
  reviewed_at: null,
  in_use: false,
  ...extra,
});
const all = [
  'merchant.mcp.topup.view',
  'merchant.mcp.topup.verify',
  'merchant.mcp.topup.approve',
];
const root = `/admin/markets/${marketConfigMarketA}/mcp/bank-account`;

interface Sent {
  path: string;
  body: Record<string, unknown>;
  headers: Headers;
}

function mockBank({
  permissions = all,
  current = old,
  pending = null,
  history = [],
  refuse,
}: {
  permissions?: string[];
  current?: BankAccountDetailsDto | null;
  pending?: BankAccountChangeDto | null;
  history?: BankAccountChangeDto[];
  refuse?: { status: number; code: string };
} = {}) {
  const { fetchSpy } = mockMarketConfigApi({ permissions });
  const shell = fetchSpy.getMockImplementation()!;
  const sent: Sent[] = [];
  const state = { reads: 0 };
  fetchSpy.mockImplementation(async (input, init) => {
    const path = String(input).replace(/^.*\/api\/v1/u, '');
    if (init?.method === 'POST' && /bank-account|step-up\/chall/u.test(path))
      sent.push({
        path,
        body: JSON.parse(String(init.body)) as Sent['body'],
        headers: new Headers(init.headers),
      });
    if (path === `${root}?offset=0`) {
      state.reads += 1;
      return json({
        current: current && { id: 'd-1', ...current },
        pending,
        history,
        history_total: history.length,
      });
    }
    if (path.startsWith(root))
      return refuse
        ? json({ error: { code: refuse.code, message: 'no' } }, refuse.status)
        : json({ id: 'change-1', status: 'PENDING' });
    return shell(input, init);
  });
  return { sent, state };
}

async function open() {
  render(
    <AdminApp
      router={createAdminMemoryRouter([
        `/admin/${marketConfigMarketA}/mcp-bank-account`,
      ])}
    />,
  );
  fireEvent.change(await screen.findByLabelText('Admin email'), {
    target: { value: 'admin@example.com' },
  });
  fireEvent.change(await screen.findByLabelText('Password'), {
    target: { value: 'Admin-Password-123!' },
  });
  await userEvent.click(
    screen.getByRole('button', { name: 'Continue securely' }),
  );
  fireEvent.change(await screen.findByLabelText('Authentication code'), {
    target: { value: '123456' },
  });
  await userEvent.click(
    screen.getByRole('button', { name: 'Open Admin workspace' }),
  );
  await screen.findByRole('heading', { name: 'Merchants see now' });
}

const type = (label: string, value: string) =>
  userEvent.type(screen.getByLabelText(label), value);
const click = async (name: string) =>
  userEvent.click(await screen.findByRole('button', { name }));

async function confirm() {
  await userEvent.type(
    await screen.findByLabelText('Authentication code'),
    '654321',
  );
  await click('Confirm and save');
}

async function fill(repeated = '0000-2222') {
  await type('Bank', 'Example Bank');
  await type('Account name', 'Example New');
  await type('Account number', '0000-2222');
  await type('Account number again', repeated);
  await type('MCP for 1 MYR', '1.25');
  await type('Reason for the change', 'Account moved');
}

beforeEach(() => {
  adminApi.onSessionExpired = null;
  adminApi.clearSession();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('receiving bank account', () => {
  it('asks for a change with a fresh check and no assumed rate', async () => {
    const { sent, state } = mockBank({ current: null });
    await open();
    expect(screen.getByText(/merchants cannot top up MCP/u)).toBeVisible();
    expect(screen.getByLabelText('MCP for 1 MYR')).toHaveValue('');
    await fill();
    expect(screen.getByText('MYR 100 gives 125 MCP.')).toBeVisible();
    expect((await axe.run(document.body)).violations).toEqual([]);
    const before = state.reads;
    await click('Send for approval');
    await confirm();
    expect(
      await screen.findByText(/after another person approves/u),
    ).toBeVisible();
    expect(sent.map(({ body }) => body)).toEqual([
      {
        action_class: 'merchant.mcp.topup.verify',
        market_id: marketConfigMarketA,
      },
      {
        currency: 'MYR',
        bank_name: 'Example Bank',
        account_name: 'Example New',
        account_number: '0000-2222',
        mcp_per_currency_unit: '1.25',
        reason: 'Account moved',
      },
    ]);
    expect(sent[1]!.headers.get('x-step-up-token')).toBe('market-step-up');
    expect(sent[1]!.headers.get('idempotency-key')).toBeTruthy();
    await vi.waitFor(() => expect(state.reads).toBeGreaterThan(before));
    expect(
      JSON.stringify([{ ...localStorage }, { ...sessionStorage }]),
    ).not.toContain('0000');
  });

  it('does not send two different account numbers', async () => {
    mockBank();
    await open();
    await fill('0000-2223');
    expect(
      screen.getByText('The two account numbers are different.'),
    ).toBeVisible();
    const send = screen.getByRole('button', { name: 'Send for approval' });
    expect(send).toBeDisabled();
    await userEvent.type(
      screen.getByLabelText('Account number again'),
      '{Backspace}2',
    );
    expect(send).toBeEnabled();
  });

  it('compares old and new, and approves the change shown', async () => {
    const { sent } = mockBank({ pending: change('someone') });
    await open();
    const table = within(
      screen.getByRole('table', { name: 'Waiting for approval' }),
    );
    expect(table.getByText('0000-1111')).toBeVisible();
    expect(table.getByText('0000-2222')).toBeVisible();
    expect(table.getAllByText('Changed')).toHaveLength(2);
    expect((await axe.run(document.body)).violations).toEqual([]);
    expect(
      screen.queryByRole('button', { name: 'Send for approval' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Approve account' }),
    ).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Reject account' }),
    ).toBeDisabled();
    await type('Reason for your decision', 'Matches the letter');
    await click('Approve account');
    await confirm();
    expect(await screen.findByText(/The change was approved/u)).toBeVisible();
    await click('Refresh');
    expect(screen.queryByText(/The change was approved/u)).toBeNull();
    expect(sent.map(({ body }) => body)).toEqual([
      {
        action_class: 'merchant.mcp.topup.approve',
        market_id: marketConfigMarketA,
        target: 'change-1',
      },
      { decision: 'APPROVE', reason: 'Matches the letter' },
    ]);
    expect(sent[1]!.path).toBe(`${root}/changes/change-1/review`);
  });

  it.each([
    [409, 'MCP_BANK_ACCOUNT_CHANGE_ALREADY_REVIEWED', /else already decided/u],
    [403, 'PERMISSION_DENIED', /do not have permission/u],
    [409, 'MARKET_CONTEXT_MISMATCH', /selected market has changed/u],
  ])('explains a refused decision (%i %s)', async (status, code, text) => {
    const { state } = mockBank({
      pending: change('someone'),
      refuse: { status, code },
    });
    await open();
    const before = state.reads;
    await type('Reason for your decision', 'Wrong name');
    await click('Reject account');
    await confirm();
    const alert = await screen.findByText(text);
    expect(alert).toHaveTextContent('Your request was not saved.');
    await vi.waitFor(() => expect(state.reads).toBeGreaterThan(before));
  });

  it('explains missing sale limits and keeps what was typed', async () => {
    mockBank({
      refuse: { status: 409, code: 'MCP_BANK_ACCOUNT_SALE_LIMITS_MISSING' },
    });
    await open();
    await fill();
    await click('Send for approval');
    await confirm();
    expect(await screen.findByText(/no sale limits yet/u)).toBeVisible();
    expect(screen.getByLabelText('Account name')).toHaveValue('Example New');
  });

  it('lets nobody decide on their own change', async () => {
    mockBank({ pending: change('admin-1') });
    await open();
    expect(screen.getByText('Another person must decide')).toBeVisible();
    expect(
      screen.queryByRole('button', { name: /account$/u }),
    ).not.toBeInTheDocument();
  });

  it('offers only what the permissions allow', async () => {
    mockBank({ permissions: all.slice(0, 1), pending: change('someone') });
    await open();
    expect(screen.getByText(/finance approver decides/u)).toBeVisible();
    cleanup();
    adminApi.clearSession();
    vi.restoreAllMocks();
    mockBank({ permissions: all.slice(0, 1) });
    await open();
    expect(
      screen.queryByRole('heading', { name: 'Ask for a change' }),
    ).not.toBeInTheDocument();
  });

  it('is view only on a phone', async () => {
    mockBank({ pending: change('someone') });
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query) =>
        ({
          matches: false,
          media: query,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        }) as unknown as MediaQueryList,
    );
    await open();
    expect(screen.getByText('View only')).toBeVisible();
    expect(
      screen.queryByRole('button', { name: /account$/u }),
    ).not.toBeInTheDocument();
  });

  it('shows earlier changes with who decided', async () => {
    mockBank({
      history: [
        change('a', {
          status: 'REJECTED',
          review_reason: 'Wrong digits',
          reviewed_by: { id: 'b', name: 'Checker Chen' },
          reviewed_at: '2026-12-23T02:02:03.004Z',
        }),
      ],
    });
    await open();
    expect(screen.getByText(/Rejected by Checker Chen/u)).toHaveTextContent(
      'Reason: Wrong digits',
    );
  });
});

describe('bank account rules', () => {
  it.each([
    ['1', '100'],
    ['0.5', '50'],
    ['1.25', '125'],
    ['0.0012345678', '0.12345678'],
    ['0.001', '0.1'],
    ['1000000', '100000000'],
    ['1.005', '100.5'],
  ])('%s MCP for one unit gives %s for 100', (rate, expected) => {
    expect(mcpForHundred(rate)).toBe(expected);
  });

  it('accepts what the server accepts', () => {
    for (const rate of ['0', '-1', '1,5', '1000001', '1.12345678901', '.5', ''])
      expect(validMcpRate(rate)).toBe(false);
    expect(validMcpRate('1000000')).toBe(true);
    for (const number of [
      '1234',
      '12  345',
      '-12345',
      '12345-',
      '1'.repeat(35),
    ])
      expect(validAccountNumber(number)).toBe(false);
    expect(validAccountNumber('12-345 67A')).toBe(true);
  });
});
