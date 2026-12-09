// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  render,
  screen,
  waitFor,
  fireEvent,
  act,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { AuthProvider } from '../../auth/AuthProvider';
import { ProfilePage } from '../../pages/ProfilePage';
import { ProfileEditPage } from '../../pages/ProfileEditPage';
import { ApiClient, ApiError } from '@ipoint/api-client';
import { apiClient as globalApiClient, memberTeamApi } from '../../api/client';

// Mock i18next
vi.mock('react-i18next', () => {
  const stableT = (key: string, options?: Record<string, unknown>) => {
    const translations: Record<string, string> = {
      'profile.title': 'Profile',
      'profile.edit': 'Edit Profile',
      'profile.personalInformation': 'Personal information',
      'profile.kycVerification': 'Identity verification',
      'profile.officialAgent': 'Official Agent',
      'profile.detailsUnavailable': 'Some profile details could not be loaded',
      'profile.displayName': 'Display Name',
      'profile.email': 'Email',
      'profile.phone': 'Phone',
      'profile.birthDate': 'Birth Date',
      'profile.gender': 'Gender',
      'profile.kycStatus': 'KYC Status',
      'profile.accountCountry': 'Account Country',
      'profile.currentMarket': 'Current Market',
      'profile.notProvided': 'Not provided',
      'profile.kycApproved': 'Approved',
      'profile.kycPending': 'Pending',
      'profile.kycRejected': 'Rejected',
      'profile.kycNotStarted': 'Not Started',
      'profile.editButton': 'Edit',
      'profile.submitButton': 'Save Changes',
      'profile.submittingButton': 'Saving...',
      'profile.cancelButton': 'Cancel',
      'profile.updateSuccess': 'Profile updated successfully',
      'profile.nameMinLength': 'Display name must be at least 1 character',
      'profile.invalidPhone': 'Invalid phone number format',
      'profile.emailReadOnly': 'Email cannot be changed',
      'profile.genderMale': 'Male',
      'profile.genderFemale': 'Female',
      'profile.genderOther': 'Other',
      'profile.genderPreferNotToSay': 'Prefer not to say',
      'common.loading': 'Loading...',
      'common.error': 'Something went wrong',
      'common.retry': 'Retry',
      'common.save': 'Save',
      'register.countryRequired': 'Please select a country',
    };
    if (options) {
      return (
        translations[key]?.replace(/\{(\w+)\}/g, (_, k) =>
          String(options[k] ?? ''),
        ) ?? key
      );
    }
    return translations[key] ?? key;
  };
  return {
    useTranslation: () => ({
      t: stableT,
      i18n: { language: 'en' },
    }),
  };
});

// Mock the global apiClient that ProfilePage and ProfileEditPage use directly
vi.mock('../../api/client', () => ({
  memberTeamApi: { agentStatus: vi.fn().mockResolvedValue(null) },
  apiClient: {
    get: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
    login: vi.fn(),
    setTokens: vi.fn(),
    clearSession: vi.fn(),
    attemptSessionRestore: vi.fn().mockResolvedValue(false),
    isAuthenticated: false,
    onSessionExpired: null,
  },
}));

function createTestClient() {
  const client = new ApiClient('http://localhost:3000/api/v1');
  vi.spyOn(client, 'attemptSessionRestore').mockResolvedValue(false);
  return client;
}

function renderProfilePage(client: ApiClient) {
  return render(
    <MemoryRouter initialEntries={['/profile']}>
      <AuthProvider apiClient={client} autoRestore={false}>
        <Routes>
          <Route path="/profile" element={<ProfilePage />} />
          <Route path="/profile/edit" element={<ProfileEditPage />} />
          <Route path="/" element={<div>Home page</div>} />
        </Routes>
      </AuthProvider>
    </MemoryRouter>,
  );
}

function renderProfileEditPage(client: ApiClient) {
  return render(
    <MemoryRouter initialEntries={['/profile/edit']}>
      <AuthProvider apiClient={client} autoRestore={false}>
        <Routes>
          <Route path="/profile" element={<ProfilePage />} />
          <Route path="/profile/edit" element={<ProfileEditPage />} />
          <Route path="/" element={<div>Home page</div>} />
        </Routes>
      </AuthProvider>
    </MemoryRouter>,
  );
}

describe('ProfilePage', () => {
  let client: ApiClient;

  beforeEach(() => {
    client = createTestClient();
    vi.mocked(memberTeamApi.agentStatus).mockReset().mockResolvedValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('display', () => {
    it('shows profile fields when data loads', async () => {
      (globalApiClient.get as ReturnType<typeof vi.fn>).mockImplementation(
        async (path: string) => {
          if (path === '/members/me/market') {
            return {
              data: { currentMarket: { code: 'SG', name: 'Singapore' } },
            };
          }
          if (['/members/me', '/members/me/profile'].includes(path)) {
            return {
              data: {
                id: 'user-1',
                email: 'john@example.com',
                name: 'John Doe',
                phone: '+60123456789',
                birthDate: '1990-01-15',
                gender: 'male',
                kycStatus: 'approved',
                countryCode: 'MY',
                marketCode: 'SG',
                createdAt: '2024-01-01T00:00:00Z',
              },
              requestId: 'req-1',
            };
          }
          throw new ApiError(404, { message: 'Not found' });
        },
      );

      renderProfilePage(client);

      const personalInformation = await screen.findByText(
        'Personal information',
      );
      expect(personalInformation.closest('details')).not.toHaveAttribute(
        'open',
      );
      await userEvent.click(personalInformation);
      expect(personalInformation.closest('details')).toHaveAttribute('open');
      expect(screen.getByText('john@example.com')).toBeVisible();
      expect(screen.getByText('John Doe')).toBeInTheDocument();
      expect(screen.getByText('+60123456789')).toBeInTheDocument();
      expect(screen.getByText('MY')).toBeInTheDocument();
      expect(screen.getByText('Singapore')).toBeInTheDocument();
      expect(globalApiClient.get).toHaveBeenCalledWith(
        '/members/me/profile',
        expect.any(Object),
      );
      expect(
        screen.getByRole('link', { name: /Identity verification Approved/ }),
      ).toHaveAttribute('href', '/kyc');
      expect(
        screen.getByRole('link', { name: /Current Market Singapore/ }),
      ).toHaveAttribute('href', '/market');
      expect(
        screen.getByRole('link', { name: 'settings.title' }),
      ).toHaveAttribute('href', '/settings');
    });

    it.each(['MY', 'SG'])(
      'only shows an agent badge for the current market (%s)',
      async (agentMarket) => {
        vi.mocked(globalApiClient.get).mockImplementation(async (path) => {
          if (path === '/members/me')
            return {
              data: { name: 'John Doe', kycStatus: 'approved' },
              requestId: 'req-1',
            };
          if (path === '/members/me/market')
            return {
              data: { currentMarket: { code: 'MY', name: 'Malaysia' } },
              requestId: 'req-1',
            };
          throw new Error('Profile details unavailable');
        });
        const status = {
          activationId: 'act-1',
          status: 'ACTIVE',
          market: agentMarket,
          activatedAt: null,
          currency: 'MYR',
          feeRateVersionId: null,
          activationFee: null,
          activationFeeCurrency: 'MYR',
          paymentReference: null,
          courseReference: null,
          rejectionReason: null,
          revocationReason: null,
          createdAt: '',
          updatedAt: '',
        };
        vi.mocked(memberTeamApi.agentStatus).mockResolvedValue(status);

        renderProfilePage(client);

        expect(
          await screen.findByRole('heading', { name: 'John Doe' }),
        ).toBeVisible();
        await userEvent.click(screen.getByText('Personal information'));
        expect(
          screen.getByText('Some profile details could not be loaded'),
        ).toBeVisible();
        expect(memberTeamApi.agentStatus).toHaveBeenCalledWith('MY');
        if (agentMarket === 'MY') {
          expect(screen.getByText('Official Agent')).toBeVisible();
        } else {
          expect(screen.queryByText('Official Agent')).not.toBeInTheDocument();
        }
      },
    );

    it('shows placeholder for null fields', async () => {
      (globalApiClient.get as ReturnType<typeof vi.fn>).mockImplementation(
        async (path: string) => {
          if (
            [
              '/members/me',
              '/members/me/profile',
              '/members/me/market',
            ].includes(path)
          ) {
            return {
              data: {
                id: 'user-1',
                email: 'test@example.com',
                name: undefined,
                phone: undefined,
                birthDate: undefined,
                gender: undefined,
                kycStatus: 'not_started',
                countryCode: 'MY',
                marketCode: 'MY',
                createdAt: '2024-01-01T00:00:00Z',
              },
              requestId: 'req-1',
            };
          }
          throw new ApiError(404, { message: 'Not found' });
        },
      );

      renderProfilePage(client);

      await waitFor(() => {
        // Should show the not-provided placeholder or dash
        expect(screen.getByText('Not provided')).toBeInTheDocument();
      });
    });

    it('shows loading skeleton initially', () => {
      (globalApiClient.get as ReturnType<typeof vi.fn>).mockImplementation(
        () => new Promise(() => {}), // Never resolves
      );

      renderProfilePage(client);
      expect(screen.getByText('Profile')).toBeInTheDocument();
    });

    it('shows error state and retry button', async () => {
      (globalApiClient.get as ReturnType<typeof vi.fn>).mockRejectedValue(
        new ApiError(500, { message: 'Server error' }),
      );

      renderProfilePage(client);

      await waitFor(() => {
        const alert = screen.getByRole('alert');
        expect(alert.textContent).toContain('Something went wrong');
        expect(alert.textContent).toContain('Retry');
      });
    });
  });

  describe('edit navigation', () => {
    it('has an edit button linking to /profile/edit', async () => {
      (globalApiClient.get as ReturnType<typeof vi.fn>).mockImplementation(
        async (path: string) => {
          if (
            [
              '/members/me',
              '/members/me/profile',
              '/members/me/market',
            ].includes(path)
          ) {
            return {
              data: {
                id: 'user-1',
                email: 'john@example.com',
                name: 'John Doe',
                kycStatus: 'approved',
                countryCode: 'MY',
                marketCode: 'SG',
                createdAt: '2024-01-01T00:00:00Z',
              },
              requestId: 'req-1',
            };
          }
          throw new ApiError(404, { message: 'Not found' });
        },
      );

      renderProfilePage(client);

      await waitFor(() => {
        expect(screen.getByText('Edit')).toBeInTheDocument();
      });
    });
  });
});

describe('ProfileEditPage', () => {
  let client: ApiClient;
  let user: ReturnType<typeof userEvent.setup>;

  beforeEach(() => {
    client = createTestClient();
    user = userEvent.setup();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('form pre-fill', () => {
    it('pre-fills form fields from profile data', async () => {
      (globalApiClient.get as ReturnType<typeof vi.fn>).mockImplementation(
        async (path: string) => {
          if (['/members/me', '/members/me/profile'].includes(path)) {
            return {
              data: {
                id: 'user-1',
                email: 'jane@example.com',
                name: 'Jane Doe',
                phone: '+60123456789',
                birthDate: '1992-06-20',
                gender: 'female',
                kycStatus: 'approved',
                countryCode: 'MY',
                createdAt: '2024-01-01T00:00:00Z',
              },
              requestId: 'req-1',
            };
          }
          throw new ApiError(404, { message: 'Not found' });
        },
      );

      renderProfileEditPage(client);

      await waitFor(() => {
        const nameInput = screen.getByDisplayValue('Jane Doe');
        expect(nameInput).toBeInTheDocument();
      });
    });
  });

  describe('form validation', () => {
    it('shows error for empty display name', async () => {
      (globalApiClient.get as ReturnType<typeof vi.fn>).mockImplementation(
        async (path: string) => {
          if (['/members/me', '/members/me/profile'].includes(path)) {
            return {
              data: {
                id: 'user-1',
                email: 'test@example.com',
                name: 'Test User',
                kycStatus: 'approved',
                countryCode: 'MY',
                createdAt: '2024-01-01T00:00:00Z',
              },
              requestId: 'req-1',
            };
          }
          throw new ApiError(404, { message: 'Not found' });
        },
      );

      (globalApiClient.patch as ReturnType<typeof vi.fn>).mockResolvedValue({
        data: { id: 'user-1' },
        requestId: 'req-1',
      });

      renderProfileEditPage(client);

      await waitFor(() => {
        const nameInput = screen.getByDisplayValue('Test User');
        expect(nameInput).toBeInTheDocument();
      });

      // Clear the name field and flush React updates
      const nameInput = screen.getByDisplayValue('Test User');
      act(() => {
        fireEvent.change(nameInput, { target: { value: '' } });
      });

      // Submit the form
      const submitBtn = screen.getByText('Save Changes');
      await user.click(submitBtn);

      // Should not submit with empty name
      expect(globalApiClient.patch).not.toHaveBeenCalled();
    });

    it('submits successfully and redirects', async () => {
      (globalApiClient.get as ReturnType<typeof vi.fn>).mockImplementation(
        async (path: string) => {
          if (['/members/me', '/members/me/profile'].includes(path)) {
            return {
              data: {
                id: 'user-1',
                email: 'test@example.com',
                name: 'Test User',
                kycStatus: 'approved',
                countryCode: 'MY',
                createdAt: '2024-01-01T00:00:00Z',
              },
              requestId: 'req-1',
            };
          }
          throw new ApiError(404, { message: 'Not found' });
        },
      );

      (globalApiClient.patch as ReturnType<typeof vi.fn>).mockResolvedValue({
        data: { id: 'user-1', message: 'Profile updated' },
        requestId: 'req-1',
      });

      renderProfileEditPage(client);

      await waitFor(() => {
        expect(screen.getByDisplayValue('Test User')).toBeInTheDocument();
      });

      const submitBtn = screen.getByText('Save Changes');
      await user.click(submitBtn);

      await waitFor(() => {
        expect(globalApiClient.patch).toHaveBeenCalledWith(
          '/members/me/profile',
          expect.any(Object),
        );
      });
    });
  });
});
