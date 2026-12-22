import '@testing-library/jest-dom/vitest';
import { ApiError } from '@ipoint/api-client';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TransactionRequests } from './transaction-requests';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  detail: vi.fn(),
}));
vi.mock('./api/client', () => ({
  api: { get: mocks.get, post: mocks.post },
  merchantTransactionApi: { detail: mocks.detail },
}));

const record = (requestType: string, status: string) => ({
  requestType,
  status,
  reasonCode: 'CUSTOMER_REQUEST',
  reasonNote: null,
  requestedAt: '2026-12-01T03:00:00.000Z',
});

/** Serve the given records and answer 404 for every other request type. */
function serve(records: Record<string, ReturnType<typeof record>>) {
  mocks.get.mockImplementation((path: string) => {
    const type = path.split('/').at(-1)!.replace('-request', '');
    return records[type]
      ? Promise.resolve({ data: records[type] })
      : Promise.reject(
          new ApiError(404, {
            code: 'TRANSACTION_CORRECTION_NOT_FOUND',
            message: 'Not found',
          }),
        );
  });
}

describe('TransactionRequests', () => {
  beforeEach(() => {
    mocks.get.mockReset();
    mocks.post.mockReset().mockResolvedValue({ data: {} });
    mocks.detail
      .mockReset()
      .mockResolvedValue({ status: 'CONFIRMED', canManageCorrections: true });
  });

  it('offers only a full refund and submits it to the refund address', async () => {
    serve({});
    const user = userEvent.setup();
    render(<TransactionRequests number="42" onStatus={vi.fn()} />);
    await user.type(
      await screen.findByLabelText('Reason code'),
      'CUSTOMER_REQUEST',
    );
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByText(/reversal/i)).not.toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: 'Submit refund request' }),
    );
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(mocks.post).toHaveBeenCalledWith(
      '/merchant/transactions/42/refund-requests',
      { reasonCode: 'CUSTOMER_REQUEST' },
      { idempotencyKey: expect.any(String) },
    );
  });

  it.each([
    ['REVERSAL_REQUESTED', 'REQUESTED'],
    ['REVERSED', 'EXECUTED'],
  ])(
    'still shows a past reversal of a %s sale without a new request',
    async (sale, status) => {
      mocks.detail.mockResolvedValue({
        status: sale,
        canManageCorrections: true,
      });
      serve({ reversal: record('REVERSAL', status) });
      render(<TransactionRequests number="42" onStatus={vi.fn()} />);
      expect(
        await screen.findByRole('heading', { name: `REVERSAL · ${status}` }),
      ).toBeInTheDocument();
      expect(
        screen.getByText(/Reversals are no longer offered/),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: /Submit/ }),
      ).not.toBeInTheDocument();
    },
  );
});
