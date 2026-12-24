import { Logger } from '@nestjs/common';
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
import {
  startFakeEmailProvider,
  type ProviderReply,
} from '../__tests__/fake-email-provider.js';
import {
  composeCodeEmail,
  ResendEmailCodeSender,
} from './email-code.sender.js';

const apiKey = 'synthetic-provider-key';
const message = {
  to: 'someone@example.com',
  code: '482915',
  purpose: 'REGISTRATION' as const,
  ttlSeconds: 600,
  requestId: 'request-1',
};

describe('ResendEmailCodeSender', () => {
  let provider: Awaited<ReturnType<typeof startFakeEmailProvider>>;
  let logged: unknown[][];

  beforeAll(async () => {
    provider = await startFakeEmailProvider();
  });
  afterAll(() => provider.close());
  beforeEach(() => {
    provider.requests.length = 0;
    provider.replies.length = 0;
    logged = [];
    for (const level of ['log', 'warn', 'error'] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation((...args) => {
        logged.push([level, ...(args as unknown[])]);
      });
    }
  });
  afterEach(() => {
    const text = JSON.stringify(logged);
    for (const secret of [apiKey, message.code, message.to]) {
      expect(text).not.toContain(secret);
    }
    vi.restoreAllMocks();
  });

  async function send(
    replies: Array<ProviderReply | null>,
    options: { endpoint?: string } = {},
  ) {
    provider.replies.push(...replies);
    const sender = new ResendEmailCodeSender({
      apiKey,
      from: 'iPoint <codes@example.com>',
      endpoint: provider.endpoint,
      timeoutMs: 200,
      retryDelayMs: 5,
      ...options,
    });
    sender.send(message);
    await sender.settled();
    return logged.at(-1);
  }

  it('sends the code once when the provider accepts it', async () => {
    expect(await send([{ status: 200 }])).toMatchObject([
      'log',
      { attempt: 1, reason: '200', requestId: 'request-1' },
      expect.any(String),
    ]);
    expect(provider.requests).toHaveLength(1);
    expect(provider.requests[0]).toMatchObject({
      headers: { authorization: `Bearer ${apiKey}` },
      body: { from: 'iPoint <codes@example.com>', to: [message.to] },
    });
    expect(provider.requests[0]?.body.text).toContain(message.code);
  });

  it.each<[string, ProviderReply]>([
    ['an invalid key', { status: 401, name: 'validation_error' }],
    ['a refused address', { status: 403, name: 'validation_error' }],
    ['a used-up quota', { status: 429, name: 'daily_quota_exceeded' }],
    ['a reused key', { status: 409, name: 'invalid_idempotent_request' }],
    [
      'a long requested pause',
      {
        status: 429,
        name: 'rate_limit_exceeded',
        headers: { 'retry-after': '60' },
      },
    ],
  ])('does not repeat after %s', async (_name, reply) => {
    expect(await send([reply])).toMatchObject([
      'error',
      { attempt: 1, reason: `${reply.status} ${reply.name}` },
      expect.any(String),
    ]);
    expect(provider.requests).toHaveLength(1);
  });

  it.each<[string, ProviderReply | null]>([
    ['a timeout', null],
    ['a server error', { status: 500, name: 'application_error' }],
    [
      'a rate limit',
      {
        status: 429,
        name: 'rate_limit_exceeded',
        headers: { 'retry-after': '0' },
      },
    ],
    [
      'a request still in progress',
      { status: 409, name: 'concurrent_idempotent_requests' },
    ],
  ])(
    'repeats the same email with the same key after %s',
    async (_name, reply) => {
      expect(await send([reply, { status: 200 }])).toMatchObject([
        'log',
        { attempt: 2 },
        expect.any(String),
      ]);
      const [first, second] = provider.requests;
      expect(provider.requests).toHaveLength(2);
      expect(first?.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/u);
      expect(second?.headers['idempotency-key']).toBe(
        first?.headers['idempotency-key'],
      );
      expect(second?.body).toEqual(first?.body);
    },
  );

  it('uses another key for the next email', async () => {
    await send([]);
    await send([]);
    const keys = provider.requests.map((r) => r.headers['idempotency-key']);
    expect(new Set(keys).size).toBe(2);
  });

  it('gives up after three attempts', async () => {
    expect(await send([null, null, null])).toMatchObject([
      'error',
      { attempt: 3, reason: 'TIMEOUT' },
      expect.any(String),
    ]);
    expect(provider.requests).toHaveLength(3);
  });

  it('survives an unreachable provider', async () => {
    expect(
      await send([], { endpoint: 'http://127.0.0.1:1/emails' }),
    ).toMatchObject([
      'error',
      { attempt: 3, reason: 'NETWORK' },
      expect.any(String),
    ]);
  });
});

describe('composeCodeEmail', () => {
  it('states the code and validity in Chinese and English', () => {
    const { subject, text } = composeCodeEmail(message);
    expect(subject).toBe('iPoint 注册验证码 / registration code');
    expect(subject).not.toContain(message.code);
    expect(text.split(message.code)).toHaveLength(3);
    expect(text).toContain('10 分钟内有效');
    expect(text).toContain('Valid for 10 minutes');
    expect(text).toContain('只能用在申请它的页面');
    expect(text).toContain('works only on the page that requested it');
  });

  it('follows the configured validity', () => {
    const email = (ttlSeconds: number) =>
      composeCodeEmail({ code: '1', purpose: 'PASSWORD_RESET', ttlSeconds });
    expect(email(60).text).toContain('Valid for 1 minute.');
    expect(email(90).text).toContain('90 秒内有效');
    expect(email(90).subject).toBe(
      'iPoint 重设密码验证码 / password reset code',
    );
  });
});
