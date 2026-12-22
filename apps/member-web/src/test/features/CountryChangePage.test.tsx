// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../i18n';
import { CountryChangePage } from '../../pages/CountryChangePage';

// The real API client runs against a stubbed fetch, so these tests cover the
// actual address, body and error envelope of the country-change API.
const COUNTRY_CHANGE_URL =
  'http://localhost:3000/api/v1/members/me/account-country-change';
const PROFILE_URL = 'http://localhost:3000/api/v1/members/me';
const REASON = 'Moving to Singapore for work';

type Reply = { status: number; body: unknown };

const fetchMock = vi.fn<typeof fetch>();
let listReplies: Reply[];
let submitReply: Reply;

function request(overrides: Record<string, unknown> = {}) {
  return {
    id: 'a3c8f1de-0000-4000-8000-000000000001',
    currentCountry: 'MY',
    requestedCountry: 'SG',
    status: 'PENDING',
    reason: REASON,
    submittedAt: '2026-06-01T04:00:00.000Z',
    reviewedAt: null,
    reviewedBy: null,
    reviewReason: null,
    createdAt: '2026-06-01T04:00:00.000Z',
    updatedAt: '2026-06-01T04:00:00.000Z',
    ...overrides,
  };
}

function failure(status: number, code: string): Reply {
  return {
    status,
    body: {
      error: { code, message: `raw server text ${code}`, details: [] },
      requestId: 'req-1',
      timestamp: '2026-06-01T04:00:00.000Z',
    },
  };
}

function calls(method: string) {
  return fetchMock.mock.calls.filter(
    ([, init]) => (init?.method ?? 'GET') === method,
  );
}

async function fillAndSubmit() {
  const user = userEvent.setup();
  await user.selectOptions(await screen.findByRole('combobox'), 'SG');
  await user.type(screen.getByLabelText(/Reason for change/), `  ${REASON}  `);
  await user.click(screen.getByRole('button', { name: 'Submit Request' }));
}

beforeEach(async () => {
  await i18n.changeLanguage('en');
  listReplies = [{ status: 200, body: [] }];
  submitReply = { status: 200, body: request() };
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input, init) => {
    const url = String(input);
    let reply: Reply = failure(404, 'NOT_FOUND');
    if (url === PROFILE_URL) {
      reply = { status: 200, body: { id: 'u1', countryCode: 'MY' } };
    } else if (url === COUNTRY_CHANGE_URL) {
      reply =
        init?.method === 'POST'
          ? submitReply
          : listReplies.length > 1
            ? listReplies.shift()!
            : listReplies[0]!;
    }
    return new Response(JSON.stringify(reply.body), {
      status: reply.status,
      headers: { 'content-type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('CountryChangePage', () => {
  it('loads from the served address and offers every country but the current one', async () => {
    render(<CountryChangePage />);

    const select = await screen.findByRole('combobox');
    expect(screen.getByText('MY')).toBeInTheDocument();
    expect(select).not.toHaveTextContent('Malaysia');
    expect(select).toHaveTextContent('Singapore');
    expect(fetchMock.mock.calls.map(([url]) => String(url)).sort()).toEqual([
      PROFILE_URL,
      COUNTRY_CHANGE_URL,
    ]);
  });

  it('submits the body the API accepts and shows the pending request', async () => {
    render(<CountryChangePage />);
    await fillAndSubmit();

    expect(
      await screen.findByText('Change Request Submitted'),
    ).toBeInTheDocument();
    expect(calls('POST')).toHaveLength(1);
    const [url, init] = calls('POST')[0]!;
    expect(String(url)).toBe(COUNTRY_CHANGE_URL);
    expect(JSON.parse(String(init?.body))).toEqual({
      requested_country: 'SG',
      reason: REASON,
    });
  });

  it('sends one request when the form is submitted twice', async () => {
    let release = () => {};
    const respond = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      if (init?.method === 'POST') {
        await new Promise<void>((resolve) => (release = resolve));
      }
      return respond(input, init);
    });
    render(<CountryChangePage />);
    await fillAndSubmit();
    const form = document.querySelector('form')!;
    form.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
    release();

    await screen.findByText('Change Request Submitted');
    expect(calls('POST')).toHaveLength(1);
  });

  it('asks for a country even when a reason is already written', async () => {
    const user = userEvent.setup();
    render(<CountryChangePage />);
    await user.type(await screen.findByLabelText(/Reason for change/), REASON);
    await user.click(screen.getByRole('button', { name: 'Submit Request' }));

    expect(screen.getByText('Please select a country')).toBeInTheDocument();
    expect(calls('POST')).toHaveLength(0);
  });

  describe('status', () => {
    it('PENDING shows the request and hides the form', async () => {
      listReplies = [
        {
          status: 200,
          body: [request(), request({ id: 'older', status: 'CANCELLED' })],
        },
      ];
      render(<CountryChangePage />);

      expect(await screen.findByText('Under Review')).toBeInTheDocument();
      expect(screen.getByText(/Submitted on .*2026/)).toBeInTheDocument();
      expect(screen.getByText(/Target Country: SG/)).toBeInTheDocument();
      expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    });

    it('CANCELLED explains the last request and allows a new one', async () => {
      listReplies = [{ status: 200, body: [request({ status: 'CANCELLED' })] }];
      render(<CountryChangePage />);

      expect(
        await screen.findByText('Previous request cancelled'),
      ).toBeInTheDocument();
      expect(screen.getByRole('combobox')).toBeInTheDocument();
    });

    it('APPROVED shows the review date', async () => {
      listReplies = [
        {
          status: 200,
          body: [
            request({
              status: 'APPROVED',
              reviewedAt: '2026-06-15T04:00:00.000Z',
            }),
          ],
        },
      ];
      render(<CountryChangePage />);

      expect(await screen.findByText('Change Approved')).toBeInTheDocument();
      expect(screen.getByText(/Approved on .*2026/)).toBeInTheDocument();
    });

    it('REJECTED shows the review reason and can start again', async () => {
      listReplies = [
        {
          status: 200,
          body: [
            request({ status: 'REJECTED', reviewReason: 'Proof is missing.' }),
          ],
        },
      ];
      render(<CountryChangePage />);

      expect(
        await screen.findByText('Reason: Proof is missing.'),
      ).toBeInTheDocument();
      await userEvent.click(
        screen.getByRole('button', { name: 'Submit a new request' }),
      );
      expect(screen.getByRole('combobox')).toBeInTheDocument();
    });
  });

  describe('errors', () => {
    it('does not present a failed status load as "no request"', async () => {
      listReplies = [
        failure(500, 'INTERNAL_ERROR'),
        { status: 200, body: [request()] },
      ];
      render(<CountryChangePage />);

      const retry = await screen.findByRole('button', { name: 'Retry' });
      expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
      await userEvent.click(retry);
      expect(await screen.findByText('Under Review')).toBeInTheDocument();
    });

    it('shows the waiting request when one was submitted elsewhere', async () => {
      listReplies = [
        { status: 200, body: [] },
        { status: 200, body: [request()] },
      ];
      submitReply = failure(409, 'COUNTRY_CHANGE_ALREADY_PENDING');
      render(<CountryChangePage />);
      await fillAndSubmit();

      expect(await screen.findByText('Under Review')).toBeInTheDocument();
      expect(
        screen.getByText(/You already have a pending request/),
      ).toBeInTheDocument();
    });

    it.each([
      [400, 'COUNTRY_CHANGE_COUNTRY_SAME', /already your account country/],
      [400, 'COUNTRY_CHANGE_INVALID_COUNTRY', /not available in this country/],
      [400, 'COUNTRY_CHANGE_MEMBER_NOT_FOUND', /Failed to submit request/],
      [400, 'COUNTRY_CHANGE_NOT_ALLOWED', /Failed to submit request/],
      [400, 'VALIDATION_ERROR', /Failed to submit request/],
      [500, 'INTERNAL_ERROR', /Failed to submit request/],
    ])('%i %s keeps the form and explains', async (status, code, text) => {
      submitReply = failure(status, code);
      render(<CountryChangePage />);
      await fillAndSubmit();

      expect(await screen.findByText(text)).toBeInTheDocument();
      expect(screen.queryByText(/raw server text/)).not.toBeInTheDocument();
      expect(screen.getByRole('combobox')).toHaveValue('SG');
    });
  });
});
