// @vitest-environment jsdom
import { StrictMode } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { AuthProvider } from '../../auth/AuthProvider';
import { ProtectedRoute } from '../../auth/ProtectedRoute';
import { ApiClient } from '@ipoint/api-client';

function createTestClient() {
  return new ApiClient('http://localhost:3000/api/v1');
}

function CurrentLocation() {
  const { pathname, search } = useLocation();
  return <span>{pathname + search}</span>;
}

describe('ProtectedRoute', () => {
  let client: ApiClient;

  beforeEach(() => {
    client = createTestClient();
    // Prevent session-cleared events from leaking React state updates
    vi.spyOn(window, 'dispatchEvent').mockReturnValue(true);
  });

  afterEach(async () => {
    await act(async () => {});
    vi.restoreAllMocks();
  });

  it('shows loading spinner when auth is loading', () => {
    // Never-resolving fetch prevents autoRestore from finishing.
    // This keeps isLoading=true so the spinner remains visible,
    // and prevents MemoryRouter navigation that would trigger
    // "not wrapped in act(...)" warnings from AuthProvider's useEffect.
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      () => new Promise<Response>(() => {}),
    );

    render(
      <MemoryRouter initialEntries={['/protected']}>
        <AuthProvider apiClient={client} autoRestore>
          <Routes>
            <Route
              path="/protected"
              element={
                <ProtectedRoute>
                  <div>Protected content</div>
                </ProtectedRoute>
              }
            />
            <Route path="/login" element={<div>Login page</div>} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    // Should show spinner while loading
    expect(screen.getByRole('status')).toBeInTheDocument();
  });

  it('redirects unauthenticated users to login', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ message: 'Unauthorized' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      }),
    );

    render(
      <MemoryRouter initialEntries={['/protected']}>
        <AuthProvider apiClient={client} autoRestore={false}>
          <Routes>
            <Route
              path="/protected"
              element={
                <ProtectedRoute>
                  <div>Protected content</div>
                </ProtectedRoute>
              }
            />
            <Route path="/login" element={<div>Login page</div>} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    // Wait for the auth state to settle using React-aware waitFor
    await waitFor(() => {
      expect(screen.getByText('Login page')).toBeInTheDocument();
    });
    expect(screen.queryByText('Protected content')).not.toBeInTheDocument();
  });

  it('redirects authenticated users away from guest pages', async () => {
    // Setup: client has a token
    client.setTokens({
      accessToken: 'valid-token',
      accessExpiresAt: new Date(Date.now() + 3600000).toISOString(),
    });

    // Mock: refresh succeeds with user data
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            accessToken: 'valid-token',
            accessExpiresAt: new Date(Date.now() + 3600000).toISOString(),
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: 'user-1',
            email: 'test@example.com',
            createdAt: new Date().toISOString(),
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );

    await act(async () => {
      render(
        <StrictMode>
          <MemoryRouter initialEntries={['/login']}>
            <AuthProvider apiClient={client} autoRestore>
              <Routes>
                <Route
                  path="/login"
                  element={
                    <ProtectedRoute requireGuest>
                      <div>Login page</div>
                    </ProtectedRoute>
                  }
                />
                <Route path="/" element={<div>Home page</div>} />
              </Routes>
            </AuthProvider>
          </MemoryRouter>
        </StrictMode>,
      );
    });

    // Wait for auth to resolve (refresh + profile fetch with mock responses)
    await waitFor(() => {
      expect(screen.getByText('Home page')).toBeInTheDocument();
    });
    expect(screen.queryByText('Login page')).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('keeps an invited guest on the registration URL when there is no session to restore', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ message: 'Missing refresh token' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      }),
    );

    render(
      <StrictMode>
        <MemoryRouter initialEntries={['/register?ref=INVITE123']}>
          <AuthProvider apiClient={client} autoRestore>
            <Routes>
              <Route
                path="/register"
                element={
                  <ProtectedRoute requireGuest>
                    <CurrentLocation />
                  </ProtectedRoute>
                }
              />
              <Route path="/login" element={<div>Login page</div>} />
            </Routes>
          </AuthProvider>
        </MemoryRouter>
      </StrictMode>,
    );

    expect(
      await screen.findByText('/register?ref=INVITE123'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Login page')).not.toBeInTheDocument();
  });

  it('includes returnUrl for a protected route when session restore fails', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ message: 'Unauthorized' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      }),
    );

    render(
      <MemoryRouter initialEntries={['/profile?view=details']}>
        <AuthProvider apiClient={client} autoRestore>
          <Routes>
            <Route
              path="/profile"
              element={
                <ProtectedRoute>
                  <div>Profile page</div>
                </ProtectedRoute>
              }
            />
            <Route path="/login" element={<CurrentLocation />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(
        screen.getByText('/login?returnUrl=%2Fprofile%3Fview%3Ddetails'),
      ).toBeInTheDocument();
    });
  });

  it('returns a signed-in member to login with the protected path when their session expires', async () => {
    vi.spyOn(client, 'attemptSessionRestore').mockResolvedValue(true);
    vi.spyOn(client, 'get').mockResolvedValue({
      data: { id: 'user-1', email: 'test@example.com' },
      requestId: 'test',
    });

    render(
      <MemoryRouter initialEntries={['/team']}>
        <AuthProvider apiClient={client}>
          <Routes>
            <Route
              path="/team"
              element={
                <ProtectedRoute>
                  <div>Team page</div>
                </ProtectedRoute>
              }
            />
            <Route path="/login" element={<CurrentLocation />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Team page')).toBeInTheDocument();
    act(() => client.clearSession('SESSION_REVOKED'));
    expect(
      await screen.findByText('/login?returnUrl=%2Fteam'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Team page')).not.toBeInTheDocument();
  });
});
