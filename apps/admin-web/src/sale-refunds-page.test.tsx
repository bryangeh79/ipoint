import { ApiError } from '@ipoint/api-client';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { adminApi, operationsApi } from './admin-api.js';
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

async function openRequest() {
  vi.spyOn(operationsApi, 'get')
    .mockResolvedValueOnce({
      data: [
        {
          id: 'request-1',
          transactionNumber: '101',
          amount: '100',
          currency: 'MYR',
          mcp: '10',
          reason: 'CUSTOMER_REQUEST',
          requestedAt: '2026-12-16T00:00:00Z',
        },
      ],
    })
    .mockResolvedValue({ data: [] });
  const begin = vi.spyOn(adminApi, 'beginStepUp').mockResolvedValue({
    step_up_challenge_id: 'test-challenge',
    expires_at: '',
  });
  const verify = vi.spyOn(adminApi, 'verifyStepUp').mockResolvedValue({
    step_up_token: 'test-grant',
    expires_at: '',
  });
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
    .spyOn(operationsApi, 'post')
    .mockRejectedValueOnce(new Error('Connection lost'))
    .mockResolvedValueOnce({ data: { status: 'EXECUTED' } });
  await submitDecision();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Decision unconfirmed',
  );
  await submitDecision();
  expect(
    await screen.findByText('Receipt #101 · Refund completed.'),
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
    '/admin/sale-refunds/markets/my/request-1/approve',
    { reason: 'Receipt verified' },
    {
      headers: {
        'x-step-up-token': 'test-grant',
        'idempotency-key': expect.any(String),
      },
    },
  );
});

it('explains a verification rate limit before sending a financial decision', async () => {
  const { verify } = await openRequest();
  verify.mockRejectedValueOnce(
    new ApiError(429, { code: 'AUTH_RATE_LIMITED' }),
  );
  const post = vi.spyOn(operationsApi, 'post');
  await submitDecision();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'This attempt did not send a decision',
  );
  expect(post).not.toHaveBeenCalled();
});

it('reports a decline only after receiving the matching decision status', async () => {
  const { begin } = await openRequest();
  vi.spyOn(operationsApi, 'post')
    .mockResolvedValueOnce({ data: {} })
    .mockResolvedValueOnce({ data: { status: 'REJECTED' } });
  await submitDecision('reject');
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Decision unconfirmed',
  );
  expect(screen.queryByText('Receipt #101 · Refund declined.')).toBeNull();
  await submitDecision('reject');
  expect(
    await screen.findByText('Receipt #101 · Refund declined.'),
  ).toBeInTheDocument();
  expect(begin).toHaveBeenLastCalledWith({
    action_class: 'transaction.refund.review',
    market_id: 'my',
    target: 'request-1:reject',
  });
});
