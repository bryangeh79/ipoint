// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '@ipoint/api-client';
import type {
  MerchantTransactionConfirmDto,
  MerchantTransactionListPageDto,
  MerchantTransactionPreviewDto,
} from '@ipoint/api-client';
import { TransactionsPage } from './transactions-page';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  detail: vi.fn(),
  preview: vi.fn(),
  lookupMember: vi.fn(),
  confirm: vi.fn(),
  packages: vi.fn(),
  api: {
    tokens: undefined as unknown,
    request: vi.fn(),
    login: vi.fn(),
    clearSession: vi.fn(),
    attemptSessionRestore: vi.fn(),
  },
}));

vi.mock('./api/client', () => ({
  api: mocks.api,
  merchantTransactionApi: {
    list: mocks.list,
    detail: mocks.detail,
    preview: mocks.preview,
    lookupMember: mocks.lookupMember,
    confirm: mocks.confirm,
    packages: mocks.packages,
  },
}));

const CONTEXT = { branchId: 'branch-1', marketId: 'market-1' };

const MOCK_HISTORY: MerchantTransactionListPageDto = {
  items: [
    {
      transactionNumber: '42',
      status: 'CONFIRMED',
      merchant: {
        merchantId: 'm-1',
        merchantName: 'Kopitiam',
        branchName: 'Main',
      },
      member: { maskedReference: 'M-****-1234', displayName: null },
      market: { marketCode: 'MY' },
      currency: 'MYR',
      purchaseAmount: '120.5000000000',
      package: { packageName: 'Standard', serviceFeeRate: '10.0000000000' },
      serviceFeeAmount: '12.0500000000',
      reward: {
        rewardRate: '1.0000000000',
        dailyRewardAmount: '1.2050000000',
        rewardCap: '10.0000000000',
        rewardStartBusinessDate: '2026-08-10',
      },
      merchantReceiptNumber: null,
      transactionNote: null,
      transactionTime: '2026-08-10T00:30:00.000Z',
      mcpDeducted: '12.0500000000',
      mcpBalanceAfter: '112.9500000000',
    },
    {
      transactionNumber: '41',
      status: 'CONFIRMED',
      merchant: {
        merchantId: 'm-1',
        merchantName: 'Kopitiam',
        branchName: 'Main',
      },
      member: { maskedReference: 'M-****-5678', displayName: 'Ali' },
      market: { marketCode: 'MY' },
      currency: 'MYR',
      purchaseAmount: '88.0000000000',
      package: { packageName: 'Standard', serviceFeeRate: '10.0000000000' },
      serviceFeeAmount: '8.8000000000',
      reward: {
        rewardRate: '1.0000000000',
        dailyRewardAmount: '0.8800000000',
        rewardCap: '10.0000000000',
        rewardStartBusinessDate: '2026-08-10',
      },
      merchantReceiptNumber: 'R-001',
      transactionNote: 'Lunch',
      transactionTime: '2026-08-09T12:00:00.000Z',
      mcpDeducted: '8.8000000000',
      mcpBalanceAfter: '121.2000000000',
    },
  ],
  nextCursor: null,
};

const MOCK_PREVIEW: MerchantTransactionPreviewDto = {
  previewSessionId: 'session-1',
  protectedMemberReference: 'M-****-1234',
  amount: '120.5000000000',
  currency: 'MYR',
  selectedPackage: { name: 'Standard', rate: '10.0000000000' },
  serviceFeeRate: '10.0000000000',
  estimatedMcpDebit: '12.0500000000',
  currentMcpBalance: '125.0000000000',
  estimatedMcpBalanceAfter: '112.9500000000',
  mcpSufficient: true,
  confirmAllowed: true,
  mcpShortfall: '0.0000000000',
  rewardRate: '1.0000000000',
  expectedDailyRewardAmount: '1.2050000000',
  rewardCap: '10.0000000000',
  rewardStartDate: '2026-08-10',
  transactionMarket: { code: 'MY', timezone: 'Asia/Kuala_Lumpur' },
  previewExpiresAt: '2026-08-10T02:00:00.000Z',
};

const MOCK_CONFIRM: MerchantTransactionConfirmDto = {
  transactionNumber: '43',
  status: 'CONFIRMED',
  transactionTime: '2026-08-10T00:45:00.000Z',
  merchant: {
    merchantId: 'm-1',
    merchantName: 'Kopitiam',
    branchName: 'Main',
  },
  market: { marketCode: 'MY' },
  currency: 'MYR',
  amount: '120.5000000000',
  serviceFee: '12.0500000000',
  mcpDeducted: '12.0500000000',
  mcpBalanceAfter: '112.9500000000',
  dailyRewardAmount: '1.2050000000',
  rewardCap: '10.0000000000',
  rewardStartBusinessDate: '2026-08-10',
  receiptData: {
    transactionNumber: '43',
    status: 'CONFIRMED',
    merchant: {
      merchantId: 'm-1',
      merchantName: 'Kopitiam',
      branchName: 'Main',
    },
    member: { maskedReference: 'M-****-1234', displayName: null },
    market: { marketCode: 'MY' },
    currency: 'MYR',
    purchaseAmount: '120.5000000000',
    package: { packageName: 'Standard', serviceFeeRate: '10.0000000000' },
    serviceFeeAmount: '12.0500000000',
    reward: {
      rewardRate: '1.0000000000',
      dailyRewardAmount: '1.2050000000',
      rewardCap: '10.0000000000',
      rewardStartBusinessDate: '2026-08-10',
    },
    merchantReceiptNumber: null,
    transactionNote: null,
    transactionTime: '2026-08-10T00:45:00.000Z',
  },
};

const profile = (id: string, name: string, rate: string) => ({
  id,
  name,
  rate,
  isDefault: id === 'standard',
});
const STANDARD = profile('standard', 'Standard', '10.00');
const PREMIUM = profile('premium', 'Premium', '15.00');

const listMock = mocks.list as ReturnType<typeof vi.fn>;
const detailMock = mocks.detail as ReturnType<typeof vi.fn>;
const previewMock = mocks.preview as ReturnType<typeof vi.fn>;
const confirmMock = mocks.confirm as ReturnType<typeof vi.fn>;

function renderTransactionsPage() {
  return render(<TransactionsPage context={CONTEXT} />);
}

async function goToPreview(user: ReturnType<typeof userEvent.setup>) {
  renderTransactionsPage();
  await user.click(
    await screen.findByRole('button', { name: 'New transaction' }),
  );
  await user.type(screen.getByLabelText('Amount'), '120.50');
  await user.type(screen.getByLabelText('Member QR token'), 'qr-member-1');
  await user.click(screen.getByRole('button', { name: 'Preview transaction' }));
  await screen.findByTestId('transaction-preview-quote');
}

describe('TransactionsPage', () => {
  let user: ReturnType<typeof userEvent.setup>;

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    user = userEvent.setup();
    listMock.mockResolvedValue(MOCK_HISTORY);
    mocks.packages.mockReset().mockResolvedValue({ items: [STANDARD] });
    previewMock.mockReset();
    previewMock.mockResolvedValue(MOCK_PREVIEW);
    confirmMock.mockResolvedValue(MOCK_CONFIRM);
    detailMock.mockResolvedValue(MOCK_CONFIRM.receiptData);
    mocks.lookupMember.mockResolvedValue({
      displayName: 'Test Member',
      protectedMemberReference: 'M-****-1234',
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders the history list with exact amount strings', async () => {
    renderTransactionsPage();
    const rows = await screen.findAllByTestId('transaction-history-row');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain('42');
    // '120.5000000000' -> '120.5' and '88.0000000000' -> '88' (display-only trim)
    expect(rows[0]?.textContent).toContain('MYR 120.5');
    expect(rows[1]?.textContent).toContain('MYR 88');
    expect(rows[0]?.textContent).toContain('M-****-1234');
    expect(rows[1]?.textContent).toContain('M-****-5678');
    expect(rows[0]?.textContent).toContain('CONFIRMED');
    expect(listMock).toHaveBeenCalledWith({
      limit: 20,
      branchId: CONTEXT.branchId,
    });
  });

  it('shows the explicit empty state when there are no transactions', async () => {
    listMock.mockResolvedValue({ items: [], nextCursor: null });
    renderTransactionsPage();
    expect(
      await screen.findByTestId('transaction-history-empty'),
    ).toBeInTheDocument();
    expect(screen.getByText('No transactions yet')).toBeInTheDocument();
  });

  it('keeps the amount-first flow with exact amounts and explicit member identification on phones', async () => {
    mocks.packages.mockResolvedValueOnce({ items: [STANDARD, PREMIUM] });
    render(<TransactionsPage context={CONTEXT} mobile startCheckout />);
    await user.click(
      screen.getByRole('button', { name: 'Enter amount first' }),
    );
    for (const key of ['1', '2', '0', '.', '5', '0']) {
      await user.click(screen.getByRole('button', { name: key }));
    }
    const scan = screen.getByRole('button', { name: 'Scan Member QR' });
    expect(scan).toBeDisabled();
    await user.click(
      await screen.findByRole('radio', { name: 'Standard (10%)' }),
    );
    await user.click(scan);
    expect(await screen.findByText(/Camera unavailable/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Member QR token'), 'test-qr');
    await user.click(screen.getByRole('button', { name: 'Identify member' }));
    expect(await screen.findByText('Test Member')).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: 'Preview transaction' }),
    );
    expect(
      await screen.findByRole('heading', { name: 'Review transaction' }),
    ).toBeInTheDocument();
    expect(previewMock).toHaveBeenCalledWith(
      {
        amount: '120.50',
        memberQrToken: 'test-qr',
        packageId: 'standard',
        branchId: CONTEXT.branchId,
      },
      CONTEXT.marketId,
      expect.any(String),
    );
    expect(confirmMock).not.toHaveBeenCalled();
  });

  it('identifies a member before showing the keypad and clears that identity on rescan', async () => {
    render(<TransactionsPage context={CONTEXT} mobile startCheckout />);
    expect(screen.queryByLabelText('Enter Amount')).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Member QR token'), 'first-qr');
    await user.click(screen.getByRole('button', { name: 'Identify member' }));
    expect(await screen.findByText('Test Member')).toBeInTheDocument();
    expect(mocks.lookupMember).toHaveBeenCalledWith(
      { branchId: CONTEXT.branchId, memberQrToken: 'first-qr' },
      CONTEXT.marketId,
    );
    expect(previewMock).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '8' }));
    await user.click(screen.getByRole('button', { name: 'Rescan' }));
    expect(screen.queryByText('Test Member')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Member QR token')).toHaveValue('');
    mocks.lookupMember.mockResolvedValueOnce({
      displayName: 'Another Member',
      protectedMemberReference: 'M-****-5678',
    });
    await user.type(screen.getByLabelText('Member QR token'), 'second-qr');
    await user.click(screen.getByRole('button', { name: 'Identify member' }));
    expect(await screen.findByText('Another Member')).toBeInTheDocument();
    expect(screen.getByLabelText('Enter Amount')).toHaveValue('8');
    await user.click(
      screen.getByRole('button', { name: 'Preview transaction' }),
    );
    expect(previewMock).toHaveBeenCalledWith(
      { amount: '8', memberQrToken: 'second-qr', branchId: CONTEXT.branchId },
      CONTEXT.marketId,
      expect.any(String),
    );
    expect(confirmMock).not.toHaveBeenCalled();
  });

  it('opens the desktop scanner and keeps manual checkout available without a camera', async () => {
    renderTransactionsPage();
    await user.click(
      await screen.findByRole('button', { name: 'New transaction' }),
    );
    await user.type(screen.getByLabelText('Amount'), '120.50');
    await user.click(screen.getByRole('button', { name: 'Open camera' }));
    expect(await screen.findByText(/Camera unavailable/)).toBeInTheDocument();
    expect(previewMock).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText('Member QR token'), 'test-qr');
    await user.click(
      screen.getByRole('button', { name: 'Preview transaction' }),
    );
    expect(previewMock).toHaveBeenCalledWith(
      {
        amount: '120.50',
        memberQrToken: 'test-qr',
        branchId: CONTEXT.branchId,
      },
      CONTEXT.marketId,
      expect.any(String),
    );
    expect(confirmMock).not.toHaveBeenCalled();
  });

  it('shows the market gate on a 403 market error', async () => {
    listMock.mockRejectedValue(
      new ApiError(403, {
        // Real frozen controller code (transaction.errors.ts) — the generic
        // MARKET_ACCESS_DENIED is never returned by this surface.
        code: 'TRANSACTION_MARKET_MISMATCH',
        message:
          'Transaction market does not match the current market context.',
      }),
    );
    renderTransactionsPage();
    expect(await screen.findByText('Market access denied')).toBeInTheDocument();
    expect(screen.getByText('Retry')).toBeInTheDocument();
  });

  it('shows retry on a generic list error', async () => {
    listMock.mockRejectedValue(new ApiError(0, { message: 'Network failure' }));
    renderTransactionsPage();
    expect(await screen.findByText('You are offline')).toBeInTheDocument();
    expect(screen.getByText('Retry')).toBeInTheDocument();
  });

  it('loads the next page with the server cursor', async () => {
    listMock
      .mockResolvedValueOnce({
        items: [MOCK_HISTORY.items[0]],
        nextCursor: 'cursor-2',
      })
      .mockResolvedValueOnce({
        items: [MOCK_HISTORY.items[1]],
        nextCursor: null,
      });
    renderTransactionsPage();
    await screen.findAllByTestId('transaction-history-row');
    await user.click(screen.getByTestId('transaction-load-more'));
    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(2);
    });
    expect(listMock.mock.calls[1]).toEqual([
      { limit: 20, cursor: 'cursor-2', branchId: CONTEXT.branchId },
    ]);
    const rows = await screen.findAllByTestId('transaction-history-row');
    expect(rows).toHaveLength(2);
    expect(
      screen.queryByTestId('transaction-load-more'),
    ).not.toBeInTheDocument();
  });

  it('opens a receipt from the history list via the detail endpoint', async () => {
    renderTransactionsPage();
    await screen.findAllByTestId('transaction-history-row');
    const firstRow = screen.getAllByTestId('transaction-history-row')[0]!;
    await user.click(
      within(firstRow).getByRole('button', { name: 'View receipt' }),
    );
    expect(
      await screen.findByTestId('transaction-receipt'),
    ).toBeInTheDocument();
    expect(detailMock).toHaveBeenCalledWith('42');
    expect(screen.getByText('M-****-1234')).toBeInTheDocument();
    // receipt shows exact amounts
    expect(screen.getByText('MYR 120.5')).toBeInTheDocument();
    expect(screen.getByText('MYR 12.05')).toBeInTheDocument();
    expect(screen.getByText('1.205 iPoint')).toBeInTheDocument();
    expect(screen.getByText('10 iPoint')).toBeInTheDocument();
  });

  it('submits the preview form with the market id and an idempotency key', async () => {
    await goToPreview(user);
    const call = previewMock.mock.calls[0] as [
      Record<string, unknown>,
      string,
      string,
    ];
    expect(call[0]).toEqual({
      amount: '120.50',
      memberQrToken: 'qr-member-1',
      branchId: CONTEXT.branchId,
    });
    expect(call[1]).toBe(CONTEXT.marketId);
    expect(typeof call[2]).toBe('string');
    expect(call[2].length).toBeGreaterThan(0);
  });

  it('shows the server quote with exact decimal amounts', async () => {
    await goToPreview(user);
    const quote = screen.getByTestId('transaction-preview-quote');
    // '120.5000000000' -> '120.5', '125.0000000000' -> '125'
    expect(quote.textContent).toContain('MYR 120.5');
    expect(within(quote).getByText('125 MCP')).toBeInTheDocument();
    expect(within(quote).getByText('12.05 MCP')).toBeInTheDocument();
    expect(within(quote).getByText('112.95 MCP')).toBeInTheDocument();
    expect(within(quote).getByText('1.205 iPoint')).toBeInTheDocument();
    expect(within(quote).getByText('10 iPoint')).toBeInTheDocument();
    expect(quote.textContent).toContain('M-****-1234');
    expect(quote.textContent).toContain('MY (Asia/Kuala_Lumpur)');
    expect(quote.textContent).toContain('10%');
  });

  it('confirms with the same attempt key and shows the receipt', async () => {
    await goToPreview(user);
    await user.click(screen.getByTestId('transaction-confirm'));
    expect(
      await screen.findByTestId('transaction-receipt'),
    ).toBeInTheDocument();
    expect(confirmMock).toHaveBeenCalledTimes(1);
    const call = confirmMock.mock.calls[0] as [string, unknown, string];
    expect(call[0]).toBe('session-1');
    expect(call[1]).toEqual({});
    const previewKey = (previewMock.mock.calls[0] as unknown[])[2] as string;
    expect(call[2]).toBe(previewKey);
    // receipt content from the confirm response
    expect(screen.getByText('Receipt 43 · CONFIRMED')).toBeInTheDocument();
    expect(screen.getByText('MYR 120.5')).toBeInTheDocument();
  });

  it('does not double-submit the preview when submitted twice', async () => {
    let resolvePreview: (
      value: MerchantTransactionPreviewDto,
    ) => void = () => {};
    previewMock.mockReturnValue(
      new Promise<MerchantTransactionPreviewDto>((resolve) => {
        resolvePreview = resolve;
      }),
    );
    renderTransactionsPage();
    await user.click(
      await screen.findByRole('button', { name: 'New transaction' }),
    );
    await user.type(screen.getByLabelText('Amount'), '10.00');
    await user.type(screen.getByLabelText('Member QR token'), 'qr-member-1');
    const submit = screen.getByRole('button', {
      name: 'Preview transaction',
    });
    await user.click(submit);
    await user.click(submit);
    expect(previewMock).toHaveBeenCalledTimes(1);
    resolvePreview(MOCK_PREVIEW);
    expect(
      await screen.findByTestId('transaction-preview-quote'),
    ).toBeInTheDocument();
  });

  it('does not double-submit the confirm when clicked twice', async () => {
    let resolveConfirm: (
      value: MerchantTransactionConfirmDto,
    ) => void = () => {};
    confirmMock.mockReturnValue(
      new Promise<MerchantTransactionConfirmDto>((resolve) => {
        resolveConfirm = resolve;
      }),
    );
    await goToPreview(user);
    const confirm = screen.getByTestId('transaction-confirm');
    await user.click(confirm);
    await user.click(confirm);
    expect(confirmMock).toHaveBeenCalledTimes(1);
    resolveConfirm(MOCK_CONFIRM);
    expect(
      await screen.findByTestId('transaction-receipt'),
    ).toBeInTheDocument();
  });

  it('reuses the same idempotency key on retry after a failed preview', async () => {
    previewMock
      .mockRejectedValueOnce(
        new ApiError(422, {
          code: 'TRANSACTION_AMOUNT_BELOW_MINIMUM',
          message: 'Amount is below the market minimum.',
        }),
      )
      .mockResolvedValueOnce(MOCK_PREVIEW);
    renderTransactionsPage();
    await user.click(
      await screen.findByRole('button', { name: 'New transaction' }),
    );
    await user.type(screen.getByLabelText('Amount'), '1.00');
    await user.type(screen.getByLabelText('Member QR token'), 'qr-member-1');
    const submit = screen.getByRole('button', {
      name: 'Preview transaction',
    });
    await user.click(submit);
    await waitFor(() => {
      expect(previewMock).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByText('Amount is too low')).toBeInTheDocument();
    // fix the amount and retry with the same key
    await user.clear(screen.getByLabelText('Amount'));
    await user.type(screen.getByLabelText('Amount'), '120.50');
    await user.click(submit);
    expect(
      await screen.findByTestId('transaction-preview-quote'),
    ).toBeInTheDocument();
    expect(previewMock).toHaveBeenCalledTimes(2);
    const firstKey = (previewMock.mock.calls[0] as unknown[])[2] as string;
    const secondKey = (previewMock.mock.calls[1] as unknown[])[2] as string;
    expect(secondKey).toBe(firstKey);
  });

  it('reuses the same idempotency key on retry after a failed confirm', async () => {
    confirmMock
      .mockRejectedValueOnce(
        new ApiError(500, {
          code: 'TRANSACTION_CONFIRMATION_FAILED',
          message: 'The confirmation could not be completed.',
        }),
      )
      .mockResolvedValueOnce(MOCK_CONFIRM);
    await goToPreview(user);
    await user.click(screen.getByTestId('transaction-confirm'));
    await waitFor(() => {
      expect(confirmMock).toHaveBeenCalledTimes(1);
    });
    expect(
      screen.getByText('TRANSACTION_CONFIRMATION_FAILED'),
    ).toBeInTheDocument();
    await user.click(screen.getByTestId('transaction-confirm'));
    expect(
      await screen.findByTestId('transaction-receipt'),
    ).toBeInTheDocument();
    expect(confirmMock).toHaveBeenCalledTimes(2);
    const firstKey = (confirmMock.mock.calls[0] as unknown[])[2] as string;
    const secondKey = (confirmMock.mock.calls[1] as unknown[])[2] as string;
    expect(secondKey).toBe(firstKey);
  });

  describe('when the answer to a confirmation is lost', () => {
    const stored = () =>
      window.localStorage.getItem('ipoint.merchant.unfinished-sales');
    const lost = new ApiError(0, { code: 'NETWORK_OFFLINE' });
    const finish = () =>
      user.click(screen.getByRole('button', { name: 'Finish this sale' }));

    async function reloadAfterLostAnswer() {
      // The page goes away before the answer arrives.
      confirmMock.mockReturnValueOnce(new Promise(() => undefined));
      await goToPreview(user);
      await user.click(screen.getByTestId('transaction-confirm'));
      cleanup();
      renderTransactionsPage();
      return screen.findByTestId('unfinished-sale');
    }

    it('finishes the same sale after a reload instead of starting another', async () => {
      const notice = await reloadAfterLostAnswer();
      expect(notice).toHaveTextContent('MYR 120.5');
      expect(notice).toHaveTextContent('may already be recorded');
      // No form to charge again, and nothing about the member is stored.
      await user.click(screen.getByRole('button', { name: 'New transaction' }));
      expect(screen.getByTestId('unfinished-sale')).toBeInTheDocument();
      expect(screen.queryByLabelText('Amount')).toBeNull();
      expect(stored()).not.toMatch(/qr-member-1|M-\*|1234/);

      await finish();
      expect(
        await screen.findByTestId('transaction-receipt'),
      ).toBeInTheDocument();
      expect(confirmMock).toHaveBeenCalledTimes(2);
      expect(confirmMock.mock.calls[1]).toEqual(confirmMock.mock.calls[0]);
      expect(previewMock).toHaveBeenCalledTimes(1);
      expect(stored()).toBeNull();
    });

    it('keeps the sale while there is still no answer', async () => {
      await reloadAfterLostAnswer();
      confirmMock.mockRejectedValueOnce(lost);
      await finish();
      expect(await screen.findByText('Still no result')).toBeInTheDocument();
      expect(stored()).toContain('session-1');
      await finish();
      expect(
        await screen.findByTestId('transaction-receipt'),
      ).toBeInTheDocument();
    });

    it('allows a new sale once the server says the old one was not recorded', async () => {
      await reloadAfterLostAnswer();
      confirmMock.mockRejectedValueOnce(
        new ApiError(409, { code: 'TRANSACTION_PREVIEW_EXPIRED' }),
      );
      await finish();
      expect(
        await screen.findByText('The sale was not recorded'),
      ).toBeInTheDocument();
      expect(stored()).toBeNull();
      await user.click(screen.getByRole('button', { name: 'New transaction' }));
      expect(screen.getByLabelText('Amount')).toBeInTheDocument();
    });

    it('does not treat other refusals as proof that nothing was recorded', async () => {
      await reloadAfterLostAnswer();
      confirmMock.mockRejectedValueOnce(
        new ApiError(409, { code: 'TRANSACTION_PREVIEW_ALREADY_CONFIRMED' }),
      );
      await finish();
      expect(await screen.findByText('Still no result')).toBeInTheDocument();
      expect(stored()).not.toBeNull();
    });

    it('can be closed after the cashier checked the sales', async () => {
      await reloadAfterLostAnswer();
      await user.click(
        screen.getByRole('button', { name: 'Close, I checked Transactions' }),
      );
      expect(screen.queryByTestId('unfinished-sale')).toBeNull();
      expect(stored()).toBeNull();
      expect(confirmMock).toHaveBeenCalledTimes(1);
    });

    it('also guards Start over in the same page', async () => {
      confirmMock.mockRejectedValueOnce(lost);
      await goToPreview(user);
      await user.click(screen.getByTestId('transaction-confirm'));
      await screen.findByText('You are offline');
      await user.click(screen.getByTestId('transaction-start-over'));
      expect(screen.getByTestId('unfinished-sale')).toBeInTheDocument();
      expect(screen.queryByLabelText('Amount')).toBeNull();
    });

    it('is not shown for another store', async () => {
      await reloadAfterLostAnswer();
      cleanup();
      render(
        <TransactionsPage context={{ ...CONTEXT, branchId: 'branch-2' }} />,
      );
      await screen.findAllByTestId('transaction-history-row');
      expect(screen.queryByTestId('unfinished-sale')).toBeNull();
    });

    it.each([
      ['a recorded sale', undefined],
      ['a refused sale', 'TRANSACTION_INSUFFICIENT_MCP'],
    ])('leaves nothing behind after %s', async (_, code) => {
      if (code) confirmMock.mockRejectedValueOnce(new ApiError(409, { code }));
      await goToPreview(user);
      await user.click(screen.getByTestId('transaction-confirm'));
      await waitFor(() => expect(stored()).toBeNull());
      expect(confirmMock).toHaveBeenCalledTimes(1);
    });
  });

  it('asks for a new quote when the sale limits changed after the quote', async () => {
    confirmMock.mockRejectedValueOnce(
      new ApiError(409, {
        code: 'TRANSACTION_QUOTE_LIMITS_CHANGED',
        message: 'server wording',
      }),
    );
    await goToPreview(user);
    await user.click(screen.getByTestId('transaction-confirm'));

    expect(await screen.findByText(/No sale was recorded/)).toBeInTheDocument();
    expect(screen.queryByText('server wording')).not.toBeInTheDocument();
    expect(screen.queryByText(/may already be recorded/)).toBeNull();
    expect(screen.queryByTestId('transaction-confirm')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Get a new quote' }));
    // What the cashier typed is kept, and the error is gone.
    expect(screen.getByLabelText('Amount')).not.toHaveValue('');
    expect(screen.getByLabelText('Member QR token')).not.toHaveValue('');
    expect(screen.queryByText(/No sale was recorded/)).toBeNull();
    await user.click(
      screen.getByRole('button', { name: 'Preview transaction' }),
    );
    await user.click(await screen.findByTestId('transaction-confirm'));
    expect(
      await screen.findByTestId('transaction-receipt'),
    ).toBeInTheDocument();

    const keys = [...previewMock.mock.calls, ...confirmMock.mock.calls].map(
      (call) => (call as unknown[])[2],
    );
    expect(keys[1]).not.toBe(keys[0]);
    expect(keys.slice(2)).toEqual([keys[0], keys[1]]);
  });

  it('scans again for a new quote on the scan-first checkout', async () => {
    confirmMock.mockRejectedValueOnce(
      new ApiError(409, { code: 'TRANSACTION_QUOTE_LIMITS_CHANGED' }),
    );
    mocks.lookupMember.mockResolvedValue({
      protectedMemberReference: 'M-****-1234',
      displayName: null,
    });
    render(<TransactionsPage context={CONTEXT} mobile startCheckout />);
    await user.type(screen.getByLabelText('Member QR token'), 'qr-member-1');
    await user.click(screen.getByRole('button', { name: 'Identify member' }));
    await user.type(await screen.findByLabelText('Enter Amount'), '120.50');
    await user.click(
      screen.getByRole('button', { name: 'Preview transaction' }),
    );
    await user.click(await screen.findByTestId('transaction-confirm'));
    await user.click(
      await screen.findByRole('button', { name: 'Get a new quote' }),
    );
    expect(
      screen.getByRole('heading', { name: 'Scan Member QR' }),
    ).toBeInTheDocument();
  });

  it('starts a fresh idempotency key after success (M-1 regression)', async () => {
    await goToPreview(user);
    const previewKey = (previewMock.mock.calls[0] as unknown[])[2] as string;
    await user.click(screen.getByTestId('transaction-confirm'));
    expect(
      await screen.findByTestId('transaction-receipt'),
    ).toBeInTheDocument();
    // success resets the attempt; the next transaction gets a new key
    await user.click(screen.getByTestId('transaction-new-attempt'));
    await user.type(screen.getByLabelText('Amount'), '50.00');
    await user.type(screen.getByLabelText('Member QR token'), 'qr-member-2');
    await user.click(
      screen.getByRole('button', { name: 'Preview transaction' }),
    );
    await screen.findByTestId('transaction-preview-quote');
    expect(previewMock).toHaveBeenCalledTimes(2);
    const secondKey = (previewMock.mock.calls[1] as unknown[])[2] as string;
    expect(secondKey).not.toBe(previewKey);
    expect(secondKey.length).toBeGreaterThan(0);
  });

  it('keeps the form usable and shows the error on a failed preview', async () => {
    previewMock.mockRejectedValue(
      new ApiError(422, {
        code: 'TRANSACTION_MEMBER_QR_INVALID',
        message: 'The member QR token is invalid or expired.',
      }),
    );
    renderTransactionsPage();
    await user.click(
      await screen.findByRole('button', { name: 'New transaction' }),
    );
    await user.type(screen.getByLabelText('Amount'), '120.50');
    await user.type(screen.getByLabelText('Member QR token'), 'bad-qr');
    await user.click(
      screen.getByRole('button', { name: 'Preview transaction' }),
    );
    expect(
      await screen.findByText('The member QR token is invalid or expired.'),
    ).toBeInTheDocument();
    expect(screen.getByTestId('transaction-preview-form')).toBeInTheDocument();
    // the attempt key is retained for retry
    expect(previewMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['TRANSACTION_AMOUNT_BELOW_MINIMUM', 'Amount is too low'],
    ['TRANSACTION_AMOUNT_ABOVE_MAXIMUM', 'Amount is too high'],
    ['TRANSACTION_PACKAGE_REWARD_RATE_MISSING', 'iPoint rate is not set up'],
  ])('explains %s in plain words', async (code, title) => {
    previewMock.mockRejectedValueOnce(
      new ApiError(400, { code, message: 'server wording' }),
    );
    renderTransactionsPage();
    await user.click(
      await screen.findByRole('button', { name: 'New transaction' }),
    );
    await user.type(screen.getByLabelText('Amount'), '120.50');
    await user.type(screen.getByLabelText('Member QR token'), 'qr-1');
    await user.click(
      screen.getByRole('button', { name: 'Preview transaction' }),
    );
    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(screen.getByText(/Contact iPoint/)).toBeInTheDocument();
    expect(screen.queryByText('server wording')).not.toBeInTheDocument();
  });

  it('offers no export/download affordance and no reversal/refund actions', async () => {
    await goToPreview(user);
    await user.click(screen.getByTestId('transaction-confirm'));
    await screen.findByTestId('transaction-receipt');
    expect(screen.queryByText(/export/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/download/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/reversal/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/refund/i)).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: /export/i }),
    ).not.toBeInTheDocument();
  });

  describe('desktop service fee profiles', () => {
    const keyOf = (index: number) =>
      (previewMock.mock.calls[index] as unknown[])[2];
    const packageOf = (index: number) =>
      (previewMock.mock.calls[index] as [{ packageId?: string }])[0].packageId;
    const previewButton = () =>
      screen.getByRole('button', { name: 'Preview transaction' });

    async function openForm() {
      renderTransactionsPage();
      await user.click(
        await screen.findByRole('button', { name: 'New transaction' }),
      );
      await user.type(screen.getByLabelText('Amount'), '120.50');
      await user.type(screen.getByLabelText('Member QR token'), 'qr-1');
    }

    async function quoteStandard() {
      mocks.packages.mockResolvedValue({ items: [STANDARD, PREMIUM] });
      await openForm();
      await user.click(
        await screen.findByRole('radio', { name: 'Standard (10%)' }),
      );
      await user.click(previewButton());
      await screen.findByTestId('transaction-preview-quote');
    }

    it('shows the single profile without asking for a choice', async () => {
      await openForm();
      expect(await screen.findByText('Standard (10%)')).toBeInTheDocument();
      expect(screen.queryByRole('radio')).not.toBeInTheDocument();
      await user.click(previewButton());
      await screen.findByTestId('transaction-preview-quote');
      expect(packageOf(0)).toBeUndefined();
      expect(
        screen.queryByRole('button', { name: 'Change service fee profile' }),
      ).not.toBeInTheDocument();
    });

    it('requires a choice when there are several', async () => {
      mocks.packages.mockResolvedValue({ items: [STANDARD, PREMIUM] });
      await openForm();
      expect(await screen.findAllByRole('radio')).toHaveLength(2);
      expect(previewButton()).toBeDisabled();
      await user.type(screen.getByLabelText('Member QR token'), '{Enter}');
      expect(previewMock).not.toHaveBeenCalled();
      await user.click(screen.getByRole('radio', { name: 'Premium (15%)' }));
      await user.click(previewButton());
      await screen.findByTestId('transaction-preview-quote');
      expect(packageOf(0)).toBe('premium');
    });

    it('drops the old quote when the profile changes and confirms only the new one', async () => {
      await quoteStandard();
      await user.click(
        screen.getByRole('button', { name: 'Change service fee profile' }),
      );
      expect(
        screen.queryByTestId('transaction-confirm'),
      ).not.toBeInTheDocument();
      expect(screen.getByLabelText('Amount')).toHaveValue('120.50');
      expect(screen.getByLabelText('Member QR token')).toHaveValue('qr-1');
      previewMock.mockResolvedValueOnce({
        ...MOCK_PREVIEW,
        previewSessionId: 'session-2',
        serviceFeeRate: '15.0000000000',
        selectedPackage: { name: 'Premium', rate: '15.0000000000' },
      });
      await user.click(
        await screen.findByRole('radio', { name: 'Premium (15%)' }),
      );
      await user.click(previewButton());
      const quote = await screen.findByTestId('transaction-preview-quote');
      expect(within(quote).getByText('15%')).toBeInTheDocument();
      expect(packageOf(1)).toBe('premium');
      expect(keyOf(1)).not.toBe(keyOf(0));
      await user.click(screen.getByTestId('transaction-confirm'));
      await screen.findByTestId('transaction-receipt');
      expect(confirmMock.mock.calls).toEqual([['session-2', {}, keyOf(1)]]);
    });

    it('allows only a retry of the same sale after an uncertain confirm', async () => {
      confirmMock.mockRejectedValueOnce(
        new ApiError(0, { message: 'Network failure' }),
      );
      await quoteStandard();
      await user.click(screen.getByTestId('transaction-confirm'));
      expect(
        await screen.findByText(/sale may already be recorded/),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Change service fee profile' }),
      ).not.toBeInTheDocument();
      await user.click(screen.getByTestId('transaction-confirm'));
      await screen.findByTestId('transaction-receipt');
      expect(confirmMock).toHaveBeenCalledTimes(2);
      expect(confirmMock.mock.calls[1]).toEqual(confirmMock.mock.calls[0]);
    });

    it('locks the choice while quoting and uses a new key after a failed quote', async () => {
      mocks.packages.mockResolvedValue({ items: [STANDARD, PREMIUM] });
      let fail: (error: unknown) => void = () => {};
      previewMock.mockReturnValueOnce(
        new Promise((_, reject) => {
          fail = reject;
        }),
      );
      await openForm();
      await user.click(
        await screen.findByRole('radio', { name: 'Standard (10%)' }),
      );
      await user.click(previewButton());
      const premium = screen.getByRole('radio', { name: 'Premium (15%)' });
      expect(premium).toBeDisabled();
      fail(new ApiError(0, { message: 'Network failure' }));
      await waitFor(() => expect(premium).toBeEnabled());
      await user.click(premium);
      await user.click(previewButton());
      await screen.findByTestId('transaction-preview-quote');
      expect(packageOf(1)).toBe('premium');
      expect(keyOf(1)).not.toBe(keyOf(0));
    });

    it('explains a missing active profile and can check again', async () => {
      mocks.packages.mockResolvedValueOnce({ items: [] });
      await openForm();
      expect(
        await screen.findByText('No active service fee profile'),
      ).toBeInTheDocument();
      expect(previewButton()).toBeDisabled();
      await user.click(screen.getByRole('button', { name: 'Check again' }));
      expect(await screen.findByText('Standard (10%)')).toBeInTheDocument();
      expect(previewButton()).toBeEnabled();
    });

    it.each([false, true])(
      'reads the profiles again when the chosen one is gone (phone: %s)',
      async (mobile) => {
        mocks.packages.mockResolvedValueOnce({ items: [STANDARD, PREMIUM] });
        previewMock.mockRejectedValueOnce(
          new ApiError(400, { code: 'TRANSACTION_PACKAGE_INVALID' }),
        );
        if (mobile) {
          render(<TransactionsPage context={CONTEXT} mobile startCheckout />);
          await user.type(screen.getByLabelText('Member QR token'), 'qr-1');
          await user.click(
            screen.getByRole('button', { name: 'Identify member' }),
          );
          await user.type(await screen.findByLabelText('Enter Amount'), '20');
        } else await openForm();
        await user.click(
          await screen.findByRole('radio', { name: 'Premium (15%)' }),
        );
        const THIRD = profile('third', 'Third', '7.500000');
        mocks.packages.mockResolvedValueOnce({ items: [STANDARD, THIRD] });
        await user.click(previewButton());
        expect(
          await screen.findByRole('radio', { name: 'Third (7.5%)' }),
        ).not.toBeChecked();
        expect(
          screen.getByText('Check the service fee profile'),
        ).toBeInTheDocument();
        expect(screen.queryByText(/Premium/)).toBeNull();
        expect(previewButton()).toBeDisabled();
        await user.click(screen.getByRole('radio', { name: 'Third (7.5%)' }));
        await user.click(previewButton());
        await screen.findByTestId('transaction-preview-quote');
        expect(packageOf(1)).toBe('third');
        expect(keyOf(1)).not.toBe(keyOf(0));
      },
    );

    it('explains a missing profile on the phone too', async () => {
      mocks.packages.mockResolvedValueOnce({ items: [] });
      render(<TransactionsPage context={CONTEXT} mobile startCheckout />);
      await user.click(
        screen.getByRole('button', { name: 'Enter amount first' }),
      );
      await user.click(screen.getByRole('button', { name: '8' }));
      expect(
        await screen.findByText('No active service fee profile'),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Scan Member QR' }),
      ).toBeDisabled();
      await user.click(screen.getByRole('button', { name: 'Check again' }));
      expect(await screen.findByText('Standard (10%)')).toBeInTheDocument();
    });

    it('explains a failed profile read, offers retry and leaves the check to the server', async () => {
      mocks.packages.mockRejectedValueOnce(
        new ApiError(0, { message: 'Network failure' }),
      );
      await openForm();
      expect(
        await screen.findByText(/Service fee profiles unavailable/),
      ).toBeInTheDocument();
      expect(previewButton()).toBeEnabled();
      await user.click(screen.getByRole('button', { name: 'Retry profiles' }));
      expect(await screen.findByText('Standard (10%)')).toBeInTheDocument();
    });
  });
});
