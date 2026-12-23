import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminApp, createAdminMemoryRouter } from './admin-app.js';
import { adminApi } from './admin-api.js';
import { json, mockMarketConfigApi } from './test/market-config-mock.js';

const LIST = '/admin/access/admin-users';
const all = [
  'admin.user.read',
  'admin.user.manage',
  'rbac.role.read',
  'rbac.role.assign',
  'rbac.permission.read',
  'rbac.market.read',
  'rbac.market.grant',
];
const roles = [
  { id: 'r-super', code: 'SUPER_ADMIN', name: 'x', permissions: ['a.read'] },
  { id: 'r-kyc', code: 'KYC_REVIEWER', name: 'x', permissions: ['b.write'] },
];
const markets = [
  { id: 'm-my', code: 'MY', name: 'Malaysia' },
  { id: 'm-sg', code: 'SG', name: 'Singapore' },
];
const person = {
  id: 'staff-1',
  account_id: 'account-9',
  email: 'mei@example.com',
  display_name: 'Mei',
  status: 'ACTIVE',
  updated_at: '2026-12-23T01:02:03.004Z',
  mfa_enrolled: false,
};

interface Sent {
  method: string;
  path: string;
  body: Record<string, unknown>;
  headers: Headers;
}

/** The shell mock, with the staff endpoints answered first. */
function mockStaffApi({
  permissions = all,
  refuse,
}: {
  permissions?: string[];
  refuse?: { status: number; code: string };
} = {}) {
  const { fetchSpy } = mockMarketConfigApi({ permissions });
  const shell = fetchSpy.getMockImplementation()!;
  const sent: Sent[] = [];
  fetchSpy.mockImplementation(async (input, init) => {
    const path = String(input).replace(/^.*\/api\/v1/u, '');
    const method = init?.method ?? 'GET';
    const access =
      /^\/admin\/(users|roles|permissions|access)/u.test(path) ||
      path.endsWith('/step-up/challenge');
    if (access && method !== 'GET')
      sent.push({
        method,
        path,
        body: JSON.parse(String(init?.body ?? '{}')) as Sent['body'],
        headers: new Headers(init?.headers),
      });
    if (path === '/admin/users?limit=100')
      return json({
        items: [
          { ...person, role_codes: ['KYC_REVIEWER'], market_codes: ['MY'] },
          {
            ...person,
            id: 'staff-2',
            display_name: 'Old',
            email: 'old@example.com',
            status: 'SUSPENDED',
            role_codes: [],
            market_codes: ['SG'],
          },
        ],
      });
    if (path === '/admin/roles') return json({ items: roles });
    if (path === '/admin/permissions')
      return json({
        items: [
          { code: 'a.read', description: 'See A.', owner: 'One' },
          {
            code: 'b.write',
            description: 'Change B.',
            owner: 'Two',
            stepUpRequired: true,
          },
        ],
      });
    if (path === '/admin/access/markets') return json({ items: markets });
    if (path === '/admin/users/staff-1')
      return json({
        ...person,
        roles: [{ id: 'r-kyc', code: 'KYC_REVIEWER' }],
        market_grants: [
          { marketId: 'm-my', code: 'MY', revokedAt: null },
          { marketId: 'm-sg', code: 'SG', revokedAt: '2026-01-01T00:00:00Z' },
        ],
      });
    if (path === '/admin/users/account-lookup')
      return json({
        account_id: 'account-7',
        email: 'new@example.com',
        status: 'ACTIVE',
        is_admin: false,
      });
    if (path.startsWith('/admin/users'))
      return refuse
        ? json({ error: { code: refuse.code, message: 'no' } }, refuse.status)
        : json({ id: 'done' });
    return shell(input, init);
  });
  return sent;
}

async function open(path: string) {
  render(<AdminApp router={createAdminMemoryRouter([path])} />);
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
  await screen.findByText('Bryan Admin');
}

const click = async (name: string) =>
  userEvent.click(await screen.findByRole('button', { name }));

/** Give the reason and the code that every change asks for. */
async function approve() {
  const next = await screen.findByRole('button', { name: 'Continue' });
  expect(next).toBeDisabled();
  await userEvent.type(screen.getByLabelText('Reason'), 'New job in KYC');
  await userEvent.click(next);
  await userEvent.type(
    await screen.findByLabelText('Authentication code'),
    '654321',
  );
  await click('Confirm and save');
}

beforeEach(() => {
  adminApi.onSessionExpired = null;
  adminApi.clearSession();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Staff pages', () => {
  it('lists staff and finds one by name or email', async () => {
    mockStaffApi();
    await open(LIST);
    const row = (await screen.findByText('mei@example.com')).closest('tr')!;
    for (const text of ['Active', 'KYC Reviewer', 'MY', 'Not set up'])
      expect(within(row).getByText(text)).toBeInTheDocument();
    await userEvent.type(
      screen.getByLabelText('Search staff by name or email'),
      'OLD@',
    );
    expect(screen.queryByText('mei@example.com')).not.toBeInTheDocument();
    expect(screen.getByText('No role')).toBeInTheDocument();
    expect((await axe.run(document.body)).violations).toEqual([]);
  });

  it('adds an existing account after a reason and a code', async () => {
    const sent = mockStaffApi();
    await open(LIST);
    await userEvent.type(
      await screen.findByLabelText('Account email'),
      'new@example.com',
    );
    await click('Find account');
    await userEvent.type(
      await screen.findByLabelText('Name shown in Admin'),
      'New Person',
    );
    await click('Add as staff');
    await approve();
    expect(await screen.findByText(/New Person was added/u)).toBeVisible();
    expect(sent.map(({ path }) => path)).toEqual([
      '/admin/users/account-lookup',
      '/auth/admin/mfa/step-up/challenge',
      '/admin/users',
    ]);
    expect(sent[1]!.body).toEqual({
      action_class: 'admin.user.manage',
      target: 'account-7',
    });
    expect(sent[2]!.body).toEqual({
      account_id: 'account-7',
      display_name: 'New Person',
      reason: 'New job in KYC',
    });
    expect(sent[2]!.headers.get('x-step-up-token')).toBe('market-step-up');
    expect(sent[2]!.headers.get('idempotency-key')).toBeTruthy();
  });

  it.each([
    {
      button: 'Suspend',
      method: 'PATCH',
      path: '/admin/users/staff-1/status',
      check: { action_class: 'admin.user.manage', target: 'staff-1' },
      body: { status: 'SUSPENDED', expected_updated_at: person.updated_at },
    },
    {
      button: 'Remove KYC Reviewer',
      method: 'DELETE',
      path: '/admin/users/staff-1/roles/r-kyc',
      check: { action_class: 'rbac.role.assign', target: 'staff-1:r-kyc' },
      body: {},
    },
    {
      pick: ['Add a role', 'r-super'],
      button: 'Give role',
      method: 'POST',
      path: '/admin/users/staff-1/roles',
      check: { action_class: 'rbac.role.assign', target: 'staff-1:r-super' },
      body: { role_id: 'r-super' },
    },
    {
      button: 'Remove Malaysia',
      method: 'DELETE',
      path: '/admin/users/staff-1/market-grants/m-my',
      check: { action_class: 'rbac.market.grant', target: 'staff-1:m-my' },
      body: {},
    },
    {
      pick: ['Add a market', 'm-sg'],
      button: 'Give market',
      method: 'POST',
      path: '/admin/users/staff-1/market-grants',
      check: { action_class: 'rbac.market.grant', target: 'staff-1:m-sg' },
      body: { market_id: 'm-sg' },
    },
  ])('$button is checked for that person and sent once', async (change) => {
    const sent = mockStaffApi();
    await open(`${LIST}/staff-1`);
    if (change.pick)
      await userEvent.selectOptions(
        await screen.findByLabelText(change.pick[0]!),
        change.pick[1]!,
      );
    await click(change.button);
    await approve();
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[0]!.body).toEqual(change.check);
    expect(sent[1]).toMatchObject({ method: change.method, path: change.path });
    expect(sent[1]!.body).toEqual({ ...change.body, reason: 'New job in KYC' });
  });

  it('explains why the last Super Admin cannot be suspended', async () => {
    mockStaffApi({ refuse: { status: 409, code: 'LAST_SUPER_ADMIN' } });
    await open(`${LIST}/staff-1`);
    await click('Suspend');
    await approve();
    expect(
      await screen.findByText(/last active Super Admin.*Nothing was saved/u),
    ).toBeVisible();
    expect((await axe.run(document.body)).violations).toEqual([]);
  });

  it('shows what each role may do and who works in a market', async () => {
    mockStaffApi();
    await open('/admin/access/roles');
    expect(await screen.findByText('Super Admin')).toBeInTheDocument();
    expect(
      screen.getByText('Change B. Needs an authenticator code.'),
    ).toBeInTheDocument();
    cleanup();
    adminApi.clearSession();
    await open('/admin/access/markets');
    expect(await screen.findByText('Mei')).toBeInTheDocument();
    // Suspended staff cannot work anywhere.
    expect(screen.getByText('Nobody may work in this market.')).toBeVisible();
  });

  it('offers no change without the permission or on a phone', async () => {
    const buttons = () =>
      screen.queryAllByRole('button', { name: /suspend|remove|give|find/iu });
    mockStaffApi({
      permissions: all.filter((code) => !/manage|assign|grant/u.test(code)),
    });
    await open(`${LIST}/staff-1`);
    expect(await screen.findByText('mei@example.com')).toBeInTheDocument();
    expect(buttons()).toHaveLength(0);
    cleanup();
    adminApi.clearSession();
    vi.restoreAllMocks();
    mockStaffApi();
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query) =>
        ({
          matches: false,
          media: query,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        }) as unknown as MediaQueryList,
    );
    await open(`${LIST}/staff-1`);
    expect(await screen.findByText('View only')).toBeInTheDocument();
    expect(buttons()).toHaveLength(0);
  });
});
