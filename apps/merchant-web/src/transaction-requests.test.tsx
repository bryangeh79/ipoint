import '@testing-library/jest-dom/vitest';
import { ApiError } from '@ipoint/api-client';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TransactionRequests } from './transaction-requests';

const mocks = vi.hoisted(() => ({
  detail: vi.fn(),
  history: vi.fn(),
  refund: vi.fn(),
}));
vi.mock('./api/client', () => ({
  merchantTransactionApi: {
    detail: mocks.detail,
    correctionRequests: mocks.history,
    requestRefund: mocks.refund,
  },
}));

const record = (
  status: string,
  { requestType = 'REFUND', day = '01', ...rest } = {} as Record<
    string,
    string
  >,
) => ({
  transactionNumber: '42',
  requestType,
  status,
  reasonCode: 'CUSTOMER_REQUEST',
  reasonNote: null,
  requestedAt: `2026-12-${day}T03:00:00.000Z`,
  executedAt: null,
  rejectedAt: null,
  rejectionReason: null,
  ...rest,
});
const history = (canRequestRefund: boolean, ...items: unknown[]) => ({
  canRequestRefund,
  items,
});
const declined = record('REJECTED', { rejectionReason: 'Receipt is unclear.' });
const keyOf = (call: number) => mocks.refund.mock.calls[call]![2] as string;

describe('TransactionRequests', () => {
  const user = userEvent.setup();
  const submit = () =>
    user.click(screen.getByRole('button', { name: 'Submit refund request' }));
  const choose = async (label: string) =>
    user.selectOptions(await screen.findByLabelText('Refund reason'), label);
  const show = () =>
    render(<TransactionRequests number="42" onStatus={vi.fn()} />);

  beforeEach(() => {
    mocks.history.mockReset().mockResolvedValue(history(true));
    mocks.refund.mockReset().mockResolvedValue({});
    mocks.detail
      .mockReset()
      .mockResolvedValue({ status: 'CONFIRMED', canManageCorrections: true });
  });

  it('offers a readable reason list and only a full refund', async () => {
    show();
    await submitWithoutReason();
    expect(mocks.refund).not.toHaveBeenCalled();
    expect(screen.queryByText(/reversal/i)).not.toBeInTheDocument();
    await choose('Wrong amount entered');
    await submit();
    expect(mocks.refund.mock.calls).toEqual([
      ['42', { reasonCode: 'WRONG_AMOUNT' }, expect.any(String)],
    ]);

    async function submitWithoutReason() {
      await screen.findByLabelText('Refund reason');
      await submit();
    }
  });

  it('needs an explanation when the reason is not in the list', async () => {
    show();
    await choose('Other reason');
    await submit();
    expect(mocks.refund).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText('Explanation'), 'Till fault');
    await submit();
    expect(mocks.refund.mock.calls[0]![1]).toEqual({
      reasonCode: 'OTHER',
      reasonNote: 'Till fault',
    });
  });

  it('shows why a refund was declined and requests again with a new key', async () => {
    show();
    await choose('Customer asked for a refund');
    await user.type(
      screen.getByLabelText('Explanation (optional)'),
      'Same words',
    );
    mocks.refund.mockRejectedValueOnce(
      new ApiError(0, { message: 'Network failure' }),
    );
    await submit();
    await screen.findByText('Network failure');
    // The lost request was recorded and later declined.
    mocks.history.mockResolvedValue(history(true, declined));
    await user.click(
      screen.getByRole('button', { name: 'Refresh request status' }),
    );
    expect(await screen.findByText(/Receipt is unclear/)).toBeInTheDocument();
    await choose('Customer asked for a refund');
    await user.type(screen.getByLabelText('Explanation'), 'Same words');
    mocks.history.mockResolvedValue(
      history(false, record('REQUESTED', { day: '02' }), declined),
    );
    await submit();
    await screen.findByText('Full refund · Waiting for review');
    const titles = screen.getAllByRole('heading', {
      name: /^Full refund ·/,
    });
    expect(titles.map((title) => title.textContent)).toEqual([
      'Full refund · Waiting for review',
      'Full refund · Declined',
    ]);
    expect(keyOf(1)).not.toBe(keyOf(0));
    expect(
      screen.queryByRole('button', { name: 'Submit refund request' }),
    ).not.toBeInTheDocument();
  });

  it('keeps the key on a retry and ignores a double click', async () => {
    show();
    await choose('Sale recorded twice');
    mocks.refund.mockRejectedValueOnce(
      new ApiError(0, { message: 'Network failure' }),
    );
    await submit();
    await screen.findByText('Network failure');
    let finish: (value: unknown) => void = () => {};
    mocks.refund.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await user.dblClick(
      screen.getByRole('button', { name: 'Submit refund request' }),
    );
    finish({});
    expect(mocks.refund).toHaveBeenCalledTimes(2);
    expect(keyOf(1)).toBe(keyOf(0));
  });

  it('explains a request made elsewhere and shows it', async () => {
    show();
    await choose('Wrong member scanned');
    mocks.refund.mockRejectedValueOnce(
      new ApiError(409, {
        code: 'TRANSACTION_REFUND_ALREADY_REQUESTED',
        message: 'exists',
      }),
    );
    mocks.history.mockResolvedValue(history(false, record('REQUESTED')));
    await submit();
    expect(
      await screen.findByText('Full refund · Waiting for review'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('A request is already on record'),
    ).toBeInTheDocument();
  });

  it.each([
    ['REQUESTED', 'Waiting for review'],
    ['EXECUTED', 'Completed'],
  ])('offers no new request after a %s refund', async (status, label) => {
    mocks.history.mockResolvedValue(history(false, record(status)));
    show();
    expect(
      await screen.findByText(`Full refund · ${label}`),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Refund reason')).not.toBeInTheDocument();
  });

  it('still shows a past reversal and its raw reason', async () => {
    mocks.history.mockResolvedValue(
      history(
        false,
        record('REQUESTED', {
          requestType: 'REVERSAL',
          reasonCode: 'OLD_CODE',
        }),
      ),
    );
    show();
    expect(
      await screen.findByText('Reversal · Waiting for review'),
    ).toBeInTheDocument();
    expect(screen.getByText('OLD_CODE')).toBeInTheDocument();
    expect(
      screen.getByText(/Reversals are no longer offered/),
    ).toBeInTheDocument();
  });

  it('does not read requests for a cashier', async () => {
    mocks.detail.mockResolvedValue({
      status: 'CONFIRMED',
      canManageCorrections: false,
    });
    show();
    expect(
      await screen.findByText(/Only a merchant owner or admin/),
    ).toBeInTheDocument();
    expect(mocks.history).not.toHaveBeenCalled();
  });
});
