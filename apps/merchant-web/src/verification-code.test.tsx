// @vitest-environment jsdom
import { ApiError } from '@ipoint/api-client';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MerchantApp } from './merchant-app';

const mocks = vi.hoisted(() => ({
  api: {
    tokens: undefined as object | undefined,
    onSessionExpired: null,
    request: vi.fn(),
    get: vi.fn(),
    login: vi.fn(),
    logout: vi.fn(),
    restoreSession: vi.fn(),
    clearSession: vi.fn(),
  },
}));
vi.mock('./api/client', () => ({
  api: mocks.api,
  merchantStoreDetailsApi: {},
  merchantStoresApi: {
    listStores: () => Promise.resolve([]),
    listRegistrationMarkets: () =>
      Promise.resolve([{ id: 'market-1', code: 'MY', name: 'Malaysia' }]),
  },
  merchantTransactionApi: {},
}));
const { api } = mocks;

const limited = () => new ApiError(429, { code: 'AUTH_RATE_LIMITED' });
const sentTo = (path: string) =>
  api.request.mock.calls
    .filter(([called]) => called === path)
    .map(([, options]) => (options as { body: Record<string, string> }).body);
const settle = () => act(() => vi.advanceTimersByTimeAsync(0));
const pass = (seconds: number) =>
  act(() => vi.advanceTimersByTimeAsync(seconds * 1000));

/** The form that holds this button; the desktop page shows three forms. */
const formWith = (button: string) =>
  within(screen.getByRole('button', { name: button }).closest('form')!);
type Form = ReturnType<typeof formWith>;
const fill = (form: Form, label: string, value: string) =>
  fireEvent.change(form.getByLabelText(label), { target: { value } });
async function press(form: Form, name: string) {
  fireEvent.click(form.getByRole('button', { name }));
  await settle();
}

let answers: object[];
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  api.restoreSession.mockResolvedValue('signed-out');
  answers = [];
  let count = 0;
  api.request.mockImplementation((path: string) => {
    if (path !== '/auth/otp/issue') return Promise.resolve({});
    count += 1;
    const answer = answers.shift() ?? { delivery_status: 'QUEUED' };
    return answer instanceof Error
      ? Promise.reject(answer)
      : Promise.resolve({ otp_id: `otp-${count}`, ...answer });
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function openRegistration() {
  render(<MerchantApp />);
  await settle();
  const form = formWith('Issue email OTP');
  fill(form, 'Email', 'new@example.test');
  fill(form, 'Password', 'test-only-value');
  fill(form, 'Business display name', 'New Store');
  return form;
}

describe('registration code', () => {
  it('sends a new code after the countdown and keeps the form', async () => {
    const form = await openRegistration();
    await press(form, 'Issue email OTP');
    expect(
      form.getByText(/If this email address can be used/),
    ).toBeInTheDocument();
    expect(form.queryByText(/Only the newest code/)).toBeNull();
    expect(form.getByLabelText('OTP code')).toHaveValue('');
    expect(form.getByLabelText('OTP code')).toHaveFocus();
    const waiting = form.getByRole('button', { name: 'Resend code in 60s' });
    expect(waiting).toBeDisabled();

    await pass(59);
    expect(
      form.getByRole('button', { name: 'Resend code in 1s' }),
    ).toBeDisabled();
    await pass(1);
    fill(form, 'OTP code', '111111');
    await press(form, 'Resend code');

    expect(sentTo('/auth/otp/issue')).toEqual([
      { destination: 'new@example.test', purpose: 'EMAIL_VERIFICATION' },
      { destination: 'new@example.test', purpose: 'EMAIL_VERIFICATION' },
    ]);
    expect(form.getByText(/Only the newest code/)).toBeInTheDocument();
    expect(form.getByLabelText('OTP code')).toHaveValue('');
    expect(form.getByLabelText('Email')).toHaveValue('new@example.test');
    expect(form.getByLabelText('Password')).toHaveValue('test-only-value');
    expect(form.getByLabelText('Business display name')).toHaveValue(
      'New Store',
    );
    expect(
      form.getByRole('button', { name: 'Resend code in 60s' }),
    ).toBeDisabled();

    fill(form, 'OTP code', '222222');
    await press(form, 'Verify OTP and register');
    expect(sentTo('/auth/otp/verify')).toEqual([
      { otp_id: 'otp-2', code: '222222' },
    ]);
    expect(sentTo('/merchant/register')[0]).toMatchObject({
      otp_id: 'otp-2',
      display_name: 'New Store',
    });
  });

  it('sends the new code to a corrected address', async () => {
    const form = await openRegistration();
    await press(form, 'Issue email OTP');
    await pass(60);
    fill(form, 'Email', 'right@example.test');
    await press(form, 'Resend code');
    expect(sentTo('/auth/otp/issue')[1]).toMatchObject({
      destination: 'right@example.test',
    });
    fill(form, 'Email', '');
    await pass(60);
    await press(form, 'Resend code');
    expect(sentTo('/auth/otp/issue')).toHaveLength(2);
  });

  it('explains a refused first request', async () => {
    answers = [limited()];
    const form = await openRegistration();
    await press(form, 'Issue email OTP');
    expect(form.getByRole('alert')).toHaveTextContent(
      /Too many requests.*No new code was sent/,
    );
    expect(form.getByRole('alert')).not.toHaveTextContent(/last code/);
    expect(form.queryByLabelText('OTP code')).toBeNull();
    await press(form, 'Issue email OTP');
    expect(form.getByLabelText('OTP code')).toBeInTheDocument();
  });

  it('keeps the previous code usable when a resend is refused', async () => {
    answers = [{ delivery_status: 'QUEUED' }, limited()];
    const form = await openRegistration();
    await press(form, 'Issue email OTP');
    await pass(60);
    fill(form, 'OTP code', '111111');
    await press(form, 'Resend code');
    expect(form.getByRole('alert')).toHaveTextContent(
      /last code you requested can still be used/,
    );
    expect(
      form.getByRole('button', { name: 'Resend code in 60s' }),
    ).toBeDisabled();
    expect(form.getByLabelText('OTP code')).toHaveValue('111111');
    await press(form, 'Verify OTP and register');
    expect(sentTo('/auth/otp/verify')).toEqual([
      { otp_id: 'otp-1', code: '111111' },
    ]);
  });

  it('can try again at once after a lost connection', async () => {
    answers = [{ delivery_status: 'QUEUED' }, new ApiError(0, {})];
    const form = await openRegistration();
    await press(form, 'Issue email OTP');
    await pass(60);
    await press(form, 'Resend code');
    expect(form.getByRole('alert')).toHaveTextContent(/could not confirm/);
    expect(form.getByRole('button', { name: 'Resend code' })).toBeEnabled();
  });

  it.each([
    ['AUTH_OTP_INVALID', 400, /6 digits from the newest email/],
    ['AUTH_OTP_EXPIRED', 400, /has expired/],
    ['AUTH_OTP_ATTEMPTS_EXHAUSTED', 400, /Too many wrong attempts/],
    ['AUTH_RATE_LIMITED', 429, /wait a while/],
  ])('explains %s next to the code', async (code, status, text) => {
    const form = await openRegistration();
    await press(form, 'Issue email OTP');
    fill(form, 'OTP code', '111111');
    api.request.mockRejectedValueOnce(new ApiError(status, { code }));
    await press(form, 'Verify OTP and register');
    expect(form.getByRole('alert')).toHaveTextContent(text);
    expect(sentTo('/merchant/register')).toHaveLength(0);
  });

  it('says so when no email can be sent', async () => {
    answers = [{ delivery_status: 'NOT_SENT' }];
    const form = await openRegistration();
    await press(form, 'Issue email OTP');
    expect(
      form.getByText(/Codes cannot be sent by email right now/),
    ).toBeInTheDocument();
    expect(form.queryByText(/If this email address/)).toBeNull();
  });

  it('fills in the code of a test system, also after a resend', async () => {
    answers = ['111111', '222222'].map((development_code) => ({
      delivery_status: 'NOT_SENT',
      development_code,
    }));
    const form = await openRegistration();
    await press(form, 'Issue email OTP');
    expect(form.getByLabelText('OTP code')).toHaveValue('111111');
    fill(form, 'OTP code', '999999');
    await pass(60);
    await press(form, 'Resend code');
    expect(form.getByLabelText('OTP code')).toHaveValue('222222');
  });
});

describe('password reset code', () => {
  it('sends a new code and keeps the new password', async () => {
    render(<MerchantApp />);
    await settle();
    const form = formWith('Issue reset OTP');
    fill(form, 'Login email', 'owner@example.test');
    await press(form, 'Issue reset OTP');
    fill(form, 'New password', 'test-only-value');
    await pass(60);
    await press(form, 'Resend code');
    expect(form.getByLabelText('New password')).toHaveValue('test-only-value');
    fill(form, 'OTP code', '222222');
    await press(form, 'Verify and reset password');
    expect(sentTo('/auth/password/reset')).toEqual([
      { otp_id: 'otp-2', new_password: 'test-only-value' },
    ]);
    expect(screen.getByText('Password reset completed.')).toBeInTheDocument();
    expect(form.queryByLabelText('OTP code')).toBeNull();
  });
});

it('shows the code step in Chinese for a Chinese browser', async () => {
  vi.stubGlobal('navigator', {
    userAgent: navigator.userAgent,
    languages: ['zh-CN', 'en'],
  });
  answers = [{ delivery_status: 'QUEUED' }, limited()];
  render(<MerchantApp />);
  await settle();
  const form = formWith('发送邮箱验证码');
  fill(form, 'Email', 'new@example.test');
  fill(form, 'Password', 'test-only-value');
  fill(form, 'Business display name', 'New Store');
  await press(form, '发送邮箱验证码');
  expect(
    form.getByText('如果这个邮箱可用，验证码已寄出，请检查收件箱和垃圾邮件。'),
  ).toBeInTheDocument();
  expect(form.getByLabelText('验证码')).toBeInTheDocument();
  expect(
    form.getByRole('button', { name: '60 秒后可重新发送' }),
  ).toBeDisabled();
  await pass(60);
  await press(form, '重新发送验证码');
  expect(form.getByRole('alert')).toHaveTextContent(/请求次数太多/);
});
