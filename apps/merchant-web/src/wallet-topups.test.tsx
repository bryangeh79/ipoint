// @vitest-environment jsdom
import { ApiError, type McpBankDestinationDto } from '@ipoint/api-client';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WalletTopups } from './merchant-commerce';

const { get, upload } = vi.hoisted(() => ({ get: vi.fn(), upload: vi.fn() }));
vi.mock('./api/client', () => ({ api: { get, upload } }));

const CONTEXT = { branchId: 'branch-1', marketId: 'market-1' };
const account = (id: string, rate: string): McpBankDestinationDto => ({
  id,
  currency: 'MYR',
  bankName: `Synthetic Bank ${id}`,
  accountName: 'Synthetic iPoint',
  accountNumber: `000000-${id}`,
  mcpPerCurrencyUnit: rate,
});
const OLD = account('old', '1.0000000000');
const NEW = account('new', '1.2500000000');
const listed = (destination: McpBankDestinationDto | null) => ({
  data: { destination, items: [] },
});
const changedError = () =>
  new ApiError(409, {
    code: 'MCP_BANK_ACCOUNT_CHANGED',
    message: 'server wording',
  });
const sent = (index: number) => {
  const [, form, options] = upload.mock.calls[index] as [
    string,
    FormData,
    { idempotencyKey: string },
  ];
  return { form, key: options.idempotencyKey };
};

describe('WalletTopups', () => {
  let user: ReturnType<typeof userEvent.setup>;
  const submit = () =>
    screen.getByRole('button', { name: 'Submit bank transfer' });

  // jsdom does not count a simulated upload as a filled required field.
  const send = () => fireEvent.submit(submit().closest('form')!);

  async function fill() {
    render(<WalletTopups context={CONTEXT} onBalanceRefresh={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Manual Top Up' }));
    await user.type(await screen.findByLabelText('Amount (MYR)'), '125.00');
    await user.type(
      screen.getByLabelText('Bank transaction reference'),
      'REF-1234',
    );
    await user.upload(
      screen.getByLabelText('Transfer receipt'),
      new File(['x'], 'receipt.png', { type: 'image/png' }),
    );
  }
  function expectFilled() {
    expect(screen.getByLabelText('Amount (MYR)')).toHaveValue('125.00');
    expect(screen.getByLabelText('Bank transaction reference')).toHaveValue(
      'REF-1234',
    );
    expect(
      screen.getByLabelText<HTMLInputElement>('Transfer receipt').files,
    ).toHaveLength(1);
  }

  beforeEach(() => {
    get.mockReset().mockResolvedValue(listed(OLD));
    upload.mockReset().mockResolvedValue({ data: { id: 'topup' } });
    user = userEvent.setup();
  });
  afterEach(cleanup);

  it('stops at a refused account and sends again only after the new one is accepted', async () => {
    upload.mockRejectedValueOnce(changedError());
    await fill();
    get.mockResolvedValue(listed(NEW));
    send();
    expect(await screen.findByText('Synthetic Bank new')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(
      /has not been sent.*Synthetic Bank old, account 000000-old, do not transfer it again. Contact iPoint first/,
    );
    expect(screen.getByText('1 MYR = 1.25 MCP')).toBeInTheDocument();
    expect(screen.queryByText('server wording')).not.toBeInTheDocument();
    expect(submit()).toBeDisabled();
    expect(upload).toHaveBeenCalledTimes(1);
    expectFilled();

    await user.click(
      screen.getByRole('button', { name: 'Use the new account' }),
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expectFilled();
    send();
    expect(
      await screen.findByText(/Transfer submitted for review/),
    ).toBeInTheDocument();
    expect(sent(0).form.get('destinationId')).toBe('old');
    expect(sent(1).form.get('destinationId')).toBe('new');
    expect(sent(1).key).not.toBe(sent(0).key);
  });

  it('never swaps the shown account during a refresh', async () => {
    await fill();
    get.mockResolvedValue(listed(NEW));
    await user.click(
      screen.getByRole('button', { name: 'Refresh balance and status' }),
    );
    expect(
      await screen.findByText('The receiving account has changed'),
    ).toBeInTheDocument();
    expect(submit()).toBeDisabled();
    expectFilled();
    expect(upload).not.toHaveBeenCalled();
  });

  it('keeps the form when the account is withdrawn', async () => {
    upload.mockRejectedValueOnce(changedError());
    await fill();
    get.mockResolvedValue(listed(null));
    send();
    expect(
      await screen.findByText('Top-ups are not available right now'),
    ).toBeInTheDocument();
    expect(submit()).toBeDisabled();
    expectFilled();
    get.mockResolvedValue(listed(NEW));
    await user.click(screen.getByRole('button', { name: 'Check again' }));
    await user.click(
      await screen.findByRole('button', { name: 'Use the new account' }),
    );
    expect(submit()).toBeEnabled();
  });

  it('stays closed when the new account cannot be read yet', async () => {
    upload.mockRejectedValueOnce(changedError());
    await fill();
    get.mockRejectedValueOnce(new ApiError(500, { message: 'busy' }));
    send();
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(submit()).toBeDisabled();
    get.mockResolvedValue(listed(NEW));
    await user.click(retry);
    expect(
      await screen.findByRole('button', { name: 'Use the new account' }),
    ).toBeInTheDocument();
  });

  it('repeats the same request after an unclear answer, even if the account changed', async () => {
    upload.mockRejectedValueOnce(new ApiError(0, { message: 'offline' }));
    await fill();
    send();
    expect(
      await screen.findByText(/It will not be recorded twice/),
    ).toBeInTheDocument();
    get.mockResolvedValue(listed(NEW));
    await user.click(
      screen.getByRole('button', { name: 'Refresh balance and status' }),
    );
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    send();
    await screen.findByText(/Transfer submitted for review/);
    expect(sent(1).form.get('destinationId')).toBe('old');
    expect(sent(1).key).toBe(sent(0).key);
  });

  it('says that a market without an account cannot take top-ups', async () => {
    get.mockResolvedValue(listed(null));
    render(<WalletTopups context={CONTEXT} onBalanceRefresh={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Manual Top Up' }));
    expect(
      await screen.findByText(/You cannot top up right now/),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Submit bank transfer' }),
    ).not.toBeInTheDocument();
  });
});
