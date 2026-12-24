import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { accounts, migrate } from '@ipoint/database';
import type { Server } from 'node:http';
import supertest from 'supertest';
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
import { startFakeEmailProvider } from '../__tests__/fake-email-provider.js';
import { AppModule } from '../app.module.js';
import { configureApplication } from '../app.setup.js';
import { DatabaseService } from '../database/database.service.js';
import { TransactionCommissionOutboxWorker } from '../transaction/transaction-commission-outbox.worker.js';
import { AUTH_EMAIL_CODES, AUTH_RATE_LIMITER } from './auth.constants.js';
import { AuthService } from './auth.service.js';
import { ResendEmailCodeSender } from './email-code.sender.js';
import type { InMemoryRateLimiter } from './rate-limit.port.js';

const databaseUrl = process.env['DATABASE_URL'];

describe.skipIf(!databaseUrl)('Codes by email over HTTP', () => {
  let app: INestApplication;
  let server: Server;
  let database: DatabaseService;
  let provider: Awaited<ReturnType<typeof startFakeEmailProvider>>;
  let sender: ResendEmailCodeSender;

  const registration = (email: string) => ({
    email,
    password: 'Registration-Password-123!',
    account_country: 'MY',
    terms_version: 'v1',
    disclaimer_version: 'v1',
    privacy_version: 'v1',
    locale: 'en-MY',
  });
  const post = (path: string, body: object) =>
    supertest(server).post(`/api/v1/auth/${path}`).send(body);

  async function createAccount(): Promise<string> {
    const email = `${randomUUID()}@example.com`;
    const [account] = await database.db
      .insert(accounts)
      .values({
        publicId: `acct_${randomUUID()}`,
        email,
        accountCountry: 'MY',
        status: 'ACTIVE',
      })
      .returning({ id: accounts.id });
    await app
      .get(AuthService)
      .setPassword(account?.id ?? '', 'Original-Password-123!');
    return email;
  }

  /** The codes in the emails delivered since the last call, by address. */
  async function received(): Promise<Array<{ to?: string; code?: string }>> {
    await sender.settled();
    return provider.requests.splice(0).map(({ body }) => ({
      to: body.to[0],
      code: /\d{6}/u.exec(body.text)?.[0],
    }));
  }

  beforeAll(async () => {
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('LOG_LEVEL', 'silent');
    vi.stubEnv(
      'AUTH_OTP_PEPPER',
      'email-code-integration-pepper-at-least-32-characters',
    );
    provider = await startFakeEmailProvider();
    sender = new ResendEmailCodeSender({
      apiKey: 'synthetic-provider-key',
      from: 'codes@example.com',
      endpoint: provider.endpoint,
      timeoutMs: 1_500,
      retryDelayMs: 5,
    });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(AUTH_EMAIL_CODES)
      .useValue(sender)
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
  });

  beforeEach(() => {
    app.get<InMemoryRateLimiter>(AUTH_RATE_LIMITER).clear();
  });

  afterEach(async () => {
    provider.replies.length = 0;
    await received();
  });

  afterAll(async () => {
    await app?.close();
    await provider?.close();
    vi.unstubAllEnvs();
  });

  it('emails the registration code, keeps it out of the response and accepts it', async () => {
    const email = `${randomUUID()}@example.com`;
    const response = await post('registration/initiate', registration(email));
    expect(response.status).toBe(202);
    expect(response.body).toEqual({
      otp_id: expect.any(String) as unknown,
      expires_at: expect.any(String) as unknown,
      delivery_status: 'QUEUED',
    });
    const [mail, ...others] = await received();
    expect(others).toEqual([]);
    expect(mail?.to).toBe(email);
    const { otp_id } = response.body as { otp_id: string };
    await post('registration/verify', { otp_id, code: mail?.code }).expect(200);
  });

  it('answers a registration for an existing account the same way', async () => {
    const known = await post(
      'registration/initiate',
      registration(await createAccount()),
    );
    const fresh = await post(
      'registration/initiate',
      registration(`${randomUUID()}@example.com`),
    );
    expect(known.status).toBe(202);
    expect(fresh.status).toBe(202);
    expect(Object.keys(known.body as object)).toEqual(
      Object.keys(fresh.body as object),
    );
    expect(await received()).toHaveLength(2);
  });

  it.each([
    ['password-reset/initiate', (email: string) => ({ email })],
    [
      'otp/issue',
      (destination: string) => ({ destination, purpose: 'PASSWORD_RESET' }),
    ],
  ])(
    '%s emails only existing accounts and answers alike without waiting',
    async (path, body) => {
      const email = await createAccount();
      provider.replies.push(null);
      const startedAt = performance.now();
      const known = await post(path, body(email));
      // The provider is still holding its answer at this point.
      expect(performance.now() - startedAt).toBeLessThan(1_000);
      const unknown = await post(path, body(`${randomUUID()}@example.com`));
      expect(known.status).toBe(202);
      expect(unknown.status).toBe(202);
      for (const response of [known, unknown]) {
        expect(response.body).toEqual({
          otp_id: expect.any(String) as unknown,
          expires_at: expect.any(String) as unknown,
          delivery_status: 'QUEUED',
        });
      }
      const mails = await received();
      expect(new Set(mails.map(({ to }) => to))).toEqual(new Set([email]));
      expect(new Set(mails.map(({ code }) => code)).size).toBe(1);
    },
  );

  it('emails the code of a merchant registration', async () => {
    const destination = `${randomUUID()}@example.com`;
    const issued = await post('otp/issue', {
      destination,
      purpose: 'EMAIL_VERIFICATION',
    });
    expect(issued.body).not.toHaveProperty('development_code');
    const [mail] = await received();
    expect(mail?.to).toBe(destination);
    await post('otp/verify', {
      otp_id: (issued.body as { otp_id: string }).otp_id,
      code: mail?.code,
    }).expect(200);
  });

  it('allows a new code after a failed email, but only after the cooldown', async () => {
    const email = `${randomUUID()}@example.com`;
    provider.replies.push({ status: 403, name: 'validation_error' });
    const response = await post('registration/initiate', registration(email));
    expect(response.status).toBe(202);
    const { otp_id } = response.body as { otp_id: string };
    const [lost] = await received();

    await post('registration/resend', { otp_id }).expect(429);
    expect(await received()).toEqual([]);

    await database.pool.query(
      `UPDATE member_email_otps
       SET created_at = created_at - interval '1 minute',
           resend_available_at = resend_available_at - interval '1 minute'
       WHERE id = $1`,
      [otp_id],
    );
    await post('registration/resend', { otp_id }).expect(202);
    const [mail] = await received();
    expect(mail?.to).toBe(email);
    if (lost?.code !== mail?.code) {
      await post('registration/verify', { otp_id, code: lost?.code }).expect(
        400,
      );
    }
    await post('registration/verify', { otp_id, code: mail?.code }).expect(200);
  });

  it('keeps counting requests whose email failed and does not email a replay', async () => {
    const email = `${randomUUID()}@example.com`;
    const body = { ...registration(email), idempotency_key: randomUUID() };
    provider.replies.push(
      ...Array.from({ length: 3 }, () => ({ status: 401 })),
    );
    await post('registration/initiate', body).expect(202);
    await post('registration/initiate', body).expect(202);
    expect(await received()).toHaveLength(1);
    await post('registration/initiate', registration(email)).expect(202);
    await post('registration/initiate', registration(email)).expect(202);
    await post('registration/initiate', registration(email)).expect(429);
    expect(await received()).toHaveLength(2);
  });
});
