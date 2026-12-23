import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { migrate } from '@ipoint/database';
import { seedFoundation } from '@ipoint/database/seeds/foundation';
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
import { ConfigService } from '../config/config.service.js';
import { DatabaseService } from '../database/database.service.js';
import { TransactionCommissionOutboxWorker } from '../transaction/transaction-commission-outbox.worker.js';
import { AUTH_RATE_LIMITER } from './auth.constants.js';
import { AuthService } from './auth.service.js';
import type { BrowserSurface } from './browser-session.js';
import { PasswordHasher } from './password-hasher.js';
import type { InMemoryRateLimiter } from './rate-limit.port.js';

const databaseUrl = process.env['DATABASE_URL'];
const origin = 'http://localhost:5173';
const password = 'Original-Password-123!';

interface SignIn {
  cookie: string;
  setCookie: string;
  body: { accessToken: string; accountId: string } & Record<string, unknown>;
}

describe.skipIf(!databaseUrl)('Member and merchant web sign-in', () => {
  let app: INestApplication;
  let server: Server;
  let auth: AuthService;
  let config: ConfigService;
  let database: DatabaseService;
  let rateLimiter: InMemoryRateLimiter;
  let account: { id: string; email: string };

  beforeAll(async () => {
    vi.stubEnv('REDIS_URL', 'redis://localhost:6379');
    vi.stubEnv('AUTH_OTP_PEPPER', 'browser-session-pepper-of-32-characters!');
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('LOG_LEVEL', 'silent');
    const module: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(TransactionCommissionOutboxWorker)
      .useValue({})
      .compile();
    app = module.createNestApplication();
    configureApplication(app, {
      enableShutdownHooks: false,
      scanSwaggerRoutes: false,
    });
    await app.listen(0, '127.0.0.1');
    server = app.getHttpServer() as Server;
    auth = app.get(AuthService);
    config = app.get(ConfigService);
    database = app.get(DatabaseService);
    rateLimiter = app.get(AUTH_RATE_LIMITER);
    await migrate(database.pool);
    await seedFoundation(database.db);
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    vi.unstubAllEnvs();
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    rateLimiter.clear();
    account = await createAccount();
  });

  async function createAccount() {
    const email = `${randomUUID()}@example.com`;
    const inserted = await database.pool.query<{ id: string }>(
      `INSERT INTO accounts (public_id, email, account_country, status)
       VALUES ($1, $2, 'MY', 'ACTIVE') RETURNING id`,
      [`acct_${randomUUID()}`, email],
    );
    const id = inserted.rows[0]!.id;
    await auth.setPassword(id, password);
    return { id, email };
  }

  function post(
    surface: BrowserSurface,
    action: 'login' | 'refresh' | 'logout',
    cookie?: string,
  ) {
    const request = supertest(server)
      .post(`/api/v1/auth/browser/${surface}/${action}`)
      .set('origin', origin);
    return cookie ? request.set('cookie', cookie) : request;
  }

  function signIn(response: supertest.Response): SignIn {
    const setCookie = String(response.headers['set-cookie']?.[0] ?? '');
    return {
      setCookie,
      cookie: setCookie.split(';')[0]!,
      body: response.body as SignIn['body'],
    };
  }

  async function login(surface: BrowserSurface, cookie?: string) {
    return signIn(
      await post(surface, 'login', cookie)
        .send({ email: account.email, password })
        .expect(200),
    );
  }

  async function renew(surface: BrowserSurface, cookie: string) {
    return signIn(await post(surface, 'refresh', cookie).expect(200));
  }

  async function refused(surface: BrowserSurface, cookie: string) {
    const response = await post(surface, 'refresh', cookie).expect(401);
    // The browser drops the cookie, so it does not try the same one again.
    expect(response.headers['set-cookie']?.[0]).toMatch(/=;.*1970/u);
    return (response.body as { error: { code: string } }).error.code;
  }

  async function canUse(accessToken: string) {
    return auth.resolveActor(accessToken).then(
      () => true,
      () => false,
    );
  }

  async function ageRotations(seconds: number) {
    await database.pool.query(
      `UPDATE sessions SET revoked_at = revoked_at - make_interval(secs => $2)
        WHERE account_id = $1 AND revoked_at IS NOT NULL`,
      [account.id, seconds],
    );
  }

  describe('reload', () => {
    it('keeps the renewable token out of the response and out of reach of scripts', async () => {
      const first = await login('member');
      expect(Object.keys(first.body).sort()).toEqual([
        'accessExpiresAt',
        'accessToken',
        'accountId',
        'refreshExpiresAt',
      ]);
      const token = first.cookie.split('=')[1]!;
      expect(JSON.stringify(first.body)).not.toContain(token);
      expect(first.setCookie).toContain('ipoint_member_session=');
      expect(first.setCookie).toContain('; Path=/api/v1/auth/browser/member;');
      expect(first.setCookie).toContain('HttpOnly');
      expect(first.setCookie).toContain('SameSite=Strict');
      const expires = Date.parse(/Expires=([^;]+)/u.exec(first.setCookie)![1]!);
      expect(
        Math.abs(expires - Date.now() - config.authRefreshTtlSeconds * 1000),
      ).toBeLessThan(10_000);
    });

    it('gives a reloaded page a new access token', async () => {
      const first = await login('member');
      const reloaded = await renew('member', first.cookie);
      expect(reloaded.body.accountId).toBe(account.id);
      expect(reloaded.body).not.toHaveProperty('refreshToken');
      expect(reloaded.cookie).not.toBe(first.cookie);
      expect(await canUse(reloaded.body.accessToken)).toBe(true);
    });

    it('requires Secure and the matching cookie name in production', async () => {
      vi.spyOn(config, 'isProduction', 'get').mockReturnValue(true);
      const response = await supertest(server)
        .post('/api/v1/auth/browser/member/login')
        .set('origin', 'https://app.example.com')
        .set('sec-fetch-site', 'same-origin')
        .send({ email: account.email, password })
        .expect(200);
      expect(signIn(response).setCookie).toMatch(
        /^__Secure-ipoint_member_session=.*; Secure/u,
      );
    });

    it('refuses a missing, unknown or expired sign-in', async () => {
      await post('member', 'refresh').expect(401);
      expect(
        await refused('member', `ipoint_member_session=${'x'.repeat(43)}`),
      ).toBe('AUTH_SESSION_INVALID');
      const first = await login('member');
      await database.pool.query(
        `UPDATE sessions SET access_expires_at = created_at + interval '1 ms',
           expires_at = created_at + interval '1 ms' WHERE account_id = $1`,
        [account.id],
      );
      expect(await refused('member', first.cookie)).toBe(
        'AUTH_SESSION_INVALID',
      );
    });
  });

  describe('two tabs', () => {
    it('lets tabs that reload together both continue, without a theft report', async () => {
      const first = await login('merchant');
      const tabs = await Promise.all([
        renew('merchant', first.cookie),
        renew('merchant', first.cookie),
        renew('merchant', first.cookie),
      ]);
      for (const tab of tabs)
        expect(await canUse(tab.body.accessToken)).toBe(true);
      // Whichever response the browser stored last, it can be renewed.
      for (const tab of tabs) await renew('merchant', tab.cookie);
      // A renewal in one tab does not end the access of the others.
      for (const tab of tabs)
        expect(await canUse(tab.body.accessToken)).toBe(true);
      const reuse = await database.pool.query(
        `SELECT 1 FROM sessions WHERE account_id = $1
           AND revoke_reason = 'REFRESH_TOKEN_REUSE'`,
        [account.id],
      );
      expect(reuse.rowCount).toBe(0);
    });

    it('ends the whole sign-in when an old cookie is used again later', async () => {
      const first = await login('member');
      const second = await renew('member', first.cookie);
      await ageRotations(31);
      expect(await refused('member', first.cookie)).toBe(
        'SESSION_REUSE_DETECTED',
      );
      expect(await canUse(first.body.accessToken)).toBe(false);
      expect(await canUse(second.body.accessToken)).toBe(false);
      expect(await refused('member', second.cookie)).toBe(
        'SESSION_REUSE_DETECTED',
      );
    });

    it('keeps the request limit and leaves the cookie in place', async () => {
      const first = await login('member');
      vi.spyOn(rateLimiter, 'consume').mockResolvedValue(false);
      const response = await post('member', 'refresh', first.cookie).expect(
        429,
      );
      expect(response.headers['set-cookie']).toBeUndefined();
    });
  });

  // Every request here comes from one network address, as in a store's Wi-Fi.
  describe('password limit per network address', () => {
    const wrong = 'Wrong-Synthetic-Password-1!';

    const limit = () => config.authLoginIpRateLimitCount;
    const emailLimit = () => config.authLoginEmailRateLimitCount;

    async function attempt(email: string, secret = password) {
      const response = await post('member', 'login').send({
        email,
        password: secret,
      });
      return response.status;
    }

    /** Each guess names another email, so only the address limit can stop it. */
    async function guess(times: number) {
      const statuses: number[] = [];
      for (let index = 0; index < times; index += 1)
        statuses.push(await attempt(`${randomUUID()}@example.com`, wrong));
      return statuses;
    }

    it('lets more people sign in from one address than the limit of failures', async () => {
      for (let index = 0; index < limit() + 2; index += 1)
        expect(await attempt((await createAccount()).email)).toBe(200);
    });

    it('counts failures and does not let a success clear them', async () => {
      expect(await guess(limit() - 1)).toEqual(
        Array.from({ length: limit() - 1 }, () => 401),
      );
      expect(await attempt(account.email)).toBe(200);
      expect(await attempt(account.email)).toBe(200);
      expect(await guess(2)).toEqual([401, 429]);
      expect(await attempt(account.email)).toBe(429);
    });

    it('checks no more guesses than the limit when they arrive together', async () => {
      const verify = vi.spyOn(PasswordHasher.prototype, 'verify');
      const others = await Promise.all(
        Array.from({ length: limit() + 15 }, () => createAccount()),
      );
      verify.mockClear();
      const statuses = await Promise.all(
        others.map((other) => attempt(other.email, wrong)),
      );
      expect(statuses.filter((status) => status === 401)).toHaveLength(limit());
      expect(statuses.filter((status) => status === 429)).toHaveLength(15);
      expect(verify).toHaveBeenCalledTimes(limit());
      expect(await attempt(account.email)).toBe(429);
    });

    it('still counts the right password of a suspended account', async () => {
      await database.pool.query(
        `UPDATE accounts SET status = 'SUSPENDED' WHERE id = $1`,
        [account.id],
      );
      expect(await attempt(account.email)).toBe(401);
      expect(await guess(limit())).toEqual([
        ...Array.from({ length: limit() - 1 }, () => 401),
        429,
      ]);
    });

    it('keeps the limit per email, successes included', async () => {
      const statuses: number[] = [];
      for (let index = 0; index <= emailLimit(); index += 1)
        statuses.push(await attempt(account.email));
      expect(statuses).toEqual([
        ...Array.from({ length: emailLimit() }, () => 200),
        429,
      ]);
    });
  });

  describe('renewal limit', () => {
    const limit = 30;

    async function statuses(cookie: string, times: number) {
      const seen: number[] = [];
      for (let index = 0; index < times; index += 1)
        seen.push((await post('member', 'refresh', cookie)).status);
      return seen;
    }

    async function refusalsRecorded() {
      const result = await database.pool.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM security_events
          WHERE event_type IN ('AUTH_REFRESH_FAILED', 'AUTH_REFRESH_REUSE_DETECTED')`,
      );
      return result.rows[0]!.total;
    }

    const guess = () => `ipoint_member_session=${randomUUID()}${randomUUID()}`;

    it('lets many members behind one address renew, whatever the others do', async () => {
      const members: SignIn[] = [];
      for (let index = 0; index < limit + 5; index += 1) {
        rateLimiter.clear();
        account = await createAccount();
        members.push(await login('member'));
      }
      rateLimiter.clear();
      const guesses = await statuses(guess(), limit + 5);
      expect(guesses.filter((status) => status === 429)).toHaveLength(5);
      for (const member of members) await renew('member', member.cookie);
    }, 60_000);

    it('limits one sign-in across its tabs without touching another', async () => {
      const other = await login('member');
      let { cookie } = await login('member');
      for (let index = 0; index < limit; index += 1)
        cookie = (await renew('member', cookie)).cookie;
      expect(await statuses(cookie, 1)).toEqual([429]);
      await renew('member', other.cookie);
    });

    it('stops recording guesses at the limit', async () => {
      const before = await refusalsRecorded();
      for (let index = 0; index < limit + 10; index += 1)
        await post('member', 'refresh', guess());
      expect((await refusalsRecorded()) - before).toBe(limit);
    });

    it('counts signed-out, expired and replayed cookies together by address', async () => {
      const signedOut = await login('member');
      await post('member', 'logout', signedOut.cookie).expect(204);
      const replayed = await login('member');
      const current = await renew('member', replayed.cookie);
      await ageRotations(60);
      const expired = await login('member');
      await database.pool.query(
        `UPDATE sessions SET created_at = now() - interval '2 days',
           access_expires_at = now() - interval '1 day',
           expires_at = now() - interval '1 day'
          WHERE access_token_hash = encode(sha256($1::bytea), 'hex')`,
        [expired.body.accessToken],
      );
      const live = await login('member');
      const before = await refusalsRecorded();

      // The replay ends its sign-in even when the address is at its limit.
      await statuses(guess(), limit);
      expect(await refused('member', replayed.cookie)).toBe(
        'SESSION_REUSE_DETECTED',
      );
      expect(await canUse(current.body.accessToken)).toBe(false);
      const recorded = await refusalsRecorded();
      expect(recorded - before).toBe(limit + 1);

      for (const { cookie } of [signedOut, replayed, current, expired])
        expect(await statuses(cookie, 3)).toEqual([429, 429, 429]);
      expect(await refusalsRecorded()).toBe(recorded);
      await renew('member', live.cookie);

      rateLimiter.clear();
      for (const { cookie } of [signedOut, replayed, current, expired])
        await refused('member', cookie);
    });
  });

  describe('ending the sign-in', () => {
    it('signs out every tab, with the cookie alone', async () => {
      const first = await login('member');
      const second = await renew('member', first.cookie);
      const response = await post('member', 'logout', second.cookie).expect(
        204,
      );
      expect(response.headers['set-cookie']?.[0]).toMatch(
        /^ipoint_member_session=;.*Path=\/api\/v1\/auth\/browser\/member;.*1970/u,
      );
      expect(await canUse(first.body.accessToken)).toBe(false);
      expect(await canUse(second.body.accessToken)).toBe(false);
      // Within the grace period, and still refused.
      await refused('member', first.cookie);
      await refused('member', second.cookie);
      await post('member', 'logout').expect(204);
    });

    it('never leaves a live session when a renewal and a sign-out overlap', async () => {
      for (let round = 0; round < 10; round += 1) {
        rateLimiter.clear();
        const first = await login('member');
        await Promise.all([
          post('member', 'refresh', first.cookie),
          post('member', 'logout', first.cookie).expect(204),
          post('member', 'refresh', first.cookie),
        ]);
        expect(await liveSessions()).toBe(0);
      }
    });

    it('ends the replaced sign-in when signing in again', async () => {
      const first = await login('member');
      await login('member', first.cookie);
      expect(await canUse(first.body.accessToken)).toBe(false);
      expect(await liveSessions()).toBe(1);
    });

    it.each([
      ['password-reset', { idempotency_key: randomUUID() }],
      ['password', {}],
    ])('cannot be restored after a reset through %s', async (route, extra) => {
      const first = await login('member');
      const second = await renew('member', first.cookie);
      const legacy = route === 'password';
      const issued = await supertest(server)
        .post(
          legacy
            ? '/api/v1/auth/otp/issue'
            : '/api/v1/auth/password-reset/initiate',
        )
        .send(
          legacy
            ? { destination: account.email, purpose: 'PASSWORD_RESET' }
            : { email: account.email },
        )
        .expect(202);
      const otp = issued.body as { otp_id: string; development_code: string };
      await supertest(server)
        .post(
          legacy
            ? '/api/v1/auth/otp/verify'
            : '/api/v1/auth/password-reset/verify',
        )
        .send({ otp_id: otp.otp_id, code: otp.development_code })
        .expect(200);
      const [reset] = await Promise.all([
        supertest(server)
          .post(
            legacy
              ? '/api/v1/auth/password/reset'
              : '/api/v1/auth/password-reset/complete',
          )
          .send({
            otp_id: otp.otp_id,
            new_password: 'Replacement-Password-456!',
            ...extra,
          }),
        post('member', 'refresh', second.cookie),
      ]);
      expect(reset.status).toBeLessThan(300);
      expect(await liveSessions()).toBe(0);
      expect(await canUse(first.body.accessToken)).toBe(false);
      await refused('member', second.cookie);
    });

    it('cannot be restored once the account or the member is suspended', async () => {
      const first = await login('member');
      await database.pool.query(
        `UPDATE accounts SET status = 'SUSPENDED' WHERE id = $1`,
        [account.id],
      );
      await refused('member', first.cookie);
      await database.pool.query(
        `UPDATE accounts SET status = 'ACTIVE' WHERE id = $1`,
        [account.id],
      );
      await refused('member', first.cookie);

      const again = await login('member');
      await database.pool.query(
        `INSERT INTO members (account_id, public_member_id, referral_code, status, kyc_level)
         VALUES ($1, $2, $3, 'SUSPENDED', 'LEVEL_1')`,
        [
          account.id,
          `mem_${randomUUID()}`,
          randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase(),
        ],
      );
      await refused('member', again.cookie);
      expect(await canUse(again.body.accessToken)).toBe(false);
    });
  });

  describe('separation', () => {
    it('keeps member and merchant sign-ins in one browser apart', async () => {
      const member = await login('member');
      const merchant = await login('merchant');
      const jar = `${member.cookie}; ${merchant.cookie}`;
      expect(merchant.setCookie).toContain('ipoint_merchant_session=');
      expect(merchant.setCookie).toContain('/api/v1/auth/browser/merchant;');
      await post('member', 'logout', jar).expect(204);
      expect(await canUse(merchant.body.accessToken)).toBe(true);
      await renew('merchant', jar);
    });

    it('does not accept the token of one app in the other, or in the body endpoint', async () => {
      const member = await login('member');
      const token = member.cookie.split('=')[1]!;
      await refused('merchant', `ipoint_merchant_session=${token}`);
      await supertest(server)
        .post('/api/v1/auth/refresh')
        .send({ refresh_token: token })
        .expect(401);
      expect(await canUse(member.body.accessToken)).toBe(true);
      await post('admin' as BrowserSurface, 'refresh', member.cookie).expect(
        400,
      );
    });

    it('does not open the Admin area', async () => {
      const member = await login('member');
      await supertest(server)
        .get('/api/v1/admin/bootstrap')
        .set('cookie', member.cookie)
        .expect(401);
      const withToken = await supertest(server)
        .get('/api/v1/admin/bootstrap')
        .set('authorization', `Bearer ${member.body.accessToken}`);
      expect([401, 403]).toContain(withToken.status);
      await supertest(server)
        .post('/api/v1/auth/refresh')
        .set('cookie', member.cookie)
        .send({})
        .expect(400);
    });

    it('does not renew or end an Admin sign-in', async () => {
      const admin = await auth.createAdminSession(
        account.id,
        await createAdmin(),
        {},
      );
      await refused('member', `ipoint_member_session=${admin.refreshToken}`);
      await post('member', 'logout')
        .set('authorization', `Bearer ${admin.accessToken}`)
        .expect(204);
      await supertest(server)
        .post('/api/v1/auth/refresh')
        .send({ refresh_token: admin.refreshToken })
        .expect(200)
        .expect((response) => {
          expect(response.body).toHaveProperty('refreshToken');
          expect(response.headers['set-cookie']).toBeUndefined();
        });
    });
  });

  describe('requests from other websites', () => {
    it.each(['login', 'refresh', 'logout'] as const)(
      'refuses %s and leaves the sign-in alone',
      async (action) => {
        const member = await login('member');
        for (const headers of [
          { origin: 'https://evil.example.com' },
          { origin: 'https://evil.example.com', 'sec-fetch-site': 'same-site' },
          { origin: 'null' },
          {},
        ]) {
          const response = await supertest(server)
            .post(`/api/v1/auth/browser/member/${action}`)
            .set(headers as Record<string, string>)
            .set('cookie', member.cookie)
            .send({ email: account.email, password })
            .expect(403);
          expect(response.body).toMatchObject({
            error: { code: 'AUTH_ORIGIN_REJECTED' },
          });
          expect(response.headers['set-cookie']).toBeUndefined();
        }
        await renew('member', member.cookie);
      },
    );

    it('accepts only its own address in production', async () => {
      vi.spyOn(config, 'isProduction', 'get').mockReturnValue(true);
      const send = (headers: Record<string, string>) =>
        supertest(server)
          .post('/api/v1/auth/browser/member/logout')
          .set(headers)
          .then((response) => response.status);
      expect(await send({ origin })).toBe(403);
      expect(
        await send({
          origin: 'https://other.example.com',
          'sec-fetch-site': 'same-site',
        }),
      ).toBe(403);
      expect(
        await send({
          origin: 'https://app.example.com',
          host: 'app.example.com',
        }),
      ).toBe(204);
      // A proxy may change Host; the browser's own statement still counts.
      expect(
        await send({
          origin: 'https://app.example.com',
          host: 'api.internal',
          'sec-fetch-site': 'same-origin',
        }),
      ).toBe(204);
    });

    it('lets local web apps on another port send the cookie', async () => {
      const response = await supertest(server)
        .options('/api/v1/auth/browser/member/refresh')
        .set('origin', origin)
        .set('access-control-request-method', 'POST');
      expect(response.headers['access-control-allow-origin']).toBe(origin);
      expect(response.headers['access-control-allow-credentials']).toBe('true');
      const other = await supertest(server)
        .options('/api/v1/auth/browser/member/refresh')
        .set('origin', 'https://evil.example.com')
        .set('access-control-request-method', 'POST');
      expect(other.headers['access-control-allow-origin']).toBeUndefined();
    });
  });

  async function liveSessions() {
    const result = await database.pool.query<{ live: number }>(
      `SELECT count(*)::int AS live FROM sessions
        WHERE account_id = $1 AND revoked_at IS NULL`,
      [account.id],
    );
    return result.rows[0]!.live;
  }

  async function createAdmin() {
    const inserted = await database.pool.query<{ id: string }>(
      `INSERT INTO admin_users (account_id, display_name, status)
       VALUES ($1, 'Browser session admin', 'ACTIVE') RETURNING id`,
      [account.id],
    );
    const id = inserted.rows[0]!.id;
    await database.pool.query(
      `INSERT INTO role_assignments (admin_user_id, role_id)
       SELECT $1, id FROM roles WHERE code = 'SUPER_ADMIN'`,
      [id],
    );
    return id;
  }
});
