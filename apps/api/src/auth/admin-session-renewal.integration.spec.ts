/**
 * Renewing an Admin sign-in keeps the selected market only while the admin may
 * still use it, and never renews a pending identity check.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { migrate } from '@ipoint/database';
import { seedFoundation } from '@ipoint/database/seeds/foundation';
import type { Server } from 'node:http';
import supertest from 'supertest';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { AppModule } from '../app.module.js';
import { configureApplication } from '../app.setup.js';
import { DatabaseService } from '../database/database.service.js';
import { AccessAdministrationService } from '../platform-access/access-administration.service.js';
import { encryptTotpSecret, totpCode } from './admin-mfa.crypto.js';
import { AUTH_RATE_LIMITER } from './auth.constants.js';
import { AuthService } from './auth.service.js';
import type { AuthTokens } from './auth.types.js';
import type { InMemoryRateLimiter } from './rate-limit.port.js';
import { hashOpaqueToken } from './secret-tokens.js';

const databaseUrl = process.env['DATABASE_URL'];
const PEPPER = 'admin-session-renewal-integration-pepper-32-characters';
const SECRET = Buffer.from('renewal-factor-secret', 'utf8');

interface Admin {
  accountId: string;
  id: string;
}

interface SessionRow {
  id: string;
  market: string | null;
  selectedAt: Date | null;
  version: number;
  revokedAt: Date | null;
}

describe.skipIf(!databaseUrl)('Admin sign-in renewal (real PostgreSQL)', () => {
  let app: INestApplication;
  let server: Server;
  let database: DatabaseService;
  let auth: AuthService;
  let access: AccessAdministrationService;
  let admin: Admin;
  let marketId: string;
  let session: AuthTokens;

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', databaseUrl ?? '');
    vi.stubEnv(
      'REDIS_URL',
      process.env['REDIS_URL'] ?? 'redis://localhost:6379',
    );
    vi.stubEnv('AUTH_OTP_PEPPER', PEPPER);
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('LOG_LEVEL', 'silent');
    vi.stubEnv('REDEMPTION_VOUCHER_ENCRYPTION_KEY', '11'.repeat(32));
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = module.createNestApplication();
    configureApplication(app, {
      enableShutdownHooks: false,
      scanSwaggerRoutes: false,
    });
    await app.init();
    server = app.getHttpServer() as Server;
    database = app.get(DatabaseService);
    auth = app.get(AuthService);
    access = app.get(AccessAdministrationService);
    await migrate(database.pool);
    await seedFoundation(database.db);
  });

  afterAll(async () => {
    await app?.close();
    vi.unstubAllEnvs();
  });

  beforeEach(async () => {
    app.get<InMemoryRateLimiter>(AUTH_RATE_LIMITER).clear();
    admin = await createAdmin();
    marketId = await createMarket();
    await grant(marketId);
    session = await signIn();
  });

  describe('selected market', () => {
    it('keeps the market, when it was selected and its version', async () => {
      await selectMarket(session, marketId, 1);
      const before = await row(session);
      const renewed = await renew(session);
      const after = await row(renewed);

      expect(after.id).not.toBe(before.id);
      expect(after).toMatchObject({
        market: marketId,
        selectedAt: before.selectedAt,
        version: 2,
        revokedAt: null,
      });
      expect((await row(session)).revokedAt).toBeInstanceOf(Date);
      await readMarket(renewed, marketId).expect(200);

      const again = await renew(renewed);
      expect(await row(again)).toMatchObject({ market: marketId, version: 2 });
    });

    it('still refuses a page that holds an older version', async () => {
      const other = await createMarket();
      await grant(other);
      await selectMarket(session, marketId, 1);
      await selectMarket(session, other, 2);
      const renewed = await renew(session);

      const stale = await putMarket(renewed, marketId, 2).expect(409);
      expect(code(stale)).toBe('MARKET_CONTEXT_MISMATCH');
      expect(await row(renewed)).toMatchObject({ market: other, version: 3 });
      await selectMarket(renewed, marketId, 3);
    });

    it('drops a market whose access was revoked', async () => {
      await selectMarket(session, marketId, 1);
      // Only the grant changes, as if the session cleanup had not happened.
      await database.pool.query(
        `UPDATE market_access SET revoked_at = now()
          WHERE admin_user_id = $1 AND market_id = $2`,
        [admin.id, marketId],
      );
      await expectReselection(await renew(session));
    });

    it('drops a market that is no longer active', async () => {
      await selectMarket(session, marketId, 1);
      await database.pool.query(
        `UPDATE markets SET status = 'INACTIVE' WHERE id = $1`,
        [marketId],
      );
      await expectReselection(await renew(session));
    });

    it('does not keep a market through a revocation that is still committing', async () => {
      await selectMarket(session, marketId, 1);
      const revoking = await database.pool.connect();
      try {
        await revoking.query('BEGIN');
        await revoking.query(
          `UPDATE market_access SET revoked_at = now()
            WHERE admin_user_id = $1 AND market_id = $2`,
          [admin.id, marketId],
        );
        const renewed = await renew(session);
        await revoking.query('COMMIT');
        await expectReselection(renewed);
      } finally {
        revoking.release();
      }
    });

    it('ends with no market when access is revoked at the same moment', async () => {
      for (let round = 0; round < 10; round += 1) {
        const market = await createMarket();
        await grant(market);
        const current = await signIn();
        await selectMarket(current, market, 1);
        const [renewed] = await Promise.all([
          renew(current),
          access.revokeMarketAccess(admin.id, market, {
            adminUserId: admin.id,
            reason: 'Test',
          }),
        ]);
        const after = await row(renewed);
        expect(after.market).toBeNull();
        expect(after.version).toBeGreaterThan(2);
      }
    });

    it('selects nothing for a session that had no market', async () => {
      const renewed = await renew(session);
      expect(await row(renewed)).toMatchObject({ market: null, version: 1 });
    });

    it('starts a new sign-in without a market', async () => {
      await selectMarket(session, marketId, 1);
      expect(await row(await signIn())).toMatchObject({
        market: null,
        version: 1,
      });
    });

    it('leaves member and merchant renewals without a market', async () => {
      const email = `${randomUUID()}@example.com`;
      const [account] = await rows<{ id: string }>(
        `INSERT INTO accounts (public_id, email, account_country, status)
         VALUES ($1,$2,'MY','ACTIVE') RETURNING id`,
        [`acct_${randomUUID()}`, email],
      );
      await auth.setPassword(account!.id, 'Renewal-Test-Password-123!');
      const renewed = await renew(
        await auth.login(email, 'Renewal-Test-Password-123!'),
      );
      expect(await row(renewed)).toMatchObject({
        market: null,
        version: 1,
        revokedAt: null,
      });
    });
  });

  describe('refresh token', () => {
    it('is accepted once and ends the whole sign-in when reused', async () => {
      await selectMarket(session, marketId, 1);
      const renewed = await renew(session);
      const reused = await refresh(session).expect(401);
      expect(code(reused)).toBe('SESSION_REUSE_DETECTED');
      const ended = await readMarket(renewed, marketId).expect(401);
      expect(code(ended)).toBe('SESSION_REVOKED');
    });

    it('creates one session when two renewals race', async () => {
      await selectMarket(session, marketId, 1);
      const results = await Promise.all([refresh(session), refresh(session)]);
      expect(results.map(({ status }) => status).sort()).toEqual([200, 401]);
      const [created] = await rows<{ count: number }>(
        `SELECT count(*)::int AS count FROM sessions
          WHERE family_id = (SELECT family_id FROM sessions WHERE refresh_token_hash = $1)`,
        [hashOpaqueToken(session.refreshToken)],
      );
      expect(created!.count).toBe(2);
    });
  });

  describe('identity check', () => {
    it('says why a check from before the renewal cannot finish, without spending the code', async () => {
      await selectMarket(session, marketId, 1);
      const challenge = await beginCheck(session);
      const renewed = await renew(session);
      const authenticatorCode = totpCode(
        SECRET,
        Math.floor(Date.now() / 30_000),
      );

      const refused = await verify(renewed, challenge, authenticatorCode);
      expect(refused.status).toBe(409);
      expect(code(refused)).toBe('MFA_CHALLENGE_SESSION_CHANGED');
      expect(await factorState()).toEqual({ failures: 0, counter: null });
      expect(
        await rows(
          `SELECT 1 FROM admin_step_up_grants WHERE admin_user_id = $1`,
          [admin.id],
        ),
      ).toEqual([]);

      const fresh = await beginCheck(renewed);
      expect((await verify(renewed, fresh, authenticatorCode)).status).toBe(
        200,
      );
    });

    it('does not accept another admin’s check or touch its attempts', async () => {
      const challenge = await beginCheck(session);
      const owner = admin;
      admin = await createAdmin();
      const stranger = await signIn();
      const refused = await verify(
        stranger,
        challenge,
        totpCode(SECRET, Math.floor(Date.now() / 30_000)),
      );
      expect(refused.status).toBe(401);
      expect(code(refused)).toBe('MFA_CHALLENGE_FAILED');
      admin = owner;
      expect(await factorState()).toEqual({ failures: 0, counter: null });
    });

    it.each([
      ['ahead of', 2_000],
      ['behind', -2_000],
    ])(
      'accepts a right code when the API clock runs %s the database',
      async (_, skew) => {
        const challenge = await beginCheck(session);
        vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(Date.now() + skew);
        try {
          const accepted = await verify(
            session,
            challenge,
            totpCode(SECRET, Math.floor(Date.now() / 30_000)),
          );
          expect(accepted.status).toBe(200);
          const [issued] = await rows<{ expiresAt: Date; minutes: number }>(
            `SELECT expires_at AS "expiresAt",
                    extract(epoch FROM expires_at - issued_at)::float / 60 AS minutes
               FROM admin_step_up_grants WHERE admin_user_id = $1`,
            [admin.id],
          );
          expect(issued!.minutes).toBe(10);
          expect((accepted.body as { expires_at: string }).expires_at).toBe(
            issued!.expiresAt.toISOString(),
          );
        } finally {
          vi.useRealTimers();
        }
      },
    );

    it('never lets a check outlast the sign-in', async () => {
      await rows(
        `UPDATE sessions SET absolute_expires_at = now() + interval '3 minutes',
                idle_expires_at = now() + interval '2 minutes'
          WHERE admin_user_id = $1`,
        [admin.id],
      );
      const accepted = await verify(
        session,
        await beginCheck(session),
        totpCode(SECRET, Math.floor(Date.now() / 30_000)),
      );
      expect(accepted.status).toBe(200);
      const [issued] = await rows<{ same: boolean }>(
        `SELECT g.expires_at = s.absolute_expires_at AS same
           FROM admin_step_up_grants g JOIN sessions s ON s.id = g.session_id
          WHERE g.admin_user_id = $1`,
        [admin.id],
      );
      expect(issued!.same).toBe(true);
    });

    it('counts a wrong code once and still locks after five', async () => {
      const challenge = await beginCheck(session);
      const good = totpCode(SECRET, Math.floor(Date.now() / 30_000));
      const wrong = good === '000000' ? '000001' : '000000';
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        const refused = await verify(session, challenge, wrong);
        expect(refused.status).toBe(401);
        expect(code(refused)).toBe('MFA_CHALLENGE_FAILED');
        expect((await factorState()).failures).toBe(attempt);
      }
      expect((await verify(session, challenge, good)).status).toBe(429);
    });
  });

  async function rows<T extends object>(text: string, values: unknown[] = []) {
    return (await database.pool.query<T>(text, values)).rows;
  }

  async function createAdmin(): Promise<Admin> {
    const [account] = await rows<{ id: string }>(
      `INSERT INTO accounts (public_id, email, account_country, status)
       VALUES ($1,$2,'MY','ACTIVE') RETURNING id`,
      [`acct_${randomUUID()}`, `${randomUUID()}@example.com`],
    );
    const [created] = await rows<{ id: string }>(
      `INSERT INTO admin_users (account_id, display_name, status)
       VALUES ($1,'Renewal Admin','ACTIVE') RETURNING id`,
      [account!.id],
    );
    await rows(
      `INSERT INTO role_assignments (admin_user_id, role_id)
       SELECT $1, id FROM roles WHERE code = 'SUPER_ADMIN'`,
      [created!.id],
    );
    const factorId = randomUUID();
    const encrypted = encryptTotpSecret(
      SECRET,
      PEPPER,
      account!.id,
      created!.id,
      factorId,
    );
    await rows(
      `INSERT INTO admin_mfa_factors
        (id, account_id, admin_user_id, secret_ciphertext, secret_nonce,
         secret_auth_tag, key_id, algorithm, status, confirmed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'ACTIVE',now())`,
      [
        factorId,
        account!.id,
        created!.id,
        encrypted.ciphertext,
        encrypted.nonce,
        encrypted.authTag,
        encrypted.keyId,
        encrypted.algorithm,
      ],
    );
    return { accountId: account!.id, id: created!.id };
  }

  async function createMarket(): Promise<string> {
    const [market] = await rows<{ id: string }>(
      `INSERT INTO markets (code, name, currency_code, timezone, default_locale, status)
       VALUES ($1,'Renewal Market','MYR','Asia/Kuala_Lumpur','en-MY','ACTIVE') RETURNING id`,
      [`R${randomUUID().replaceAll('-', '').slice(0, 7).toUpperCase()}`],
    );
    return market!.id;
  }

  async function grant(market: string) {
    await access.grantMarketAccess(admin.id, market, {
      adminUserId: admin.id,
      reason: 'Test',
    });
  }

  function signIn() {
    return auth.createAdminSession(admin.accountId, admin.id, {});
  }

  function refresh(tokens: AuthTokens) {
    return supertest(server)
      .post('/api/v1/auth/refresh')
      .send({ refresh_token: tokens.refreshToken });
  }

  async function renew(tokens: AuthTokens): Promise<AuthTokens> {
    return (await refresh(tokens).expect(200)).body as AuthTokens;
  }

  function putMarket(tokens: AuthTokens, market: string, version: number) {
    return supertest(server)
      .put('/api/v1/admin/me/current-market')
      .set('authorization', `Bearer ${tokens.accessToken}`)
      .send({ market_id: market, expected_context_version: version });
  }

  async function selectMarket(
    tokens: AuthTokens,
    market: string,
    version: number,
  ) {
    await putMarket(tokens, market, version).expect(200);
  }

  function readMarket(tokens: AuthTokens, market: string) {
    return supertest(server)
      .get(`/api/v1/admin/market-ops/markets/${market}`)
      .set('authorization', `Bearer ${tokens.accessToken}`);
  }

  async function expectReselection(tokens: AuthTokens) {
    expect(await row(tokens)).toMatchObject({
      market: null,
      selectedAt: null,
      version: 3,
      revokedAt: null,
    });
    const refused = await readMarket(tokens, marketId).expect(409);
    expect(code(refused)).toBe('MARKET_SELECTION_REQUIRED');
    const reselected = await putMarket(tokens, marketId, 3).expect(403);
    expect(code(reselected)).toBe('MARKET_ACCESS_DENIED');
  }

  async function row(tokens: AuthTokens): Promise<SessionRow> {
    const [found] = await rows<SessionRow>(
      `SELECT id, current_admin_market_id AS market,
              current_admin_market_selected_at AS "selectedAt",
              market_context_version AS version, revoked_at AS "revokedAt"
         FROM sessions WHERE access_token_hash = $1`,
      [hashOpaqueToken(tokens.accessToken)],
    );
    return found!;
  }

  async function beginCheck(tokens: AuthTokens): Promise<string> {
    const started = await supertest(server)
      .post('/api/v1/auth/admin/mfa/step-up/challenge')
      .set('authorization', `Bearer ${tokens.accessToken}`)
      .send({ action_class: 'market.manage', market_id: marketId })
      .expect(202);
    return (started.body as { step_up_challenge_id: string })
      .step_up_challenge_id;
  }

  function verify(tokens: AuthTokens, challenge: string, value: string) {
    return supertest(server)
      .post('/api/v1/auth/admin/mfa/step-up/verify')
      .set('authorization', `Bearer ${tokens.accessToken}`)
      .send({ challenge_id: challenge, code: value });
  }

  async function factorState() {
    const [factor] = await rows<{ failures: number; counter: string | null }>(
      `SELECT failed_attempts AS failures, last_accepted_counter AS counter
         FROM admin_mfa_factors WHERE admin_user_id = $1`,
      [admin.id],
    );
    return factor!;
  }

  function code(response: { body: unknown }): string | undefined {
    return (response.body as { error?: { code?: string } }).error?.code;
  }
});
