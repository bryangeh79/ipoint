import { ApiError, describeApiError } from '@ipoint/api-client';
import { Alert, Button, FormField, Input } from '@ipoint/ui';
import { useEffect, useId, useRef, useState } from 'react';

import { api } from './api/client';

/** The server gives no waiting time, so the page uses the member app's. */
const RESEND_SECONDS = 60;

const english = {
  issueRegistration: 'Issue email OTP',
  submitRegistration: 'Verify OTP and register',
  issueReset: 'Issue reset OTP',
  submitReset: 'Verify and reset password',
  code: 'OTP code',
  sixDigits: 'Enter the 6-digit code',
  resend: 'Resend code',
  sending: 'Sending code',
  wait: (seconds: number) => `Resend code in ${seconds}s`,
  queuedTitle: 'Check your email',
  queued:
    'If this email address can be used, a code has been sent. Check your inbox and your spam folder.',
  notSentTitle: 'No email was sent',
  notSent: 'Codes cannot be sent by email right now. Please try again later.',
  filledIn: 'This test system does not send email, so the code is filled in.',
  newestOnly:
    'Every request creates a different code. Only the newest code works here; earlier codes no longer do.',
  limitedTitle: 'Too many requests',
  limited: 'No new code was sent. Please wait a while before you try again.',
  previousStillWorks:
    'The last code you requested can still be used until it expires.',
  failedTitle: 'Code not confirmed',
  failed:
    'We could not confirm that a code was sent. Check your connection and try again.',
  wrongTitle: 'The code does not work',
  wrong:
    'Enter the 6 digits from the newest email, sent to the address in this form. Earlier codes no longer work here.',
  expired: 'This code has expired. Request a new one.',
  exhausted: 'Too many wrong attempts. Request a new code.',
  submitLimited: 'Please wait a while before you try again.',
};
const chinese: typeof english = {
  issueRegistration: '发送邮箱验证码',
  submitRegistration: '验证并注册',
  issueReset: '发送重设密码验证码',
  submitReset: '验证并重设密码',
  code: '验证码',
  sixDigits: '请输入 6 位数字的验证码',
  resend: '重新发送验证码',
  sending: '正在发送验证码',
  wait: (seconds) => `${seconds} 秒后可重新发送`,
  queuedTitle: '请检查邮箱',
  queued: '如果这个邮箱可用，验证码已寄出，请检查收件箱和垃圾邮件。',
  notSentTitle: '没有寄出邮件',
  notSent: '目前无法用邮件寄出验证码，请稍后再试。',
  filledIn: '这个测试系统不会寄邮件，验证码已自动填好。',
  newestOnly:
    '每次发送都是不同的验证码。这里只能使用最新的一个，之前的已不能使用。',
  limitedTitle: '请求次数太多',
  limited: '没有寄出新的验证码，请过一段时间再试。',
  previousStillWorks: '您上次获取的验证码在过期前仍可使用。',
  failedTitle: '无法确认验证码是否寄出',
  failed: '无法确认验证码是否已寄出，请检查网络后再试。',
  wrongTitle: '验证码不能使用',
  wrong:
    '请输入最新一封邮件里的 6 位数字，邮件会寄到这张表格填写的邮箱。之前的验证码在这里已不能使用。',
  expired: '验证码已过期，请重新发送。',
  exhausted: '输错次数太多，请重新发送验证码。',
  submitLimited: '请过一段时间再试。',
};

/** Same choice as the member app: the first of the browser's languages. */
export function codeTexts() {
  const first = (navigator.languages ?? [navigator.language])
    .map((language) => language.split('-')[0])
    .find((language) => language === 'zh' || language === 'en');
  return first === 'zh' ? chinese : english;
}

interface Message {
  tone: 'info' | 'warning' | 'error';
  title: string;
  lines: string[];
}
interface IssuedCode {
  id: string;
  code: string;
}

export function useVerificationCode(
  purpose: 'EMAIL_VERIFICATION' | 'PASSWORD_RESET',
) {
  const texts = codeTexts();
  const [issued, setIssued] = useState<IssuedCode>();
  const [message, setMessage] = useState<Message>();
  const [sending, setSending] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const waitUntil = useRef(0);
  const busy = useRef(false);

  const waiting = seconds > 0;
  useEffect(() => {
    if (!waiting) return;
    // Counted from the clock: timers slow down while the tab is hidden.
    const timer = setInterval(
      () =>
        setSeconds(
          Math.max(0, Math.ceil((waitUntil.current - Date.now()) / 1000)),
        ),
      1000,
    );
    return () => clearInterval(timer);
  }, [waiting]);
  const startWaiting = () => {
    waitUntil.current = Date.now() + RESEND_SECONDS * 1000;
    setSeconds(RESEND_SECONDS);
  };

  /** Requests a code; a failure keeps the previous one usable. */
  const send = async (email: string) => {
    if (busy.current) return;
    busy.current = true;
    setSending(true);
    setMessage(undefined);
    try {
      const response = await api.request<{
        otp_id: string;
        delivery_status?: string;
        development_code?: string;
      }>('/auth/otp/issue', {
        method: 'POST',
        anonymous: true,
        body: { destination: email, purpose },
      });
      const code = response.development_code ?? '';
      const notSent = response.delivery_status === 'NOT_SENT';
      setMessage({
        tone: notSent && !code ? 'warning' : 'info',
        title: notSent ? texts.notSentTitle : texts.queuedTitle,
        lines: [
          notSent ? (code ? texts.filledIn : texts.notSent) : texts.queued,
          ...(issued ? [texts.newestOnly] : []),
        ],
      });
      setIssued({ id: response.otp_id, code });
      startWaiting();
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 429) {
        if (issued) startWaiting();
        setMessage({
          tone: 'error',
          title: texts.limitedTitle,
          lines: [texts.limited, ...(issued ? [texts.previousStillWorks] : [])],
        });
      } else if (caught instanceof ApiError && caught.status === 400) {
        const described = describeApiError(caught);
        setMessage({
          tone: 'error',
          title: described.title,
          lines: [described.detail],
        });
      } else {
        setMessage({
          tone: 'error',
          title: texts.failedTitle,
          lines: [texts.failed],
        });
      }
    } finally {
      busy.current = false;
      setSending(false);
    }
  };

  /** Runs the step that uses the code; no new code is requested meanwhile. */
  const submit = async (operation: (code: IssuedCode) => Promise<void>) => {
    if (busy.current || !issued) return;
    busy.current = true;
    setSubmitting(true);
    setMessage(undefined);
    try {
      await operation(issued);
    } catch (caught) {
      const problem = codeProblem(caught);
      if (!problem) throw caught;
      setMessage(problem);
    } finally {
      busy.current = false;
      setSubmitting(false);
    }
  };

  const clear = () => {
    setIssued(undefined);
    setMessage(undefined);
    setSeconds(0);
  };

  return { issued, message, sending, submitting, seconds, send, submit, clear };
}

function codeProblem(error: unknown): Message | undefined {
  if (!(error instanceof ApiError)) return undefined;
  const texts = codeTexts();
  if (error.status === 429)
    return {
      tone: 'error',
      title: texts.limitedTitle,
      lines: [texts.submitLimited],
    };
  const line = {
    AUTH_OTP_INVALID: texts.wrong,
    AUTH_OTP_EXPIRED: texts.expired,
    AUTH_OTP_ATTEMPTS_EXHAUSTED: texts.exhausted,
  }[error.body.code ?? ''];
  return line
    ? { tone: 'error', title: texts.wrongTitle, lines: [line] }
    : undefined;
}

/** Placed inside the form, next to its button, so phones show the answer. */
export function VerificationCodeField({
  state,
  onResend,
}: {
  state: ReturnType<typeof useVerificationCode>;
  onResend: () => void;
}) {
  const id = useId();
  const texts = codeTexts();
  const { issued, message, sending, submitting, seconds } = state;
  const issuedId = issued?.id;
  // Only for a new code: reopening the form starts at the top again.
  const shownId = useRef(issuedId);
  useEffect(() => {
    if (issuedId && issuedId !== shownId.current)
      document.getElementById(id)?.focus();
    shownId.current = issuedId;
  }, [id, issuedId]);
  // The button that was pressed can be below the screen on a phone.
  const step = useRef<HTMLDivElement>(null);
  const shownMessage = useRef(message);
  useEffect(() => {
    if (message && message !== shownMessage.current)
      step.current?.scrollIntoView?.({ block: 'nearest' });
    shownMessage.current = message;
  }, [message]);
  return (
    <div
      ref={step}
      className="merchant-code-step"
      lang={texts === chinese ? 'zh' : undefined}
    >
      {message ? (
        <Alert tone={message.tone} title={message.title}>
          {message.lines.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </Alert>
      ) : null}
      {issued ? (
        <FormField label={texts.code} htmlFor={id}>
          <Input
            // A new code empties the field.
            key={issued.id}
            id={id}
            name="otpCode"
            defaultValue={issued.code}
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\s*[0-9]{6}\s*"
            title={texts.sixDigits}
            required
          />
        </FormField>
      ) : null}
      {issued ? (
        <Button
          variant="secondary"
          loading={sending}
          loadingLabel={texts.sending}
          disabled={submitting || seconds > 0}
          onClick={(event) => {
            const email = event.currentTarget.form?.elements.namedItem('email');
            if (!(email instanceof HTMLInputElement) || !email.reportValidity())
              return;
            onResend();
            void state.send(email.value.trim());
          }}
        >
          {seconds > 0 ? texts.wait(seconds) : texts.resend}
        </Button>
      ) : null}
    </div>
  );
}
