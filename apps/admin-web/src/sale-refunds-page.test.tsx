import { ApiError, type AdminPendingSaleRefundDto } from '@ipoint/api-client';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { adminApi, adminSaleRefundApi } from './admin-api.js';
import { SaleRefundsPage } from './sale-refunds-page.js';

vi.mock('./admin-session.js', () => ({
  useAdminSession: () => ({
    bootstrap: { currentMarket: { id: 'my', name: 'Synthetic market' } },
  }),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const request = (
  overrides: Partial<AdminPendingSaleRefundDto> = {},
): AdminPendingSaleRefundDto => ({
  id: 'request-1',
  transactionNumber: '101',
  merchantName: 'Synthetic merchant',
  branchName: 'Synthetic branch',
  amount: '100',
  currency: 'MYR',
  mcp: '10',
  reason: 'CUSTOMER_REQUEST',
  reasonNote: null,
  requestedAt: '2026-12-16T00:00:00Z',
  blockedBy: null,
  ...overrides,
});

const mockQueue = (
  items: AdminPendingSaleRefundDto[],
  nextCursor: string | null = null,
) =>
  vi
    .spyOn(adminSaleRefundApi, 'pending')
    .mockResolvedValueOnce({ items, nextCursor })
    .mockResolvedValue({ items: [], nextCursor: null });

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/admin/my/sale-refunds']}>
      <Routes>
        <Route
          path="/admin/:marketId/sale-refunds"
          element={<SaleRefundsPage />}
        />
      </Routes>
    </MemoryRouter>,
  );

async function openRequest() {
  mockQueue([request()]);
  const begin = vi.spyOn(adminApi, 'beginStepUp').mockResolvedValue({
    step_up_challenge_id: 'test-challenge',
    expires_at: '',
  });
  const verify = vi.spyOn(adminApi, 'verifyStepUp').mockResolvedValue({
    step_up_token: 'test-grant',
    expires_at: '',
  });
  renderPage();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Review receipt #101' }),
  );
  fireEvent.change(screen.getByLabelText('Decision reason'), {
    target: { value: 'Receipt verified' },
  });
  return { begin, verify };
}

async function submitDecision(decision: 'approve' | 'reject' = 'approve') {
  const approving = decision === 'approve';
  fireEvent.click(
    await screen.findByRole('button', {
      name: approving ? 'Approve full refund' : 'Reject refund',
    }),
  );
  fireEvent.change(await screen.findByLabelText('Authentication code'), {
    target: { value: '123456' },
  });
  await act(async () => {
    fireEvent.click(
      screen.getByRole('button', {
        name: approving
          ? 'Confirm refund approval'
          : 'Confirm refund rejection',
      }),
    );
  });
}

it('re-verifies the same receipt and reuses the decision key after a lost reply', async () => {
  const { begin, verify } = await openRequest();
  const post = vi
    .spyOn(adminSaleRefundApi, 'decide')
    .mockRejectedValueOnce(new Error('Connection lost'))
    .mockResolvedValueOnce({
      transactionNumber: '101',
      status: 'EXECUTED',
    });
  await submitDecision();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Decision unconfirmed',
  );
  await submitDecision();
  expect(
    await screen.findByText(
      'Receipt #101 · request REQUEST- · Refund completed.',
    ),
  ).toBeInTheDocument();
  expect(begin.mock.calls).toEqual(
    Array(2).fill([
      {
        action_class: 'transaction.refund.review',
        market_id: 'my',
        target: 'request-1:approve',
      },
    ]),
  );
  expect(verify).toHaveBeenCalledTimes(2);
  expect(post).toHaveBeenCalledTimes(2);
  expect(post.mock.calls[0]).toEqual(post.mock.calls[1]);
  expect(post).toHaveBeenCalledWith(
    'my',
    'request-1',
    'approve',
    'Receipt verified',
    { stepUpToken: 'test-grant', idempotencyKey: expect.any(String) },
  );
});

it('explains a verification rate limit before sending a financial decision', async () => {
  const { verify } = await openRequest();
  verify.mockRejectedValueOnce(
    new ApiError(429, { code: 'AUTH_RATE_LIMITED' }),
  );
  const post = vi.spyOn(adminSaleRefundApi, 'decide');
  await submitDecision();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'This attempt did not send a decision',
  );
  expect(post).not.toHaveBeenCalled();
});

it('reports a decline only after receiving the matching decision status', async () => {
  const { begin } = await openRequest();
  expect(
    screen.getByText('If you decline, the merchant sees this reason.'),
  ).toBeInTheDocument();
  vi.spyOn(adminSaleRefundApi, 'decide')
    .mockResolvedValueOnce({} as never)
    .mockResolvedValueOnce({
      transactionNumber: '101',
      status: 'REJECTED',
    });
  await submitDecision('reject');
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Decision unconfirmed',
  );
  expect(
    screen.queryByText('Receipt #101 · request REQUEST- · Refund declined.'),
  ).toBeNull();
  await submitDecision('reject');
  expect(
    await screen.findByText(
      'Receipt #101 · request REQUEST- · Refund declined.',
    ),
  ).toBeInTheDocument();
  expect(begin).toHaveBeenLastCalledWith({
    action_class: 'transaction.refund.review',
    market_id: 'my',
    target: 'request-1:reject',
  });
});

it('shows who asked, their note, and tells repeat requests for one receipt apart', async () => {
  mockQueue([
    request({ id: 'aaaaaaaa-1', reasonNote: 'Wrong size' }),
    request({ id: 'bbbbbbbb-2', requestedAt: '2026-12-17T00:00:00Z' }),
  ]);
  renderPage();
  expect(
    await screen.findAllByText('Synthetic merchant · Synthetic branch'),
  ).toHaveLength(2);
  expect(screen.getByText('Merchant note: Wrong size')).toBeInTheDocument();
  expect(screen.getByText('Merchant note: None')).toBeInTheDocument();
  expect(
    screen.getAllByText('Request reason: Customer asked for a refund'),
  ).toHaveLength(2);
  expect(screen.getByText(/^Request AAAAAAAA/u)).toBeInTheDocument();
  expect(screen.getByText(/^Request BBBBBBBB/u)).toBeInTheDocument();
});

it('says when more requests are waiting and adds the next page', async () => {
  const pending = vi.spyOn(adminSaleRefundApi, 'pending');
  pending
    .mockResolvedValueOnce({ items: [request()], nextCursor: 'request-1' })
    .mockRejectedValueOnce(new Error('Connection lost'))
    .mockResolvedValueOnce({
      items: [request({ id: 'request-2', transactionNumber: '102' })],
      nextCursor: null,
    });
  renderPage();
  expect(
    await screen.findByText('More requests are waiting'),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Show more requests' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'More requests could not be loaded',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Show more requests' }));
  expect(await screen.findByText('Receipt #102')).toBeInTheDocument();
  expect(screen.getByText('Receipt #101')).toBeInTheDocument();
  expect(pending).toHaveBeenLastCalledWith('my', 'request-1');
  expect(screen.queryByText('More requests are waiting')).toBeNull();
});

it('explains a blocked refund and keeps only the decline decision', async () => {
  mockQueue([
    request({ blockedBy: 'TRANSACTION_REFUND_MEMBER_POINTS_INSUFFICIENT' }),
  ]);
  renderPage();
  expect(
    await screen.findByText(/no longer has enough available iPoint/u),
  ).toHaveTextContent('stays here until it is handled manually');
  fireEvent.click(screen.getByRole('button', { name: 'Review receipt #101' }));
  fireEvent.change(screen.getByLabelText('Decision reason'), {
    target: { value: 'Receipt verified' },
  });
  expect(
    screen.getByRole('button', { name: 'Approve full refund' }),
  ).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Reject refund' })).toBeEnabled();
});

it('explains a refund the server refuses and lets Finance choose again', async () => {
  await openRequest();
  const decide = vi.spyOn(adminSaleRefundApi, 'decide').mockRejectedValue(
    new ApiError(409, {
      code: 'TRANSACTION_REFUND_MEMBER_POINTS_INSUFFICIENT',
    }),
  );
  await submitDecision();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    /Refund not made.*enough available iPoint.*still waiting.*handled manually/u,
  );
  await submitDecision('reject');
  expect(decide.mock.calls[1]?.[4].idempotencyKey).not.toBe(
    decide.mock.calls[0]?.[4].idempotencyKey,
  );
});

it('is view only away from an online desktop browser', async () => {
  const matchMedia = window.matchMedia.bind(window);
  vi.spyOn(window, 'matchMedia').mockImplementation((query) =>
    Object.assign(matchMedia(query), { matches: false }),
  );
  mockQueue([request()]);
  renderPage();
  expect(await screen.findByText('Receipt #101')).toBeInTheDocument();
  expect(screen.getByText('View only')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Review receipt/u })).toBeNull();
});

it('keeps an open decision but blocks sending it while offline', async () => {
  await openRequest();
  Object.defineProperty(window.navigator, 'onLine', {
    configurable: true,
    value: false,
  });
  act(() => void window.dispatchEvent(new Event('offline')));
  expect(screen.getByLabelText('Decision reason')).toHaveValue(
    'Receipt verified',
  );
  expect(
    screen.getByRole('button', { name: 'Approve full refund' }),
  ).toBeDisabled();
});
