import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { accounts, migrate } from '@ipoint/database';
import type { Request } from 'express';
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
    // Lets one test client stand for several network addresses.
    app.use((request: Request, _response: unknown, next: () => void): void => {
      const ip = request.headers['x-test-ip'];
      if (ip) Object.defineProperty(request, 'ip', { value: ip });
      next();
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

  it('never stores the code and repeats a request without it', async () => {
    const email = `${randomUUID()}@example.com`;
    const body = { ...registration(email), idempotency_key: randomUUID() };
    const first = await post('registration/initiate', body).expect(202);
    const replay = await post('registration/initiate', body).expect(202);
    expect(replay.body).toEqual(first.body);
    const mails = await received();
    expect(mails).toHaveLength(1);
    const { rows } = await database.pool.query<{ stored: string }>(
      `SELECT row_to_json(k)::text AS stored FROM auth_idempotency_keys k WHERE key = $1
       UNION ALL
       SELECT row_to_json(o)::text FROM member_email_otps o WHERE email = $2`,
      [body.idempotency_key, email],
    );
    expect(rows).toHaveLength(2);
    for (const { stored } of rows) {
      expect(stored).not.toMatch(
        new RegExp(`(?<![0-9a-f.])${mails[0]?.code}(?![0-9a-f])`, 'u'),
      );
    }
    const replayed = await database.pool.query<{ response: object }>(
      'SELECT response FROM auth_idempotency_keys WHERE key = $1',
      [body.idempotency_key],
    );
    expect(Object.keys(replayed.rows[0]?.response ?? {}).sort()).toEqual([
      'expiresAt',
      'id',
    ]);
  });

  describe('limit per address', () => {
    const attempt = (path: string, body: object, ip: string) =>
      post(path, body).set('x-test-ip', ip);
    const otpIssue = (destination: string, purpose: string) => ({
      destination,
      purpose,
    });

    /** Moves the clock of the limiter, not of the database. */
    const passTime = (seconds: number) => {
      const now = Date.now();
      vi.spyOn(Date, 'now').mockReturnValue(now + seconds * 1000);
    };
    afterEach(() => {
      vi.restoreAllMocks();
    });

    async function resend(otpId: string, ip: string) {
      await database.pool.query(
        `UPDATE member_email_otps
         SET created_at = created_at - interval '1 minute',
             resend_available_at = resend_available_at - interval '1 minute'
         WHERE id = $1`,
        [otpId],
      );
      return attempt('registration/resend', { otp_id: otpId }, ip);
    }

    it('adds up every way to request a code, from any network address', async () => {
      const email = await createAccount();
      const started = await attempt(
        'registration/initiate',
        registration(email),
        '10.0.0.1',
      );
      expect(started.status).toBe(202);
      const { otp_id } = started.body as { otp_id: string };
      expect((await resend(otp_id, '10.0.0.2')).status).toBe(202);
      const reset = await attempt(
        'password-reset/initiate',
        { email: email.toUpperCase() },
        '10.0.0.3',
      );
      expect(reset.status).toBe(202);
      for (const [index, purpose] of [
        'EMAIL_VERIFICATION',
        'PASSWORD_RESET',
      ].entries()) {
        const issued = await attempt(
          'otp/issue',
          otpIssue(email, purpose),
          `10.0.1.${index}`,
        );
        expect(issued.status).toBe(202);
      }
      const mails = await received();
      expect(mails).toHaveLength(5);

      const refused = [
        await resend(otp_id, '10.0.2.1'),
        await attempt('registration/initiate', registration(email), '10.0.2.2'),
        await attempt('password-reset/initiate', { email }, '10.0.2.3'),
        await attempt(
          'otp/issue',
          otpIssue(email, 'EMAIL_VERIFICATION'),
          '10.0.2.4',
        ),
        await attempt(
          'otp/issue',
          otpIssue(email, 'PASSWORD_RESET'),
          '10.0.2.5',
        ),
      ];
      expect(refused.map(({ status }) => status)).toEqual(
        refused.map(() => 429),
      );
      expect(await received()).toEqual([]);

      // The codes already sent still work; the second one replaced the first.
      await post('registration/verify', {
        otp_id,
        code: mails[1]?.code,
      }).expect(200);
      await post('password-reset/verify', {
        otp_id: (reset.body as { otp_id: string }).otp_id,
        code: mails[2]?.code,
      }).expect(200);
      // Another address is not affected.
      await attempt(
        'password-reset/initiate',
        { email: await createAccount() },
        '10.0.2.6',
      ).expect(202);
    });

    it('refuses alike with and without an account', async () => {
      const answers: unknown[] = [];
      for (const email of [
        await createAccount(),
        `${randomUUID()}@example.com`,
      ]) {
        const statuses: number[] = [];
        for (let index = 0; index < 6; index += 1) {
          const response = await attempt(
            'otp/issue',
            otpIssue(email, 'PASSWORD_RESET'),
            `10.1.0.${index}`,
          );
          statuses.push(response.status);
        }
        const refusals = [
          await attempt('password-reset/initiate', { email }, '10.1.1.1'),
          await attempt(
            'registration/initiate',
            registration(email),
            '10.1.1.2',
          ),
        ];
        answers.push([
          statuses,
          refusals.map(({ status, body }) => [
            status,
            { ...(body as object), requestId: undefined, timestamp: undefined },
          ]),
        ]);
      }
      expect(answers[0]).toEqual(answers[1]);
      const refusal = [
        429,
        expect.objectContaining({
          error: expect.objectContaining({
            code: 'AUTH_RATE_LIMITED',
          }) as unknown,
        }),
      ];
      expect(answers[0]).toEqual([
        [202, 202, 202, 202, 202, 429],
        [refusal, refusal],
      ]);
    });

    it('stops at ten in a day, not counting refused requests', async () => {
      const email = `${randomUUID()}@example.com`;
      const accepted = async (hour: number) => {
        let count = 0;
        for (let index = 0; index < 8; index += 1) {
          const { status } = await attempt(
            'otp/issue',
            otpIssue(email, 'PASSWORD_RESET'),
            `10.2.${hour}.${index}`,
          );
          if (status === 202) count += 1;
        }
        return count;
      };
      expect(await accepted(0)).toBe(5);
      passTime(3_601);
      expect(await accepted(1)).toBe(5);
      vi.restoreAllMocks();
      passTime(7_300);
      expect(await accepted(2)).toBe(0);
      vi.restoreAllMocks();
      passTime(86_401);
      expect(await accepted(3)).toBe(5);
    });
  });
});
