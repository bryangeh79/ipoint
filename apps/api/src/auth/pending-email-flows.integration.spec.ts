import { createHash, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { accounts, markets, migrate } from '@ipoint/database';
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
import { TransactionCommissionOutboxWorker } from '../transaction/transaction-commission-outbox.worker.js';
import { AUTH_RATE_LIMITER } from './auth.constants.js';
import { AuthService } from './auth.service.js';
import type { InMemoryRateLimiter } from './rate-limit.port.js';

const databaseUrl = process.env['DATABASE_URL'];
interface Issued {
  otp_id: string;
  expires_at: string;
  development_code: string;
}

describe.skipIf(!databaseUrl)('Independent registrations and resets', () => {
  let app: INestApplication;
  let server: Server;
  let database: DatabaseService;
  const mine = 'My-Own-Password-123!';
  const theirs = 'Someone-Elses-Password-456!';
  const newEmail = () => `${randomUUID()}@example.com`;

  const post = (path: string, body: object) =>
    supertest(server).post(`/api/v1/auth/${path}`).send(body);
  const registration = (email: string, overrides: object = {}) => ({
    email,
    password: mine,
    account_country: 'MY',
    terms_version: 'v1',
    disclaimer_version: 'v1',
    privacy_version: 'v1',
    locale: 'en-MY',
    ...overrides,
  });
  const start = async (email: string, overrides: object = {}) =>
    (
      await post(
        'registration/initiate',
        registration(email, overrides),
      ).expect(202)
    ).body as Issued;
  const verify = (otp_id: string, code: string) =>
    post('registration/verify', { otp_id, code });
  const complete = (otp_id: string, idempotency_key: string = randomUUID()) =>
    post('registration/complete', { otp_id, idempotency_key });
  const signIn = async (email: string, password: string) =>
    (await post('login', { email, password })).status;
  const startReset = async (email: string) =>
    (await post('password-reset/initiate', { email }).expect(202))
      .body as Issued;
  const verifyReset = (issued: Issued) =>
    post('password-reset/verify', {
      otp_id: issued.otp_id,
      code: issued.development_code,
    });
  const completeReset = (otp_id: string, new_password: string) =>
    post('password-reset/complete', {
      otp_id,
      new_password,
      idempotency_key: randomUUID(),
    });
  const codeError = (body: unknown) =>
    (body as { error?: { code?: string } }).error?.code;
  const row = async (id: string) =>
    (
      await database.pool.query<Record<string, unknown>>(
        'SELECT * FROM member_email_otps WHERE id = $1',
        [id],
      )
    ).rows[0];

  async function createAccount(): Promise<string> {
    const email = newEmail();
    const [account] = await database.db
      .insert(accounts)
      .values({
        publicId: `acct_${randomUUID()}`,
        email,
        accountCountry: 'MY',
        status: 'ACTIVE',
      })
      .returning({ id: accounts.id });
    await app.get(AuthService).setPassword(account?.id ?? '', mine);
    return email;
  }

  beforeAll(async () => {
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('LOG_LEVEL', 'silent');
    vi.stubEnv(
      'AUTH_OTP_PEPPER',
      'pending-flows-integration-pepper-at-least-32-chars',
    );
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(TransactionCommissionOutboxWorker)
      .useValue({})
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApplication(app, {
      enableShutdownHooks: false,
      scanSwaggerRoutes: false,
    });
    await app.listen(0, '127.0.0.1');
    server = app.getHttpServer() as Server;
    database = app.get(DatabaseService);
    await migrate(database.pool);
    await database.db
      .insert(markets)
      .values(
        ['MY', 'SG'].map((code) => ({
          code,
          name: `${code} Market`,
          status: 'ACTIVE' as const,
          currencyCode: code === 'MY' ? 'MYR' : 'SGD',
          timezone: 'Asia/Kuala_Lumpur',
          defaultLocale: 'en-MY',
        })),
      )
      .onConflictDoNothing();
  });

  beforeEach(() => {
    app.get<InMemoryRateLimiter>(AUTH_RATE_LIMITER).clear();
  });

  afterAll(async () => {
    await app?.close();
    vi.unstubAllEnvs();
  });

  it('leaves an earlier registration untouched by a later one', async () => {
    const email = newEmail();
    const first = await start(email);
    const before = await row(first.otp_id);
    const second = await start(email, {
      password: theirs,
      account_country: 'SG',
      referral_code: 'OTHERS12',
      terms_version: 'v2',
      disclaimer_version: 'v2',
      privacy_version: 'v2',
      locale: 'zh-SG',
    });
    expect(second.otp_id).not.toBe(first.otp_id);
    expect(await row(first.otp_id)).toEqual(before);
    expect(await row(second.otp_id)).toMatchObject({
      account_country: 'SG',
      referral_code: 'OTHERS12',
      terms_version: 'v2',
      disclaimer_version: 'v2',
      privacy_version: 'v2',
      locale: 'zh-SG',
    });

    await verify(first.otp_id, first.development_code).expect(200);
    await complete(first.otp_id).expect(200);
    expect(await signIn(email, mine)).toBe(200);
    expect(await signIn(email, theirs)).toBe(401);
  });

  it('refuses the code of one registration in another', async () => {
    const email = newEmail();
    const first = await start(email);
    let second = await start(email, { password: theirs });
    if (second.development_code === first.development_code) {
      second = await start(email, { password: theirs });
    }
    const wrong = await verify(first.otp_id, second.development_code);
    expect(wrong.status).toBe(400);
    expect(codeError(wrong.body)).toBe('AUTH_OTP_INVALID');
    expect((await complete(first.otp_id)).status).toBe(400);
    expect((await complete(second.otp_id)).status).toBe(400);
    expect(await signIn(email, theirs)).toBe(401);
    await verify(first.otp_id, first.development_code).expect(200);
  });

  it('resends only for its own registration', async () => {
    const email = newEmail();
    const first = await start(email);
    const second = await start(email, { password: theirs });
    await database.pool.query(
      `UPDATE member_email_otps
       SET created_at = created_at - interval '1 minute',
           resend_available_at = resend_available_at - interval '1 minute'
       WHERE id = $1`,
      [second.otp_id],
    );
    const before = await row(first.otp_id);
    const resent = await post('registration/resend', {
      otp_id: second.otp_id,
    }).expect(202);
    expect((resent.body as Issued).otp_id).toBe(second.otp_id);
    expect(await row(first.otp_id)).toEqual(before);
    await verify(first.otp_id, first.development_code).expect(200);
  });

  it('creates one account when two registrations finish together', async () => {
    for (let round = 0; round < 5; round += 1) {
      app.get<InMemoryRateLimiter>(AUTH_RATE_LIMITER).clear();
      const email = newEmail();
      const passwords = [mine, theirs];
      const flows = [
        await start(email, { password: mine }),
        await start(email, { password: theirs }),
      ];
      for (const flow of flows) {
        await verify(flow.otp_id, flow.development_code).expect(200);
      }
      const results = await Promise.all(
        flows.map(({ otp_id }) => complete(otp_id)),
      );
      expect(results.map(({ status }) => status).sort()).toEqual([200, 409]);
      const winner = results.findIndex(({ status }) => status === 200);
      expect(codeError(results[1 - winner]?.body)).toBe(
        'AUTH_MEMBER_ALREADY_EXISTS',
      );
      expect(await signIn(email, passwords[winner]!)).toBe(200);
      expect(await signIn(email, passwords[1 - winner]!)).toBe(401);
      // Trying again does not help the other one.
      expect((await complete(flows[1 - winner]!.otp_id)).status).toBe(409);
    }
  });

  it('gives simultaneous copies of one request a single registration', async () => {
    const email = newEmail();
    const body = registration(email, { idempotency_key: randomUUID() });
    const copies = await Promise.all(
      [1, 2, 3].map(() => post('registration/initiate', body)),
    );
    expect(copies.map(({ status }) => status)).toEqual([202, 202, 202]);
    expect(
      new Set(copies.map((copy) => (copy.body as Issued).otp_id)).size,
    ).toBe(1);
    const { rows } = await database.pool.query(
      'SELECT id FROM member_email_otps WHERE email = $1',
      [email],
    );
    expect(rows).toHaveLength(1);
  });

  it('stores a request digest that cannot be used to try passwords', async () => {
    const email = newEmail();
    const body = registration(email, { idempotency_key: randomUUID() });
    await post('registration/initiate', body).expect(202);
    const other = await post('registration/initiate', {
      ...body,
      password: theirs,
    });
    expect(other.status).toBe(409);
    expect(codeError(other.body)).toBe('AUTH_IDEMPOTENCY_CONFLICT');
    const digest = (password: string) =>
      createHash('sha256')
        .update(
          JSON.stringify({
            email,
            password,
            accountCountry: 'MY',
            referralCode: null,
            termsVersion: 'v1',
            disclaimerVersion: 'v1',
            privacyVersion: 'v1',
            locale: 'en-MY',
          }),
        )
        .digest('hex');
    const { rows } = await database.pool.query<{ request_hash: string }>(
      `SELECT request_hash FROM auth_idempotency_keys WHERE key = $1`,
      [(body as { idempotency_key?: string }).idempotency_key],
    );
    expect(rows[0]?.request_hash).not.toBe(digest(mine));
    expect(rows[0]?.request_hash).toBe(
      digest(app.get(AuthService).passwordFingerprint(mine)),
    );
  });

  it('does not let another request use a reset the owner verified', async () => {
    const email = await createAccount();
    const other = await startReset(email);
    const own = await startReset(email);
    await verifyReset(own).expect(200);
    expect((await completeReset(other.otp_id, theirs)).status).toBe(400);
    await completeReset(own.otp_id, 'Replacement-Password-789!').expect(204);
    expect(await signIn(email, theirs)).toBe(401);
    expect(await signIn(email, 'Replacement-Password-789!')).toBe(200);
  });

  it('ends the other pending resets of an account with the first one', async () => {
    const email = await createAccount();
    const flows = [await startReset(email), await startReset(email)];
    for (const flow of flows) await verifyReset(flow).expect(200);
    const results = await Promise.all(
      flows.map(({ otp_id }) => completeReset(otp_id, theirs)),
    );
    expect(results.map(({ status }) => status).sort()).toEqual([204, 400]);
  });

  it('refuses a verified reset after it expired', async () => {
    const email = await createAccount();
    const own = await startReset(email);
    await verifyReset(own).expect(200);
    await database.pool.query(
      `UPDATE member_email_otps
       SET created_at = now() - interval '2 hours',
           resend_available_at = now() - interval '1 hour',
           expires_at = now() - interval '1 second'
       WHERE id = $1`,
      [own.otp_id],
    );
    expect((await completeReset(own.otp_id, theirs)).status).toBe(400);
    expect(await signIn(email, mine)).toBe(200);
  });

  it('removes unfinished requests a day after they expired', async () => {
    const age = async (id: string, hours: number) =>
      database.pool.query(
        `UPDATE member_email_otps
         SET created_at = now() - interval '9 days',
             resend_available_at = now() - interval '9 days',
             expires_at = now() - make_interval(hours => $2)
         WHERE id = $1`,
        [id, hours],
      );
    const [old, oldReset, recent, finished] = [
      await start(newEmail()),
      await startReset(newEmail()),
      await start(newEmail()),
      await start(newEmail()),
    ];
    app.get<InMemoryRateLimiter>(AUTH_RATE_LIMITER).clear();
    await verify(finished.otp_id, finished.development_code).expect(200);
    await complete(finished.otp_id).expect(200);
    await age(old.otp_id, 25);
    await age(oldReset.otp_id, 25);
    await age(recent.otp_id, 23);
    await age(finished.otp_id, 25);
    await start(newEmail());
    expect(await row(old.otp_id)).toBeUndefined();
    expect(await row(oldReset.otp_id)).toBeUndefined();
    expect(await row(recent.otp_id)).toBeDefined();
    expect(await row(finished.otp_id)).toBeDefined();
  });
});
