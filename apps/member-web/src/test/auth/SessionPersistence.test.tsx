// @vitest-environment jsdom
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { ApiClient } from '@ipoint/api-client';
import i18n from '../../i18n';
import { AuthProvider } from '../../auth/AuthProvider';
import { ProtectedRoute } from '../../auth/ProtectedRoute';
import { useAuth } from '../../auth/useAuth';
import { LoginPage } from '../../pages/LoginPage';

// The real API client runs against a stubbed server that keeps the sign-in the
// way the HttpOnly cookie does: this code can use it but never read it.
const BASE = 'http://localhost:3000/api/v1';
const SESSION = `${BASE}/auth/browser/member`;
const PASSWORD = 'Correct-Password-1';

type Reply = Response | Promise<Response>;

const fetchMock = vi.fn<typeof fetch>();
let cookie: string | null;
let stored: Map<string, string>;
let overrides: Record<string, () => Reply>;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function serve(url: string, init?: RequestInit): Reply {
  const override = overrides[url];
  if (override) return override();
  if (url === `${SESSION}/login`) {
    const { email, password } = JSON.parse(String(init?.body)) as {
      email: string;
      password: string;
    };
    if (password !== PASSWORD)
      return json(401, { error: { code: 'AUTH_INVALID_CREDENTIALS' } });
    cookie = email.split('@')[0]!;
  } else if (url === `${SESSION}/logout`) {
    cookie = null;
    return new Response(null, { status: 204 });
  } else if (url === `${BASE}/members/me`) {
    const id = new Headers(init?.headers).get('authorization')?.slice(13);
    return json(200, { id, email: `${id}@example.test` });
  }
  if (!cookie) return json(401, { error: { code: 'AUTH_SESSION_INVALID' } });
  return json(200, { accountId: cookie, accessToken: `token-${cookie}` });
}

function calls(url: string) {
  return fetchMock.mock.calls.filter(([target]) => String(target) === url);
}

function Page() {
  const { user, logout } = useAuth();
  const { pathname, search } = useLocation();
  return (
    <div>
      <p>{pathname + search}</p>
      <p>Hello {user?.email}</p>
      <button onClick={() => void logout()}>Log out</button>
    </div>
  );
}

/** Opens the app as a page load does: with a new, empty client. */
function open(path: string) {
  const client = new ApiClient(BASE, { browserSession: 'member' });
  const view = render(
    <StrictMode>
      <MemoryRouter initialEntries={[path]}>
        <AuthProvider apiClient={client}>
          <Routes>
            <Route
              path="/login"
              element={
                <ProtectedRoute requireGuest>
                  <LoginPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="*"
              element={
                <ProtectedRoute>
                  <Page />
                </ProtectedRoute>
              }
            />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    </StrictMode>,
  );
  return { client, ...view };
}

async function signIn(name: string, password = PASSWORD) {
  const user = userEvent.setup();
  await user.type(
    await screen.findByLabelText(/^email/iu),
    `${name}@example.test`,
  );
  await user.type(screen.getByLabelText(/^password/iu), password);
  await user.click(screen.getByRole('button', { name: 'Log In' }));
}

function loginForm() {
  return screen.findByRole('button', { name: 'Log In' });
}

describe('Staying signed in', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en');
    stored = new Map();
    const storage = {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    };
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('sessionStorage', storage);
    cookie = 'alice';
    overrides = {};
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (input, init) =>
      serve(String(input), init),
    );
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps the page and its address after a reload', async () => {
    open('/merchants?query=coffee&page=2');
    expect(screen.queryByRole('button', { name: 'Log In' })).toBeNull();
    expect(
      await screen.findByText('/merchants?query=coffee&page=2'),
    ).toBeInTheDocument();
    expect(screen.getByText('Hello alice@example.test')).toBeInTheDocument();
    expect(calls(`${SESSION}/refresh`)).toHaveLength(1);
  });

  it('shows the sign-in form without an expiry message when signed out', async () => {
    cookie = null;
    open('/wallet');
    await loginForm();
    expect(document.body).not.toHaveTextContent(/expired/iu);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['cannot be reached', () => Promise.reject(new TypeError('offline'))],
    ['is busy', () => json(429, { error: { code: 'AUTH_RATE_LIMITED' } })],
    ['has a fault', () => json(500, { error: { code: 'INTERNAL_ERROR' } })],
  ])('offers a retry when the server %s', async (_, reply) => {
    overrides[`${SESSION}/refresh`] = reply;
    open('/wallet?tab=history');
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.queryByRole('button', { name: 'Log In' })).toBeNull();

    overrides = {};
    await userEvent.click(retry);
    expect(await screen.findByText('/wallet?tab=history')).toBeInTheDocument();
  });

  it('offers a retry when only the profile fails to load', async () => {
    overrides[`${BASE}/members/me`] = () => json(503, {});
    open('/wallet');
    const retry = await screen.findByRole('button', { name: 'Retry' });
    overrides = {};
    await userEvent.click(retry);
    expect(
      await screen.findByText('Hello alice@example.test'),
    ).toBeInTheDocument();
  });

  it('signs out on the server, and hides the member before it answers', async () => {
    let answer = (_: Response) => {};
    const first = open('/wallet');
    await screen.findByText('Hello alice@example.test');
    overrides[`${SESSION}/logout`] = () => {
      cookie = null;
      return new Promise((resolve) => (answer = resolve));
    };
    await userEvent.click(screen.getByRole('button', { name: 'Log out' }));

    expect(document.body).not.toHaveTextContent('alice');
    expect(screen.queryByRole('button', { name: 'Log In' })).toBeNull();
    const [, init] = calls(`${SESSION}/logout`)[0]!;
    expect(new Headers(init?.headers).get('authorization')).toBe(
      'Bearer token-alice',
    );
    expect(init?.credentials).toBe('include');
    act(() => answer(new Response(null, { status: 204 })));
    await loginForm();

    await signIn('bob');
    expect(await screen.findByText('/')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Log out' }));
    act(() => answer(new Response(null, { status: 204 })));
    await loginForm();

    first.unmount();
    open('/wallet');
    await loginForm();
    expect(document.body).not.toHaveTextContent('alice');
  });

  it('stays signed out after a reload when the server missed the sign-out', async () => {
    const first = open('/wallet');
    await screen.findByText('Hello alice@example.test');
    overrides[`${SESSION}/logout`] = () =>
      Promise.reject(new TypeError('offline'));
    await userEvent.click(screen.getByRole('button', { name: 'Log out' }));
    await loginForm();
    first.unmount();
    overrides = {};

    open('/wallet');
    await loginForm();
    expect(cookie).toBeNull();
  });

  it('explains a wrong password and keeps the typed email', async () => {
    cookie = null;
    open('/login');
    await signIn('alice', 'Wrong-Password-1');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /invalid|incorrect/iu,
    );
    expect(screen.getByLabelText(/^email/iu)).toHaveValue('alice@example.test');
  });

  it('opens the requested page after signing in and stores nothing', async () => {
    cookie = null;
    open('/login?returnUrl=%2Fmerchants%3Fquery%3Dtea');
    await signIn('bob');
    expect(await screen.findByText('/merchants?query=tea')).toBeInTheDocument();
    expect([...stored]).toEqual([]);
  });

  it('ends a sign-in that is not a member account', async () => {
    overrides[`${BASE}/members/me`] = () =>
      json(400, { error: { code: 'MEMBER_SELF_NOT_ALLOWED' } });
    open('/wallet');
    await loginForm();
    expect(cookie).toBeNull();

    await signIn('shop');
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(cookie).toBeNull();
  });

  it('does not show a profile that arrives after the session ended', async () => {
    let answer = (_: Response) => {};
    overrides[`${BASE}/members/me`] = () =>
      new Promise((resolve) => (answer = resolve));
    const { client } = open('/wallet');
    await waitFor(() => expect(calls(`${BASE}/members/me`)).toHaveLength(1));
    act(() => client.clearSession('SESSION_ACCOUNT_CHANGED'));
    act(() => answer(json(200, { id: 'alice', email: 'alice@example.test' })));
    await loginForm();
    expect(document.body).not.toHaveTextContent('Hello');
  });

  describe('with another tab', () => {
    let otherTab: BroadcastChannel;

    beforeEach(() => {
      otherTab = new BroadcastChannel('ipoint.member.session');
    });

    afterEach(() => {
      otherTab.close();
    });

    it.each([
      ['signs out', null],
      ['signs in as someone else', 'bob'],
    ])('returns to sign-in when it %s', async (_, userId) => {
      open('/wallet');
      await screen.findByText('Hello alice@example.test');
      otherTab.postMessage({ userId });
      await loginForm();
      expect(document.body).not.toHaveTextContent('Hello');
    });

    it('carries on when it signs in as the same member', async () => {
      open('/wallet');
      await screen.findByText('Hello alice@example.test');
      otherTab.postMessage({ userId: 'alice' });
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
      expect(screen.getByText('Hello alice@example.test')).toBeInTheDocument();
    });

    it('hears of a sign-in and a sign-out here', async () => {
      const heard: unknown[] = [];
      otherTab.onmessage = ({ data }) => heard.push(data);
      cookie = null;
      open('/login');
      await signIn('bob');
      await screen.findByText('Hello bob@example.test');
      await userEvent.click(screen.getByRole('button', { name: 'Log out' }));
      await loginForm();
      await waitFor(() =>
        expect(heard).toEqual([{ userId: 'bob' }, { userId: null }]),
      );
    });
  });
});
