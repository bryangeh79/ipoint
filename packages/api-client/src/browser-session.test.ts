// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClient, ApiError } from './index.js';

const BASE = '/api/v1';
const PENDING = 'ipoint.member.sign-out-pending';

/** Node replaces the storage of jsdom, so the tests bring their own. */
function memoryStorage() {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

type Answer = Response | Error | Promise<Response>;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function session(accessToken: string, accountId = 'account-1'): Response {
  return json(200, {
    accountId,
    accessToken,
    accessExpiresAt: '2026-12-23T00:15:00.000Z',
    refreshExpiresAt: '2027-01-22T00:00:00.000Z',
  });
}

const ended = () =>
  json(401, { error: { code: 'AUTH_SESSION_INVALID', message: 'Ended.' } });

/** Answers each request by path, and records what the page sent. */
function server(routes: Record<string, (init: RequestInit) => Answer>) {
  const calls: Array<{ path: string; init: RequestInit }> = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init = {}) => {
    const path = (input as string).slice(BASE.length);
    calls.push({ path, init });
    const answer = await routes[path]!(init);
    if (answer instanceof Error) throw answer;
    return answer;
  });
  return calls;
}

const bearer = (init: RequestInit) =>
  new Headers(init.headers).get('authorization');

describe('browser session', () => {
  let client: ApiClient;
  let expired: ReturnType<typeof vi.fn<(code?: string) => void>>;

  beforeEach(() => {
    vi.stubGlobal('localStorage', memoryStorage());
    client = new ApiClient(BASE, { browserSession: 'member' });
    expired = vi.fn<(code?: string) => void>();
    client.onSessionExpired = expired;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('signs in through the cookie endpoint and stores nothing', async () => {
    const calls = server({ '/auth/browser/member/login': () => session('a1') });
    await client.login('a@example.com', 'password-123456');
    expect(client.isAuthenticated).toBe(true);
    expect(client.tokens?.refreshToken).toBeUndefined();
    expect(calls[0]!.init).toMatchObject({
      method: 'POST',
      credentials: 'include',
    });
    expect(window.localStorage.length).toBe(0);
  });

  it('reports a refused sign-in with its code', async () => {
    server({
      '/auth/browser/member/login': () =>
        json(401, { error: { code: 'AUTH_INVALID_CREDENTIALS' } }),
    });
    await expect(client.login('a@example.com', 'wrong')).rejects.toMatchObject({
      status: 401,
      body: { code: 'AUTH_INVALID_CREDENTIALS' },
    });
    expect(expired).not.toHaveBeenCalled();
  });

  it('restores once for callers that ask together, without a token in the request', async () => {
    const calls = server({
      '/auth/browser/member/refresh': () => session('a1'),
    });
    expect(
      await Promise.all([
        client.restoreSession(),
        client.attemptSessionRestore(),
      ]),
    ).toEqual(['restored', true]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.init.body).toBeUndefined();
    expect(await client.restoreSession()).toBe('restored');
    expect(calls).toHaveLength(1);
  });

  it.each([
    ['signed-out', () => ended()],
    ['unavailable', () => new TypeError('offline')],
    ['unavailable', () => json(429, { error: { code: 'AUTH_RATE_LIMITED' } })],
    ['unavailable', () => json(503, {})],
  ] as const)(
    'answers %s and does not report an expiry',
    async (result, answer) => {
      server({ '/auth/browser/member/refresh': answer });
      expect(await client.restoreSession()).toBe(result);
      expect(client.isAuthenticated).toBe(false);
      expect(expired).not.toHaveBeenCalled();
    },
  );

  it('lets a request made during the restore wait for it', async () => {
    let finish!: (response: Response) => void;
    server({
      '/auth/browser/member/refresh': () =>
        new Promise<Response>((resolve) => (finish = resolve)),
      '/members/me': (init) =>
        bearer(init) === 'Bearer a1' ? json(200, { ok: true }) : ended(),
    });
    const restore = client.restoreSession();
    const profile = client.get('/members/me');
    await vi.waitFor(() => expect(finish).toBeDefined());
    await new Promise((resolve) => setTimeout(resolve, 5));
    finish(session('a1'));
    expect(await restore).toBe('restored');
    expect((await profile).data).toEqual({ ok: true });
  });

  it('renews an expired access token and repeats the request once', async () => {
    const calls = server({
      '/auth/browser/member/refresh': () => session('a2'),
      '/items': (init) =>
        bearer(init) === 'Bearer a2' ? json(200, []) : ended(),
    });
    client.setTokens({
      accessToken: 'a1',
      accessExpiresAt: '',
      accountId: 'account-1',
    });
    await Promise.all([client.get('/items'), client.get('/items')]);
    expect(calls.filter(({ path }) => path.endsWith('/refresh'))).toHaveLength(
      1,
    );
  });

  it('stays signed in when the renewal could not reach the server', async () => {
    server({
      '/auth/browser/member/refresh': () => new TypeError('offline'),
      '/items': () => ended(),
    });
    client.setTokens({ accessToken: 'a1', accessExpiresAt: '' });
    await expect(client.get('/items')).rejects.toMatchObject({ status: 0 });
    expect(client.isAuthenticated).toBe(true);
    expect(expired).not.toHaveBeenCalled();
  });

  it('does not continue as an account that another tab signed in', async () => {
    const calls = server({
      '/auth/browser/member/refresh': () => session('b1', 'account-2'),
      '/items': () => ended(),
    });
    client.setTokens({
      accessToken: 'a1',
      accessExpiresAt: '',
      accountId: 'account-1',
    });
    await expect(client.post('/items', {})).rejects.toBeInstanceOf(ApiError);
    expect(calls.filter(({ path }) => path === '/items')).toHaveLength(1);
    expect(client.isAuthenticated).toBe(false);
    expect(expired).toHaveBeenCalledWith('SESSION_ACCOUNT_CHANGED');
  });

  describe('sign-out', () => {
    it('tells the server and does not report an expiry', async () => {
      const calls = server({
        '/auth/browser/member/logout': () =>
          new Response(null, { status: 204 }),
      });
      client.setTokens({ accessToken: 'a1', accessExpiresAt: '' });
      const done = client.logout();
      expect(client.isAuthenticated).toBe(false);
      expect(await done).toBe(true);
      expect(bearer(calls[0]!.init)).toBe('Bearer a1');
      expect(calls[0]!.init.credentials).toBe('include');
      expect(window.localStorage.getItem(PENDING)).toBeNull();
      expect(expired).not.toHaveBeenCalled();
    });

    it('finishes an offline sign-out before a reload could restore it', async () => {
      server({ '/auth/browser/member/logout': () => new TypeError('offline') });
      client.setTokens({ accessToken: 'a1', accessExpiresAt: '' });
      expect(await client.logout()).toBe(false);

      vi.restoreAllMocks();
      const calls = server({
        '/auth/browser/member/logout': () =>
          new Response(null, { status: 204 }),
        '/auth/browser/member/refresh': () => ended(),
      });
      const reloaded = new ApiClient(BASE, { browserSession: 'member' });
      expect(await reloaded.restoreSession()).toBe('signed-out');
      expect(calls.map(({ path }) => path)).toEqual([
        '/auth/browser/member/logout',
      ]);
      expect(window.localStorage.getItem(PENDING)).toBeNull();
    });

    it('drops a renewal that arrives after the sign-out', async () => {
      let finish!: (response: Response) => void;
      server({
        '/auth/browser/member/refresh': () =>
          new Promise<Response>((resolve) => (finish = resolve)),
        '/auth/browser/member/logout': () =>
          new Response(null, { status: 204 }),
      });
      const restore = client.restoreSession();
      await client.logout();
      finish(session('a1'));
      expect(await restore).toBe('signed-out');
      expect(client.isAuthenticated).toBe(false);
    });
  });

  it('leaves a client without the option on its former endpoints', async () => {
    const calls = server({
      '/auth/refresh': () => session('n2'),
      '/items': (init) =>
        bearer(init) === 'Bearer n2' ? json(200, []) : ended(),
    });
    const admin = new ApiClient(BASE);
    admin.setTokens({
      accessToken: 'n1',
      refreshToken: 'r1',
      accessExpiresAt: '',
    });
    await admin.get('/items');
    expect(calls[1]).toMatchObject({
      path: '/auth/refresh',
      init: { body: JSON.stringify({ refresh_token: 'r1' }) },
    });
    expect(calls[1]!.init.credentials).toBeUndefined();
  });
});
