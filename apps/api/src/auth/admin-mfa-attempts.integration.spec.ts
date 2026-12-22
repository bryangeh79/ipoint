/**
 * Only wrong authenticator codes use up the five checks per 15 minutes, for
 * one admin and for one address (real Redis and PostgreSQL).
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { migrate } from '@ipoint/database';
import { seedFoundation } from '@ipoint/database/seeds/foundation';
import { Redis } from 'ioredis';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { AppModule } from '../app.module.js';
import { DatabaseService } from '../database/database.service.js';
import { RedisRateLimiter } from '../redis/redis-rate-limiter.js';
import { AdminAuthService } from './admin-auth.service.js';
import { encryptTotpSecret, totpCode } from './admin-mfa.crypto.js';
import { AUTH_RATE_LIMITER } from './auth.constants.js';
import { AuthService } from './auth.service.js';
import type { RequestActor } from './auth.types.js';

const databaseUrl = process.env['DATABASE_URL'];
const redisUrl = process.env['REDIS_URL'];
const PEPPER = 'admin-mfa-attempts-integration-pepper-32-characters';
const SECRET = Buffer.from('attempts-factor-secret', 'utf8');
const NAMESPACE = `test:mfa-attempts:${randomUUID()}`;

interface Admin {
  id: string;
  accountId: string;
  actor: RequestActor;
}

describe.skipIf(!databaseUrl || !redisUrl)('Admin code attempts', () => {
  let app: INestApplication;
  let database: DatabaseService;
  let auth: AuthService;
  let service: AdminAuthService;
  let redis: Redis;
  let steps = 0;

  beforeAll(async () => {
    vi.stubEnv('AUTH_OTP_PEPPER', PEPPER);
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('LOG_LEVEL', 'silent');
    vi.stubEnv('REDEMPTION_VOUCHER_ENCRYPTION_KEY', '11'.repeat(32));
    redis = new Redis(redisUrl!, { maxRetriesPerRequest: 1 });
    await redis.ping();
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(AUTH_RATE_LIMITER)
      .useValue(
        new RedisRateLimiter(
          { getClient: () => redis },
          { namespace: NAMESPACE },
        ),
      )
      .compile();
    app = module.createNestApplication();
    await app.init();
    database = app.get(DatabaseService);
    auth = app.get(AuthService);
    service = app.get(AdminAuthService);
    await migrate(database.pool);
    await seedFoundation(database.db);
  });

  afterAll(async () => {
    const keys = await redis.keys(`${NAMESPACE}:*`);
    if (keys.length) await redis.del(...keys);
    redis.disconnect();
    await app?.close();
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    steps = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('never blocks twelve right codes in a row', async () => {
    const admin = await createAdmin();
    const ip = address();
    for (let index = 0; index < 12; index += 1)
      expect(await approve(admin, ip)).toBe('OK');
    expect(await grants(admin)).toBe(12);
    expect(await checked(admin)).toEqual({ right: 12, wrong: 0 });
  });

  it('never blocks an office where several admins share one address', async () => {
    const ip = address();
    const admins = await Promise.all([createAdmin(), createAdmin()]);
    for (let index = 0; index < 4; index += 1)
      for (const admin of admins) expect(await approve(admin, ip)).toBe('OK');
  });

  it('counts right sign-in codes the same way', async () => {
    const admin = await createAdmin();
    const ip = address();
    for (let index = 0; index < 7; index += 1)
      expect(await signInWith(admin, ip, nextCode())).toBe('OK');
    expect(await approve(admin, ip)).toBe('OK');
  });

  it('blocks an admin after five wrong codes, even with a right one', async () => {
    const admin = await createAdmin();
    for (let index = 0; index < 5; index += 1)
      expect(await attempt(admin, address(), '000000')).toBe(
        'MFA_CHALLENGE_FAILED',
      );
    // Lift the separate account lock, so that only this limit can refuse.
    await unlock(admin);
    expect(await attempt(admin, address(), nextCode())).toBe(
      'AUTH_RATE_LIMITED',
    );
    expect(await grants(admin)).toBe(0);
    expect(await checked(admin)).toEqual({ right: 0, wrong: 5 });
  });

  it('blocks an address after five wrong codes by different admins', async () => {
    const ip = address();
    for (let index = 0; index < 5; index += 1)
      expect(await attempt(await createAdmin(), ip, '000000')).toBe(
        'MFA_CHALLENGE_FAILED',
      );
    const admin = await createAdmin();
    expect(await attempt(admin, ip, nextCode())).toBe('AUTH_RATE_LIMITED');
    // Being refused there costs the admin nothing elsewhere.
    for (let index = 0; index < 6; index += 1)
      expect(await approve(admin, address())).toBe('OK');
  });

  it.each(['admin', 'address'])(
    'keeps wrong codes counted for one %s when right ones follow',
    async (scope) => {
      const one = await createAdmin();
      const ip = address();
      const next = async () =>
        scope === 'admin'
          ? ([one, address()] as const)
          : ([await createAdmin(), ip] as const);
      for (let index = 0; index < 5; index += 1) {
        const [admin, from] = await next();
        expect(await attempt(admin, from, '000000')).toBe(
          'MFA_CHALLENGE_FAILED',
        );
        if (index === 4) break;
        const [other, otherFrom] = await next();
        expect(await attempt(other, otherFrom, nextCode())).toBe('OK');
      }
      const [admin, from] = await next();
      expect(await attempt(admin, from, nextCode())).toBe('AUTH_RATE_LIMITED');
    },
  );

  it.each(['admin', 'address'])(
    'checks at most five of many simultaneous guesses for one %s',
    async (scope) => {
      const ip = address();
      const admins =
        scope === 'admin'
          ? Array<Admin>(20).fill(await createAdmin())
          : await Promise.all(Array.from({ length: 20 }, createAdmin));
      const challenges = await Promise.all(admins.map((a) => issue(a)));
      const results = await Promise.all(
        admins.map((admin, index) =>
          outcome(() =>
            service.verifyStepUp(admin.actor, challenges[index]!, '000000', {
              ipAddress: scope === 'admin' ? address() : ip,
            }),
          ),
        ),
      );
      expect(results).not.toContain('OK');
      let wrong = 0;
      for (const admin of new Set(admins))
        wrong += (await checked(admin)).wrong;
      expect(wrong).toBe(5);
      expect(results.filter((r) => r === 'AUTH_RATE_LIMITED')).toHaveLength(15);
    },
  );

  it('still refuses a code that was already used, and counts it', async () => {
    const admin = await createAdmin();
    const ip = address();
    const used = nextCode();
    expect(await attempt(admin, ip, used)).toBe('OK');
    for (let index = 0; index < 5; index += 1)
      expect(await attempt(admin, ip, used)).toBe('MFA_CHALLENGE_FAILED');
    await unlock(admin);
    expect(await attempt(admin, ip, nextCode())).toBe('AUTH_RATE_LIMITED');
  });

  it('counts checks that were started and never finished', async () => {
    const admin = await createAdmin();
    const ip = address();
    const start = () =>
      outcome(() =>
        service.beginStepUp(
          admin.actor,
          { actionClass: 'market.manage' },
          { ipAddress: ip },
        ),
      );
    for (let index = 0; index < 5; index += 1) expect(await start()).toBe('OK');
    expect(await start()).toBe('AUTH_RATE_LIMITED');
  });

  it('keeps a check counted when the request fails after the right code', async () => {
    const admin = await createAdmin();
    const ip = address();
    const broken = vi
      .spyOn(database.pool, 'query')
      .mockImplementation(() => Promise.reject(new Error('lost')) as never);
    try {
      const challenge = await withRealPool(broken, () => issue(admin));
      const result = await outcome(() =>
        service.verifyStepUp(admin.actor, challenge, nextCode(), {
          ipAddress: ip,
        }),
      );
      expect(result).toBe('Error');
    } finally {
      broken.mockRestore();
    }
    for (let index = 0; index < 4; index += 1)
      expect(await attempt(admin, ip, '000000')).toBe('MFA_CHALLENGE_FAILED');
    await unlock(admin);
    expect(await attempt(admin, ip, nextCode())).toBe('AUTH_RATE_LIMITED');
  });

  /** Start and finish a check through the service, both from one address. */
  async function approve(admin: Admin, ip: string) {
    return outcome(async () => {
      const started = await service.beginStepUp(
        admin.actor,
        { actionClass: 'market.manage' },
        { ipAddress: ip },
      );
      await service.verifyStepUp(
        admin.actor,
        started.stepUpChallenge,
        nextCode(),
        { ipAddress: ip },
      );
    });
  }

  /** Check a code without spending the separate limit on starting checks. */
  async function attempt(admin: Admin, ip: string, code: string) {
    const challenge = await issue(admin);
    return outcome(() =>
      service.verifyStepUp(admin.actor, challenge, code, { ipAddress: ip }),
    );
  }

  async function signInWith(admin: Admin, ip: string, code: string) {
    const challenge = await issue(admin, 'LOGIN');
    return outcome(() =>
      service.completeLogin(challenge, code, { ipAddress: ip }),
    );
  }

  async function outcome(run: () => Promise<unknown>): Promise<string> {
    try {
      await run();
      return 'OK';
    } catch (error) {
      return (error as { code?: string }).code ?? (error as Error).name;
    }
  }

  async function withRealPool<T>(
    spy: { getMockImplementation: () => unknown; mockRestore: () => void },
    run: () => Promise<T>,
  ): Promise<T> {
    const broken = spy.getMockImplementation() as never;
    spy.mockRestore();
    const value = await run();
    vi.spyOn(database.pool, 'query').mockImplementation(broken);
    return value;
  }

  /** Each code works once per 30 seconds, so move the API clock on. */
  function nextCode(): string {
    steps += 1;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + (steps === 1 ? 0 : 30_000));
    return totpCode(SECRET, Math.floor(Date.now() / 30_000));
  }

  function address(): string {
    return `test-${randomUUID()}`;
  }

  async function issue(admin: Admin, purpose = 'STEP_UP'): Promise<string> {
    const token = `challenge-${randomUUID()}`;
    await rows(
      `INSERT INTO admin_mfa_challenges
        (challenge_hash, account_id, admin_user_id, factor_id, session_id,
         purpose, request_context, expires_at)
       SELECT encode(sha256($1::bytea),'hex'), $2, $3, id, $4, $5,
              '{"actionClass":"market.manage"}', now() + interval '1 hour'
         FROM admin_mfa_factors WHERE admin_user_id = $3`,
      [
        token,
        admin.accountId,
        admin.id,
        purpose === 'LOGIN' ? null : admin.actor.sessionId,
        purpose,
      ],
    );
    return token;
  }

  async function unlock(admin: Admin) {
    await rows(
      `UPDATE admin_mfa_factors SET failed_attempts = 0,
              failed_window_started_at = NULL, locked_until = NULL
        WHERE admin_user_id = $1`,
      [admin.id],
    );
  }

  async function grants(admin: Admin): Promise<number> {
    const [found] = await rows<{ n: number }>(
      'SELECT count(*)::int AS n FROM admin_step_up_grants WHERE admin_user_id = $1',
      [admin.id],
    );
    return found!.n;
  }

  /** Codes that were really compared, from the security record. */
  async function checked(admin: Admin) {
    const [found] = await rows<{ right: number; wrong: number }>(
      `SELECT count(*) FILTER (WHERE event_type = 'ADMIN_MFA_STEP_UP_SUCCEEDED')::int AS "right",
              count(*) FILTER (WHERE event_type = 'ADMIN_MFA_CHALLENGE_FAILED')::int AS "wrong"
         FROM security_events WHERE account_id = $1`,
      [admin.accountId],
    );
    return found!;
  }

  async function rows<T extends object>(text: string, values: unknown[] = []) {
    return (await database.pool.query<T>(text, values)).rows;
  }

  async function createAdmin(): Promise<Admin> {
    const [account] = await rows<{ id: string }>(
      `INSERT INTO accounts (public_id, email, account_country, status)
       VALUES ($1,$2,'MY','ACTIVE') RETURNING id`,
      [`acct_${randomUUID()}`, `${randomUUID()}@example.com`],
    );
    const accountId = account!.id;
    const [created] = await rows<{ id: string }>(
      `INSERT INTO admin_users (account_id, display_name, status)
       VALUES ($1,'Attempts Admin','ACTIVE') RETURNING id`,
      [accountId],
    );
    const id = created!.id;
    await rows(
      `INSERT INTO role_assignments (admin_user_id, role_id)
       SELECT $1, id FROM roles WHERE code = 'SUPER_ADMIN'`,
      [id],
    );
    const factorId = randomUUID();
    const sealed = encryptTotpSecret(SECRET, PEPPER, accountId, id, factorId);
    await rows(
      `INSERT INTO admin_mfa_factors
        (id, account_id, admin_user_id, secret_ciphertext, secret_nonce,
         secret_auth_tag, key_id, algorithm, status, confirmed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'ACTIVE',now())`,
      [
        factorId,
        accountId,
        id,
        sealed.ciphertext,
        sealed.nonce,
        sealed.authTag,
        sealed.keyId,
        sealed.algorithm,
      ],
    );
    const tokens = await auth.createAdminSession(accountId, id, {});
    const [session] = await rows<{ id: string }>(
      `SELECT id FROM sessions WHERE access_token_hash = encode(sha256($1::bytea),'hex')`,
      [tokens.accessToken],
    );
    return {
      id,
      accountId,
      actor: {
        type: 'ADMIN_USER',
        accountId,
        adminUserId: id,
        sessionId: session!.id,
      } as RequestActor,
    };
  }
});
