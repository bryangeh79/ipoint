/** Resetting a lost authenticator (P7-S1 B.3, D-098) on a private database. */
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

const RESET = 'admin.mfa.reset';
const CONFIRM = 'admin.mfa.reset.confirm';

describe('Authenticator reset (real PostgreSQL)', () => {
  let bed: SaleTestbed;
  let market: Market;
  let helper: Admin;
  let second: Admin;
  let target: Admin;

  beforeAll(async () => {
    bed = await startSaleTestbed();
    market = await bed.createMarket();
  });

  beforeEach(async () => {
    helper = await bed.createAdmin(market, 'SUPER_ADMIN');
    second = await bed.createAdmin(market, 'SUPER_ADMIN');
    target = await bed.createAdmin(market, 'OPERATIONS_ADMIN');
  });

  afterAll(async () => {
    await bed?.stop();
  });

  it('resets once two Super Admins have each verified', async () => {
    const codeOfTarget = await check(target, 'merchant.suspend', 'x');
    await bed.rows(
      `INSERT INTO admin_mfa_recovery_codes (factor_id, code_hash)
       SELECT id, $2 FROM admin_mfa_factors WHERE admin_user_id = $1`,
      [target.adminUserId, sha256('recovery')],
    );
    const code = await check(second, CONFIRM, target.adminUserId);
    const result = await reset({ code });
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ revokedSessions: 1 });
    expect(await factor()).toBe('REVOKED');
    const [left] = await bed.rows<{ codes: number; checks: number }>(
      `SELECT (SELECT count(*)::int FROM admin_mfa_recovery_codes r
                 JOIN admin_mfa_factors f ON f.id = r.factor_id
                WHERE f.admin_user_id = $1 AND r.revoked_at IS NULL) codes,
              (SELECT count(*)::int FROM admin_step_up_grants
                WHERE grant_hash = $2 AND revoked_at IS NULL) checks`,
      [target.adminUserId, sha256(codeOfTarget)],
    );
    expect(left).toEqual({ codes: 0, checks: 0 });
    expect(await signedIn(target)).toBe(401);
    expect(await signedIn(helper)).toBe(200);
    expect(await signedIn(second)).toBe(200);

    const events = await record();
    expect(events).toEqual([
      {
        helperAdminUserId: helper.adminUserId,
        confirmingAdminUserId: second.adminUserId,
        targetAdminUserId: target.adminUserId,
        reason: 'Phone lost, identity checked',
        caseReference: 'CASE-1',
      },
    ]);
    // The code itself is stored only as a hash.
    const [stored] = await bed.rows<{ n: number }>(
      `SELECT (SELECT count(*) FROM security_events e WHERE e::text LIKE $1)::int
            + (SELECT count(*) FROM audit_logs a WHERE a::text LIKE $1)::int
            + (SELECT count(*) FROM admin_step_up_grants g WHERE g::text LIKE $1)::int n`,
      [`%${code}%`],
    );
    expect(stored!.n).toBe(0);
  });

  it('no longer accepts a typed ID in place of a confirmation', async () => {
    const response = await supertest(bed.app.getHttpServer())
      .post('/api/v1/auth/admin/mfa/reset')
      .set({ authorization: `Bearer ${helper.token}` })
      .send({
        target_admin_user_id: target.adminUserId,
        confirming_admin_user_id: second.adminUserId,
        reason: 'Phone lost, identity checked',
        case_reference: 'CASE-1',
        step_up_token: await check(helper, RESET, target.adminUserId),
      });
    expect(response.status).toBe(400);
    expect(await factor()).toBe('ACTIVE');
  });

  it('refuses a confirmation by anyone but a different Super Admin', async () => {
    const ops = await bed.createAdmin(market, 'OPERATIONS_ADMIN');
    const boss = await bed.createAdmin(market, 'SUPER_ADMIN');
    for (const by of [helper, ops])
      await refused({ code: await check(by, CONFIRM, target.adminUserId) });
    // Not by the person whose authenticator is reset either.
    const result = await reset({
      to: boss,
      code: await check(boss, CONFIRM, boss.adminUserId),
    });
    expect(result.body).toMatchObject({
      error: { code: 'MFA_RESET_NOT_CONFIRMED' },
    });
    expect(await factor(boss)).toBe('ACTIVE');
  });

  it('refuses a reset of oneself and by other roles', async () => {
    const own = await reset({
      to: helper,
      code: await check(second, CONFIRM, helper.adminUserId),
    });
    expect(own.status).toBe(403);
    expect(await factor(helper)).toBe('ACTIVE');
    const ops = await bed.createAdmin(market, 'OPERATIONS_ADMIN');
    const other = await reset({
      by: ops,
      code: await check(second, CONFIRM, target.adminUserId),
    });
    expect(other.status).toBe(403);
    expect(await factor()).toBe('ACTIVE');
  });

  it('keeps each check to its own purpose, person and time', async () => {
    const boss = await bed.createAdmin(market, 'SUPER_ADMIN');
    await refused({ code: `unknown-${randomUUID()}` });
    await refused({ code: await check(second, RESET, target.adminUserId) });
    await refused({ code: await check(second, CONFIRM, boss.adminUserId) });
    await refused({
      code: await check(second, CONFIRM, target.adminUserId, '-1 second'),
    });
    // A confirmation cannot stand in for the helper's own check …
    const code = await check(second, CONFIRM, target.adminUserId);
    const swapped = await reset({
      code,
      own: await check(helper, CONFIRM, target.adminUserId),
    });
    expect(swapped.body).toMatchObject({
      error: { code: 'MFA_STEP_UP_REQUIRED' },
    });
    // … or for another sensitive action on the same person.
    const suspend = await supertest(bed.app.getHttpServer())
      .patch(`/api/v1/admin/users/${target.adminUserId}/status`)
      .set({
        authorization: `Bearer ${second.token}`,
        'idempotency-key': randomUUID(),
        'x-step-up-token': code,
      })
      .send({
        status: 'SUSPENDED',
        expected_updated_at: new Date().toISOString(),
        reason: 'Must be refused',
      });
    expect(suspend.status).toBe(403);
    // After all of that the confirmation is still unused and works once.
    expect((await reset({ code })).status).toBe(200);
    await enrol();
    await refused({ code });
  });

  it.each([
    ['suspended', "UPDATE admin_users SET status = 'SUSPENDED' WHERE id = $1"],
    [
      'without the role',
      'UPDATE role_assignments SET revoked_at = now() WHERE admin_user_id = $1',
    ],
    [
      'signed out',
      'UPDATE sessions SET revoked_at = now() WHERE admin_user_id = $1',
    ],
    [
      'signed out for being idle',
      "UPDATE sessions SET idle_expires_at = now() - interval '1 second' WHERE admin_user_id = $1",
    ],
    [
      'on a locked account',
      "UPDATE accounts SET status = 'LOCKED' WHERE id = (SELECT account_id FROM admin_users WHERE id = $1)",
    ],
  ])('refuses when the second Super Admin is %s', async (_state, change) => {
    const code = await check(second, CONFIRM, target.adminUserId);
    await bed.rows(change, [second.adminUserId]);
    await refused({ code });
  });

  it('still counts after the second Super Admin’s sign-in was renewed', async () => {
    const code = await check(second, CONFIRM, target.adminUserId);
    await bed.rows(
      `WITH old AS (
         UPDATE sessions SET revoked_at = now(), revoke_reason = 'REFRESH_ROTATED'
          WHERE id = $1 RETURNING *)
       INSERT INTO sessions
         (account_id, family_id, access_token_hash, refresh_token_hash,
          access_expires_at, expires_at, actor_purpose, admin_user_id,
          idle_expires_at, absolute_expires_at, family_created_at,
          family_max_expires_at)
       SELECT account_id, family_id, $2, $3, access_expires_at, expires_at,
              actor_purpose, admin_user_id, idle_expires_at,
              absolute_expires_at, family_created_at, family_max_expires_at
         FROM old`,
      [second.sessionId, sha256(randomUUID()), sha256(randomUUID())],
    );
    expect((await reset({ code })).status).toBe(200);
  });

  it('resets once when it is sent several times at once', async () => {
    const code = await check(second, CONFIRM, target.adminUserId);
    const own = [
      await check(helper, RESET, target.adminUserId),
      await check(helper, RESET, target.adminUserId),
    ];
    const results = await Promise.all([
      reset({ code, own: own[0]! }),
      reset({ code, own: own[0]! }),
      reset({ code, own: own[1]! }),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual([200, 403, 403]);
    expect(await record()).toHaveLength(1);
  });

  it('never resets on a confirmation by someone suspended first', async () => {
    for (let round = 0; round < 6; round += 1) {
      const boss = await bed.createAdmin(market, 'SUPER_ADMIN');
      const person = await bed.createAdmin(market, 'OPERATIONS_ADMIN');
      const code = await check(boss, CONFIRM, person.adminUserId);
      const token = await check(helper, 'admin.user.manage', boss.adminUserId);
      const [row] = await bed.rows<{ updated_at: Date }>(
        'SELECT updated_at FROM admin_users WHERE id = $1',
        [boss.adminUserId],
      );
      const [done, suspended] = await Promise.all([
        reset({ to: person, code }),
        supertest(bed.app.getHttpServer())
          .patch(`/api/v1/admin/users/${boss.adminUserId}/status`)
          .set({
            authorization: `Bearer ${helper.token}`,
            'idempotency-key': randomUUID(),
            'x-step-up-token': token,
          })
          .send({
            status: 'SUSPENDED',
            expected_updated_at: row!.updated_at.toISOString(),
            reason: 'At the same moment',
          }),
      ]);
      expect(suspended.status).toBe(200);
      expect([200, 403]).toContain(done.status);
      expect(await factor(person)).toBe(
        done.status === 200 ? 'REVOKED' : 'ACTIVE',
      );
    }
  });

  // ─── Helpers ──────────────────────────────────────────────────────────

  /** A completed identity check, as the verify step stores it. */
  async function check(
    by: Admin,
    action: string,
    on: string,
    lasts = '5 minutes',
  ) {
    const token = `check-${randomUUID()}`;
    await bed.rows(
      `INSERT INTO admin_step_up_grants
        (grant_hash, session_id, admin_user_id, factor_id, action_class,
         target_hash, issued_at, expires_at)
       SELECT $1, $2, $3, id, $4, $5, now() - interval '1 minute',
              now() + $6::interval
         FROM admin_mfa_factors WHERE admin_user_id = $3 LIMIT 1`,
      [sha256(token), by.sessionId, by.adminUserId, action, sha256(on), lasts],
    );
    return token;
  }

  async function reset({
    by = helper,
    to = target,
    code,
    own,
  }: {
    by?: Admin;
    to?: Admin;
    code: string;
    own?: string;
  }) {
    return supertest(bed.app.getHttpServer())
      .post('/api/v1/auth/admin/mfa/reset')
      .set({ authorization: `Bearer ${by.token}` })
      .send({
        target_admin_user_id: to.adminUserId,
        confirmation_code: code,
        reason: 'Phone lost, identity checked',
        case_reference: 'CASE-1',
        step_up_token: own ?? (await check(by, RESET, to.adminUserId)),
      });
  }

  async function refused(input: { code: string }) {
    const result = await reset(input);
    expect(result.status).toBe(403);
    expect(result.body).toMatchObject({
      error: { code: 'MFA_RESET_NOT_CONFIRMED' },
    });
    expect(await factor()).toBe('ACTIVE');
    expect(await signedIn(target)).toBe(200);
  }

  async function factor(of = target) {
    const [row] = await bed.rows<{ status: string }>(
      'SELECT status FROM admin_mfa_factors WHERE admin_user_id = $1',
      [of.adminUserId],
    );
    return row!.status;
  }

  /** The person has set up a new authenticator and signed in again. */
  async function enrol() {
    await bed.rows(
      "UPDATE admin_mfa_factors SET status = 'ACTIVE', revoked_at = NULL WHERE admin_user_id = $1",
      [target.adminUserId],
    );
    await bed.rows('UPDATE sessions SET revoked_at = NULL WHERE id = $1', [
      target.sessionId,
    ]);
  }

  async function signedIn(admin: Admin) {
    const { status } = await supertest(bed.app.getHttpServer())
      .get('/api/v1/admin/sessions/current')
      .set({ authorization: `Bearer ${admin.token}` });
    return status;
  }

  async function record() {
    const found = await bed.rows<{ metadata: unknown }>(
      `SELECT metadata FROM security_events
        WHERE event_type = 'ADMIN_MFA_ASSISTED_RESET'
          AND metadata->>'targetAdminUserId' = $1`,
      [target.adminUserId],
    );
    return found.map(({ metadata }) => metadata);
  }
});
