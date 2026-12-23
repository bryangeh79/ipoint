/** Staff, roles and market access (D-098) on a private PostgreSQL database. */
import { randomUUID } from 'node:crypto';
import supertest from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  sha256,
  startSaleTestbed,
  type Admin,
  type Market,
  type SaleTestbed,
} from '../transaction/__tests__/sale-ledger.helpers.js';

const REASON = 'Staff access check';

describe('Staff access (real PostgreSQL)', () => {
  let bed: SaleTestbed;
  let market: Market;
  let boss: Admin;
  let second: Admin;

  beforeAll(async () => {
    bed = await startSaleTestbed();
    market = await bed.createMarket();
  });

  beforeEach(async () => {
    await bed.rows(
      "UPDATE admin_users SET status = 'SUSPENDED' WHERE status = 'ACTIVE'",
      [],
    );
    boss = await bed.createAdmin(market, 'SUPER_ADMIN');
    second = await bed.createAdmin(market, 'SUPER_ADMIN');
  });

  afterAll(async () => {
    await bed?.stop();
  });

  it('adds an existing account as staff, once', async () => {
    const accountId = await bed.createAccount();
    const [account] = await bed.rows<{ email: string }>(
      'SELECT email FROM accounts WHERE id = $1',
      [accountId],
    );
    const lookup = () =>
      call('post', 'users/account-lookup', {
        email: account!.email.toUpperCase(),
      });
    expect((await lookup().expect(200)).body).toMatchObject({
      account_id: accountId,
      status: 'ACTIVE',
      is_admin: false,
    });
    await call('post', 'users/account-lookup', {
      email: 'nobody@example.com',
    }).expect(404);

    const body = { account_id: accountId, display_name: 'New staff' };
    const tokens = [
      await grant(boss, 'admin.user.manage', accountId),
      await grant(boss, 'admin.user.manage', accountId),
    ];
    const results = await Promise.all(
      tokens.map((token) => call('post', 'users', body, { token })),
    );
    expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
    expect((await lookup()).body).toMatchObject({ is_admin: true });
    const created = results.find((result) => result.status === 201)!;
    expect(
      await audits('admin.user.created', (created.body as { id: string }).id),
    ).toBe(1);
  });

  it('suspends and restores staff, ending the old sign-in', async () => {
    const staff = await bed.createAdmin(market, 'OPERATIONS_ADMIN');
    await signedIn(staff, true);
    await setStatus(staff, 'SUSPENDED').then((r) => expect(r.status).toBe(200));
    await signedIn(staff, false);
    await setStatus(staff, 'ACTIVE').then((r) => expect(r.status).toBe(200));
    await signedIn(staff, false);
    expect(await detail(staff)).toMatchObject({
      status: 'ACTIVE',
      mfa_enrolled: true,
      roles: [{ code: 'OPERATIONS_ADMIN' }],
      market_grants: [{ marketId: market.id, revokedAt: null }],
    });
  });

  it('needs a fresh check and refuses a page that is out of date', async () => {
    const staff = await bed.createAdmin(market, 'OPERATIONS_ADMIN');
    const before = await detail(staff);
    const path = `users/${staff.adminUserId}/status`;
    const body = {
      status: 'SUSPENDED',
      expected_updated_at: before.updated_at,
    };
    await call('patch', path, body).expect(403);
    const other = await grant(boss, 'admin.user.manage', second.adminUserId);
    await call('patch', path, body, { token: other }).expect(403);
    await setStatus(staff, 'SUSPENDED');
    const token = await grant(boss, 'admin.user.manage', staff.adminUserId);
    const late = await call('patch', path, body, { token }).expect(409);
    expect(late.body).toMatchObject({
      error: { code: 'VERSION_CONFLICT' },
    });
  });

  it.each(['SUSPENDED', 'ARCHIVED'] as const)(
    'never leaves iPoint without a Super Admin (%s)',
    async (status) => {
      expect((await setStatus(second, status)).status).toBe(200);
      const refused = await setStatus(boss, status);
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({
        error: { code: 'LAST_SUPER_ADMIN' },
      });
      expect((await removeRole(boss, 'SUPER_ADMIN', boss)).body).toMatchObject({
        error: { code: 'LAST_SUPER_ADMIN' },
      });
      await signedIn(boss, true);
      // Restoring or adding another Super Admin makes the change possible.
      const next = await bed.createAdmin(market, 'SUPER_ADMIN');
      expect((await setStatus(boss, status, next)).status).toBe(200);
    },
  );

  it('does not count a Super Admin whose account is locked', async () => {
    await bed.rows("UPDATE accounts SET status = 'LOCKED' WHERE id = $1", [
      second.accountId,
    ]);
    expect((await setStatus(boss, 'SUSPENDED')).body).toMatchObject({
      error: { code: 'LAST_SUPER_ADMIN' },
    });
  });

  it.each([
    ['suspend', 'suspend'],
    ['suspend', 'remove'],
    ['remove', 'remove'],
  ])(
    'keeps one when two Super Admins act on each other at once (%s, %s)',
    async (first, other) => {
      const act = (kind: string, target: Admin, by: Admin) =>
        kind === 'suspend'
          ? setStatus(target, 'SUSPENDED', by)
          : removeRole(target, 'SUPER_ADMIN', by);
      for (let round = 0; round < 5; round += 1) {
        await bed.rows(
          "UPDATE admin_users SET status = 'SUSPENDED' WHERE status = 'ACTIVE'",
          [],
        );
        const a = await bed.createAdmin(market, 'SUPER_ADMIN');
        const b = await bed.createAdmin(market, 'SUPER_ADMIN');
        const results = await Promise.all([act(first, b, a), act(other, a, b)]);
        const done = results.filter((result) => result.status === 200);
        expect(done).toHaveLength(1);
        expect(await superAdmins()).toBe(1);
      }
    },
  );

  it('gives and takes a role; without any role the sign-in ends', async () => {
    const staff = await bed.createAdmin(market, 'OPERATIONS_ADMIN');
    const open = await grant(staff, 'merchant.suspend', 'anything');
    expect((await giveRole(staff, 'FINANCE_APPROVER')).status).toBe(200);
    // A check made before the change no longer counts, the sign-in does.
    const [used] = await bed.rows<{ revoked_at: Date | null }>(
      'SELECT revoked_at FROM admin_step_up_grants WHERE grant_hash = $1',
      [sha256(open)],
    );
    expect(used!.revoked_at).not.toBeNull();
    await signedIn(staff, true);
    expect((await giveRole(staff, 'FINANCE_OPERATOR')).status).toBe(409);
    expect((await removeRole(staff, 'FINANCE_APPROVER')).body).toMatchObject({
      revoked: true,
    });
    expect((await removeRole(staff, 'FINANCE_APPROVER')).body).toMatchObject({
      revoked: false,
    });
    await signedIn(staff, true);
    await removeRole(staff, 'OPERATIONS_ADMIN');
    await signedIn(staff, false);
  });

  it('gives a role once when it is sent several times at once', async () => {
    const staff = await bed.createAdmin(market, 'OPERATIONS_ADMIN');
    const results = await Promise.all(
      [1, 2, 3].map(() => giveRole(staff, 'FINANCE_APPROVER')),
    );
    expect(results.map((result) => result.status)).toEqual([200, 200, 200]);
    expect(await audits('rbac.role.assign', staff.adminUserId)).toBe(1);
  });

  it('never gives two roles that may not be held together', async () => {
    for (let round = 0; round < 5; round += 1) {
      const staff = await bed.createAdmin(market, 'OPERATIONS_ADMIN');
      const results = await Promise.all([
        giveRole(staff, 'FINANCE_APPROVER'),
        giveRole(staff, 'FINANCE_OPERATOR'),
      ]);
      expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    }
  });

  it('refuses a role for staff who are archived or unknown', async () => {
    const staff = await bed.createAdmin(market, 'OPERATIONS_ADMIN');
    await setStatus(staff, 'ARCHIVED');
    expect((await giveRole(staff, 'FINANCE_APPROVER')).body).toMatchObject({
      error: { code: 'ADMIN_ACCOUNT_ARCHIVED' },
    });
    const unknown = { ...staff, adminUserId: randomUUID() };
    expect((await giveRole(unknown, 'FINANCE_APPROVER')).status).toBe(404);
  });

  it('gives and takes a market without ending the sign-in', async () => {
    const other = await bed.createMarket();
    const listed = await call('get', 'access/markets').expect(200);
    expect(
      (listed.body as { items: { id: string }[] }).items.map(({ id }) => id),
    ).toEqual(expect.arrayContaining([market.id, other.id]));
    const staff = await bed.createAdmin(market, 'OPERATIONS_ADMIN');
    const path = `users/${staff.adminUserId}/market-grants`;
    await call(
      'post',
      path,
      { market_id: other.id },
      {
        token: await grant(
          boss,
          'rbac.market.grant',
          `${staff.adminUserId}:${other.id}`,
        ),
      },
    ).expect(200);
    expect(((await detail(staff)).market_grants as unknown[]).length).toBe(2);
    await call(
      'delete',
      `${path}/${market.id}`,
      {},
      {
        token: await grant(
          boss,
          'rbac.market.grant',
          `${staff.adminUserId}:${market.id}`,
        ),
      },
    ).expect(200);
    await signedIn(staff, true);
    const [session] = await bed.rows<{ current_admin_market_id: null }>(
      'SELECT current_admin_market_id FROM sessions WHERE id = $1',
      [staff.sessionId],
    );
    expect(session!.current_admin_market_id).toBeNull();
  });

  it.each([
    'OPERATIONS_ADMIN',
    'FINANCE_OPERATOR',
    'FINANCE_APPROVER',
    'SUPPORT_READONLY_AUDITOR',
  ])('is closed to %s', async (role) => {
    const staff = await bed.createAdmin(market, role);
    const as = { as: staff };
    for (const path of [
      'users',
      `users/${boss.adminUserId}`,
      'roles',
      'permissions',
      'access/markets',
    ])
      expect((await call('get', path, undefined, as)).status, path).toBe(403);
    await call('post', 'users/account-lookup', { email: 'a@b.co' }, as).expect(
      403,
    );
    for (const [permission, run] of [
      ['admin.user.manage', () => setStatus(second, 'SUSPENDED', staff)],
      ['rbac.role.assign', () => giveRole(staff, 'SUPER_ADMIN', staff)],
    ] as const)
      expect((await run()).status, permission).toBe(403);
  });

  // ─── Helpers ──────────────────────────────────────────────────────────

  function call(
    method: 'get' | 'post' | 'patch' | 'delete',
    path: string,
    body?: object,
    options: { as?: Admin; token?: string } = {},
  ) {
    const request = supertest(bed.app.getHttpServer())
      [method](`/api/v1/admin/${path}`)
      .set({
        authorization: `Bearer ${(options.as ?? boss).token}`,
        'idempotency-key': randomUUID(),
        ...(options.token ? { 'x-step-up-token': options.token } : {}),
      });
    if (!body) return request;
    return request.send(
      path.endsWith('account-lookup') ? body : { reason: REASON, ...body },
    );
  }

  /** A completed identity check for one action on one target. */
  async function grant(by: Admin, action: string, target: string) {
    const token = `step-up-${randomUUID()}`;
    await bed.rows(
      `INSERT INTO admin_step_up_grants
        (grant_hash, session_id, admin_user_id, factor_id, action_class,
         target_hash, expires_at)
       SELECT $1, $2, $3, id, $4, $5, now() + interval '5 minutes'
         FROM admin_mfa_factors WHERE admin_user_id = $3`,
      [sha256(token), by.sessionId, by.adminUserId, action, sha256(target)],
    );
    return token;
  }

  async function setStatus(target: Admin, status: string, by = boss) {
    const [row] = await bed.rows<{ updated_at: Date }>(
      'SELECT updated_at FROM admin_users WHERE id = $1',
      [target.adminUserId],
    );
    return call(
      'patch',
      `users/${target.adminUserId}/status`,
      { status, expected_updated_at: row!.updated_at.toISOString() },
      {
        as: by,
        token: await grant(by, 'admin.user.manage', target.adminUserId),
      },
    );
  }

  async function roleId(code: string) {
    const [role] = await bed.rows<{ id: string }>(
      'SELECT id FROM roles WHERE code = $1',
      [code],
    );
    return role!.id;
  }

  async function giveRole(target: Admin, code: string, by = boss) {
    const id = await roleId(code);
    return call(
      'post',
      `users/${target.adminUserId}/roles`,
      { role_id: id },
      {
        as: by,
        token: await grant(
          by,
          'rbac.role.assign',
          `${target.adminUserId}:${id}`,
        ),
      },
    );
  }

  async function removeRole(target: Admin, code: string, by = boss) {
    const id = await roleId(code);
    return call(
      'delete',
      `users/${target.adminUserId}/roles/${id}`,
      {},
      {
        as: by,
        token: await grant(
          by,
          'rbac.role.assign',
          `${target.adminUserId}:${id}`,
        ),
      },
    );
  }

  async function detail(target: Admin) {
    const { body } = await call('get', `users/${target.adminUserId}`).expect(
      200,
    );
    return body as Record<string, unknown>;
  }

  async function signedIn(staff: Admin, expected: boolean) {
    const { status } = await supertest(bed.app.getHttpServer())
      .get('/api/v1/admin/sessions/current')
      .set({ authorization: `Bearer ${staff.token}` });
    expect(status).toBe(expected ? 200 : 401);
  }

  async function superAdmins() {
    const [found] = await bed.rows<{ n: number }>(
      `SELECT count(*)::int n FROM admin_users u
         JOIN role_assignments a ON a.admin_user_id = u.id AND a.revoked_at IS NULL
         JOIN roles r ON r.id = a.role_id AND r.code = 'SUPER_ADMIN'
        WHERE u.status = 'ACTIVE'`,
      [],
    );
    return found!.n;
  }

  async function audits(action: string, entityId: string) {
    const [found] = await bed.rows<{ n: number }>(
      'SELECT count(*)::int n FROM audit_logs WHERE action = $1 AND entity_id = $2',
      [action, entityId],
    );
    return found!.n;
  }
});
