/**
 * The Admin sign-in limits count only what failed or was never completed
 * (D-104), with real PostgreSQL and with both limiters: Redis and the
 * in-memory one that takes over when Redis is unreachable.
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
import { InMemoryRateLimiter } from './rate-limit.port.js';

const databaseUrl = process.env['DATABASE_URL'];
const redisUrl = process.env['REDIS_URL'];
const PEPPER = 'admin-login-limits-integration-pepper-32-characters';
const SECRET = Buffer.from('login-limits-secret!', 'utf8');
const PASSWORD = 'Login-Limits-Password-123!';
const WRONG = 'Login-Limits-Wrong-Password!';
/** Not the defaults, so that the tests show the settings are used. */
const PER_EMAIL = 3;
const PER_ADDRESS = 4;
const STARTS = 5;

interface Admin {
  id: string;
  accountId: string;
  email: string;
}

type Start = 'beginLogin' | 'startEnrollment';

describe.skipIf(!databaseUrl || !redisUrl).each(['redis', 'memory'] as const)(
  'Admin sign-in limits (%s)',
  (kind) => {
    const namespace = `test:login-limits:${randomUUID()}`;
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
      vi.stubEnv('AUTH_LOGIN_EMAIL_RATE_LIMIT_COUNT', String(PER_EMAIL));
      vi.stubEnv('AUTH_LOGIN_IP_RATE_LIMIT_COUNT', String(PER_ADDRESS));
      redis = new Redis(redisUrl!, { maxRetriesPerRequest: 1 });
      await redis.ping();
      const module = await Test.createTestingModule({ imports: [AppModule] })
        .overrideProvider(AUTH_RATE_LIMITER)
        .useValue(
          kind === 'redis'
            ? new RedisRateLimiter({ getClient: () => redis }, { namespace })
            : new InMemoryRateLimiter(),
        )
        .compile();
      app = module.createNestApplication();
      await app.init();
      database = app.get(DatabaseService);
      auth = app.get(AuthService);
      service = app.get(AdminAuthService);
      await migrate(database.pool);
      await seedFoundation(database.db);
    }, 120_000);

    afterAll(async () => {
      const keys = await redis.keys(`${namespace}:*`);
      // The Redis run really used Redis, and the other one did not.
      expect(keys.length > 0).toBe(kind === 'redis');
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

    it('never blocks completed sign-ins of one admin at one address', async () => {
      const admin = await createAdmin();
      const ip = address();
      for (let index = 0; index < 8; index += 1)
        expect(await signIn(admin, ip)).toBe('OK');
    });

    it('never blocks an office where several admins share one address', async () => {
      const ip = address();
      for (let index = 0; index < 7; index += 1)
        expect(await signIn(await createAdmin(), ip)).toBe('OK');
    });

    it.each(['admin', 'address'])(
      'refuses the sixth sign-in that is started and not completed for one %s',
      async (scope) => {
        const one = await createAdmin();
        const ip = address();
        const next = async () =>
          scope === 'admin'
            ? ([one, address()] as const)
            : ([await createAdmin(), ip] as const);
        for (let index = 0; index < STARTS; index += 1)
          expect(await begin(...(await next()))).toBe('OK');
        const [admin, from] = await next();
        expect(await begin(admin, from)).toBe('AUTH_RATE_LIMITED');
        expect(await limited(from)).toEqual(['login']);
      },
    );

    it('gives back only the start that was completed', async () => {
      const admin = await createAdmin();
      const ip = address();
      for (let index = 0; index < STARTS - 1; index += 1)
        expect(await begin(admin, ip)).toBe('OK');
      for (let index = 0; index < 3; index += 1)
        expect(await signIn(admin, ip)).toBe('OK');
      expect(await begin(admin, ip)).toBe('OK');
      expect(await begin(admin, ip)).toBe('AUTH_RATE_LIMITED');
    });

    it('keeps a sign-in counted when its code was wrong', async () => {
      const ip = address();
      for (let index = 0; index < STARTS; index += 1) {
        const started = await service.beginLogin(
          (await createAdmin()).email,
          PASSWORD,
          { ipAddress: ip },
        );
        expect(
          await outcome(() =>
            service.completeLogin(started.mfaChallenge, '000000', {
              ipAddress: address(),
            }),
          ),
        ).toBe('MFA_CHALLENGE_FAILED');
      }
      expect(await begin(await createAdmin(), ip)).toBe('AUTH_RATE_LIMITED');
    });

    it('gives a start back to the address where it began', async () => {
      const ip = address();
      for (let index = 0; index < STARTS + 2; index += 1)
        expect(await signIn(await createAdmin(), ip, address())).toBe('OK');
    });

    it('counts a sign-in completed with a recovery code as completed', async () => {
      const ip = address();
      for (let index = 0; index < STARTS + 2; index += 1) {
        const admin = await createAdmin(false);
        const { recoveryCodes } = await enroll(admin, address());
        const started = await service.beginLogin(admin.email, PASSWORD, {
          ipAddress: ip,
        });
        await service.recoverLogin(started.mfaChallenge, recoveryCodes[0]!, {
          ipAddress: address(),
        });
      }
    });

    it('limits set-ups that are not completed, and only those', async () => {
      const ip = address();
      for (let index = 0; index < STARTS + 2; index += 1)
        await enroll(await createAdmin(false), ip, address());
      const admin = await createAdmin(false);
      const start = () => outcome(() => enrollStart(admin, ip));
      for (let index = 0; index < STARTS; index += 1)
        expect(await start()).toBe('OK');
      expect(await start()).toBe('AUTH_RATE_LIMITED');
      expect(await limited(ip)).toEqual(['enroll']);
      // For the admin too, from any address.
      expect(await outcome(() => enrollStart(admin, address()))).toBe(
        'AUTH_RATE_LIMITED',
      );
    });

    it('never blocks new admins who sign in first and are sent to the set-up', async () => {
      const ip = address();
      for (let index = 0; index < STARTS + 2; index += 1) {
        const admin = await createAdmin(false);
        expect(await begin(admin, ip)).toBe('MFA_ENROLLMENT_REQUIRED');
        await enroll(admin, ip);
      }
      // Nor one who comes back to the sign-in page without setting up.
      const admin = await createAdmin(false);
      for (let index = 0; index < STARTS + 2; index += 1)
        expect(await begin(admin, ip)).toBe('MFA_ENROLLMENT_REQUIRED');
    });

    it('never blocks admins who open the set-up but already have one', async () => {
      const admin = await createAdmin();
      const ip = address();
      for (let index = 0; index < STARTS + 2; index += 1)
        expect(await outcome(() => enrollStart(admin, ip))).toBe(
          'MFA_REQUIRED',
        );
    });

    it('counts sign-ins started while the authenticator is locked', async () => {
      const ip = address();
      for (let index = 0; index < STARTS; index += 1) {
        const admin = await createAdmin();
        await rows(
          `UPDATE admin_mfa_factors SET locked_until = now() + interval '1 hour'
            WHERE admin_user_id = $1`,
          [admin.id],
        );
        expect(await begin(admin, ip)).toBe('AUTH_RATE_LIMITED');
      }
      // Until here the lock refused, not the limit.
      expect(await limited(ip)).toEqual([]);
      expect(await begin(await createAdmin(), ip)).toBe('AUTH_RATE_LIMITED');
      expect(await limited(ip)).toEqual(['login']);
    });

    it('keeps a start counted when the database fails', async () => {
      const admin = await createAdmin();
      const ip = address();
      const real = database.pool.query.bind(database.pool) as (
        ...values: unknown[]
      ) => unknown;
      const broken = vi
        .spyOn(database.pool, 'query')
        .mockImplementation(((...values: unknown[]) =>
          String(values[0]).includes('INSERT INTO admin_mfa_challenges')
            ? Promise.reject(new Error('lost'))
            : real(...values)) as never);
      try {
        for (let index = 0; index < STARTS; index += 1)
          expect(await begin(admin, ip)).toBe('Error: lost');
      } finally {
        broken.mockRestore();
      }
      expect(await begin(admin, ip)).toBe('AUTH_RATE_LIMITED');
    });

    it('refuses an email after its wrong passwords, even with the right one', async () => {
      const admin = await createAdmin();
      for (let index = 0; index < PER_EMAIL; index += 1)
        // Spelling the email differently does not open another count.
        expect(
          await password(
            index % 2 ? ` ${admin.email.toUpperCase()} ` : admin.email,
            address(),
            WRONG,
          ),
        ).toBe('AUTH_INVALID_CREDENTIALS');
      const ip = address();
      expect(await password(admin.email, ip, PASSWORD)).toBe(
        'AUTH_RATE_LIMITED',
      );
      // Setting up an authenticator is not a way around it.
      expect(await password(admin.email, ip, PASSWORD, 'startEnrollment')).toBe(
        'AUTH_RATE_LIMITED',
      );
      expect(await limited(ip)).toEqual(['password', 'password']);
    });

    it('refuses an address after its wrong passwords, even with the right one', async () => {
      const ip = address();
      for (let index = 0; index < PER_ADDRESS; index += 1)
        expect(
          await password(
            (await createAdmin()).email,
            ip,
            WRONG,
            index % 2 ? 'startEnrollment' : 'beginLogin',
          ),
        ).toBe('AUTH_INVALID_CREDENTIALS');
      const admin = await createAdmin();
      for (let index = 0; index < PER_EMAIL + 2; index += 1)
        expect(await password(admin.email, ip, PASSWORD)).toBe(
          'AUTH_RATE_LIMITED',
        );
      // Attempts refused there were never checked and cost the admin nothing.
      expect(await signIn(admin, address())).toBe('OK');
    });

    it('does not charge the address for an email that is already refused', async () => {
      const blocked = await createAdmin();
      for (let index = 0; index < PER_EMAIL; index += 1)
        await password(blocked.email, address(), WRONG);
      const ip = address();
      for (let index = 0; index < PER_ADDRESS + 2; index += 1)
        expect(await password(blocked.email, ip, WRONG)).toBe(
          'AUTH_RATE_LIMITED',
        );
      expect(await signIn(await createAdmin(), ip)).toBe('OK');
    });

    it.each(['email', 'address'])(
      'keeps earlier wrong passwords counted for one %s after a success',
      async (scope) => {
        const one = await createAdmin();
        const ip = address();
        const limit = scope === 'email' ? PER_EMAIL : PER_ADDRESS;
        const next = async () =>
          scope === 'email'
            ? ([one, address()] as const)
            : ([await createAdmin(), ip] as const);
        for (let index = 0; index < limit; index += 1) {
          const [good, goodFrom] = await next();
          expect(await signIn(good, goodFrom)).toBe('OK');
          const [bad, badFrom] = await next();
          expect(await password(bad.email, badFrom, WRONG)).toBe(
            'AUTH_INVALID_CREDENTIALS',
          );
        }
        const [admin, from] = await next();
        expect(await password(admin.email, from, PASSWORD)).toBe(
          'AUTH_RATE_LIMITED',
        );
      },
    );

    it.each(['email', 'address'])(
      'checks no more simultaneous passwords than allowed for one %s',
      async (scope) => {
        const ip = address();
        const one = (await createAdmin()).email;
        const results = await Promise.all(
          Array.from({ length: 20 }, () =>
            scope === 'email'
              ? password(one, address(), WRONG)
              : password(`${randomUUID()}@example.com`, ip, WRONG),
          ),
        );
        const limit = scope === 'email' ? PER_EMAIL : PER_ADDRESS;
        expect(
          results.filter((r) => r === 'AUTH_INVALID_CREDENTIALS'),
        ).toHaveLength(limit);
        expect(results.filter((r) => r === 'AUTH_RATE_LIMITED')).toHaveLength(
          20 - limit,
        );
      },
    );

    it('answers and counts an unknown email like a known one', async () => {
      const answers = async (email: string) => {
        const found: unknown[] = [];
        for (let index = 0; index < PER_EMAIL + 1; index += 1)
          found.push(
            await service
              .beginLogin(email, WRONG, { ipAddress: address() })
              .catch((error: { code: string; message: string }) => ({
                code: error.code,
                message: error.message,
              })),
          );
        return found;
      };
      const known = await answers((await createAdmin()).email);
      expect(await answers(`${randomUUID()}@example.com`)).toEqual(known);
      expect(known.at(-1)).toMatchObject({ code: 'AUTH_RATE_LIMITED' });
    });

    it.each([
      ['a suspended account', 'AUTH_ACCOUNT_INACTIVE'],
      ['an admin without a role', 'ADMIN_ACCESS_REMOVED'],
    ])('keeps the right password of %s counted', async (_who, code) => {
      const admin = await createAdmin();
      await rows(
        code === 'AUTH_ACCOUNT_INACTIVE'
          ? `UPDATE accounts SET status = 'SUSPENDED' WHERE id = $1`
          : `DELETE FROM role_assignments WHERE admin_user_id =
               (SELECT id FROM admin_users WHERE account_id = $1)`,
        [admin.accountId],
      );
      for (let index = 0; index < PER_EMAIL; index += 1)
        expect(await password(admin.email, address(), PASSWORD)).toBe(code);
      expect(await password(admin.email, address(), PASSWORD)).toBe(
        'AUTH_RATE_LIMITED',
      );
    });

    it('counts apart from member and merchant sign-ins', async () => {
      const admin = await createAdmin();
      const ip = address();
      for (let index = 0; index < PER_ADDRESS; index += 1)
        await outcome(() =>
          auth.login(
            index ? `${randomUUID()}@example.com` : admin.email,
            WRONG,
            {
              ipAddress: ip,
            },
          ),
        );
      expect(
        await outcome(() =>
          auth.login(admin.email, PASSWORD, { ipAddress: ip }),
        ),
      ).toBe('AUTH_RATE_LIMITED');
      expect(await signIn(admin, ip)).toBe('OK');
    });

    /** A whole sign-in, optionally completed from another address. */
    async function signIn(admin: Admin, ip: string, finish = ip) {
      return outcome(async () => {
        const started = await service.beginLogin(admin.email, PASSWORD, {
          ipAddress: ip,
        });
        await service.completeLogin(started.mfaChallenge, nextCode(), {
          ipAddress: finish,
        });
      });
    }

    async function begin(admin: Admin, ip: string) {
      return password(admin.email, ip, PASSWORD);
    }

    async function password(
      email: string,
      ip: string,
      value: string,
      start: Start = 'beginLogin',
    ) {
      return outcome(() => service[start](email, value, { ipAddress: ip }));
    }

    function enrollStart(admin: Admin, ip: string) {
      return service.startEnrollment(admin.email, PASSWORD, { ipAddress: ip });
    }

    async function enroll(admin: Admin, ip: string, finish = ip) {
      const started = await enrollStart(admin, ip);
      const secret = decodeBase32(
        new URL(started.otpauthUri).searchParams.get('secret')!,
      );
      return service.confirmEnrollment(
        started.enrollmentChallenge,
        totpCode(secret, Math.floor(Date.now() / 30_000)),
        { ipAddress: finish },
      );
    }

    async function outcome(run: () => Promise<unknown>): Promise<string> {
      try {
        await run();
        return 'OK';
      } catch (error) {
        return (error as { code?: string }).code ?? String(error);
      }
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

    /** What was refused at an address, from the security record. */
    async function limited(ip: string) {
      const found = await rows<{ purpose: string }>(
        `SELECT metadata->>'purpose' AS purpose FROM security_events
          WHERE event_type = 'ADMIN_MFA_RATE_LIMITED' AND ip_address = $1`,
        [ip],
      );
      return found.map(({ purpose }) => purpose);
    }

    async function rows<T extends object>(text: string, values: unknown[]) {
      return (await database.pool.query<T>(text, values)).rows;
    }

    async function createAdmin(withFactor = true): Promise<Admin> {
      const email = `${randomUUID()}@example.com`;
      const [account] = await rows<{ id: string }>(
        `INSERT INTO accounts (public_id, email, account_country, status)
         VALUES ($1,$2,'MY','ACTIVE') RETURNING id`,
        [`acct_${randomUUID()}`, email],
      );
      const accountId = account!.id;
      await auth.setPassword(accountId, PASSWORD);
      const [created] = await rows<{ id: string }>(
        `INSERT INTO admin_users (account_id, display_name, status)
         VALUES ($1,'Limits Admin','ACTIVE') RETURNING id`,
        [accountId],
      );
      const id = created!.id;
      await rows(
        `INSERT INTO role_assignments (admin_user_id, role_id)
         SELECT $1, id FROM roles WHERE code = 'SUPER_ADMIN'`,
        [id],
      );
      if (withFactor) {
        const factorId = randomUUID();
        const sealed = encryptTotpSecret(
          SECRET,
          PEPPER,
          accountId,
          id,
          factorId,
        );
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
      }
      return { id, accountId, email };
    }
  },
);

function decodeBase32(value: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let accumulator = 0;
  let bits = 0;
  const output: number[] = [];
  for (const character of value.replace(/=+$/u, '').toUpperCase()) {
    const index = alphabet.indexOf(character);
    if (index < 0) throw new Error('Invalid base32 fixture value.');
    accumulator = (accumulator << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      output.push((accumulator >>> bits) & 0xff);
    }
  }
  return Buffer.from(output);
}
