import { Logger, type OnApplicationShutdown } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { setImmediate, setTimeout as delay } from 'node:timers/promises';

export interface EmailCodeMessage {
  to: string;
  code: string;
  purpose: 'REGISTRATION' | 'PASSWORD_RESET';
  ttlSeconds: number;
  requestId?: string;
}

export interface EmailCodeSender {
  /** False when no provider is configured, so nothing is ever sent. */
  readonly enabled: boolean;
  /**
   * Hands the message over and returns at once. The caller never learns the
   * result: waiting for it would show whether an address has an account.
   */
  send(message: EmailCodeMessage): void;
}

export class DisabledEmailCodeSender implements EmailCodeSender {
  readonly enabled = false;
  send(): void {}
}

export interface ResendOptions {
  apiKey: string;
  from: string;
  endpoint?: string;
  timeoutMs?: number;
  retryDelayMs?: number;
}

const MAX_ATTEMPTS = 3;
/** A provider that asks for a longer pause is not tried again. */
const MAX_RETRY_WAIT_MS = 5_000;

interface AttemptResult {
  outcome: 'SENT' | 'RETRY' | 'REJECTED';
  /** Safe to log: a status and the provider's error name, never its message. */
  reason: string;
  retryAfterMs?: number;
}

export class ResendEmailCodeSender
  implements EmailCodeSender, OnApplicationShutdown
{
  readonly enabled = true;
  private readonly logger = new Logger('EmailCodeSender');
  private readonly pending = new Set<Promise<void>>();

  constructor(private readonly options: ResendOptions) {}

  send(message: EmailCodeMessage): void {
    const task = this.deliver(message)
      // The error itself is not logged: it may quote the key or the address.
      .catch(() => this.logger.error('Code email failed unexpectedly'))
      .finally(() => this.pending.delete(task));
    this.pending.add(task);
  }

  /** Resolves when every email handed over so far was sent or given up. */
  async settled(): Promise<void> {
    await Promise.all(this.pending);
  }

  async onApplicationShutdown(): Promise<void> {
    await this.settled();
  }

  private async deliver(message: EmailCodeMessage): Promise<void> {
    await setImmediate();
    const body = JSON.stringify({
      from: this.options.from,
      to: [message.to],
      ...composeCodeEmail(message),
    });
    // One key for all attempts: the provider sends the email at most once.
    const idempotencyKey = randomUUID();
    for (let attempt = 1; ; attempt += 1) {
      const result = await this.attempt(body, idempotencyKey);
      const details = {
        purpose: message.purpose,
        attempt,
        reason: result.reason,
        requestId: message.requestId,
      };
      if (result.outcome === 'SENT') {
        this.logger.log(details, 'Code email accepted by the provider');
        return;
      }
      const wait =
        result.retryAfterMs ??
        (this.options.retryDelayMs ?? 500) * 2 ** (attempt - 1);
      if (
        result.outcome === 'REJECTED' ||
        attempt >= MAX_ATTEMPTS ||
        wait > MAX_RETRY_WAIT_MS
      ) {
        this.logger.error(details, 'Code email was not sent');
        return;
      }
      this.logger.warn(details, 'Code email will be tried again');
      await delay(wait);
    }
  }

  private async attempt(
    body: string,
    idempotencyKey: string,
  ): Promise<AttemptResult> {
    try {
      const response = await fetch(
        this.options.endpoint ?? 'https://api.resend.com/emails',
        {
          method: 'POST',
          redirect: 'error',
          headers: {
            authorization: `Bearer ${this.options.apiKey}`,
            'content-type': 'application/json',
            'idempotency-key': idempotencyKey,
            'user-agent': 'transactional-email/1.0',
          },
          body,
          signal: AbortSignal.timeout(this.options.timeoutMs ?? 5_000),
        },
      );
      if (response.ok) {
        await response.body?.cancel();
        return { outcome: 'SENT', reason: String(response.status) };
      }
      const name = errorName(await response.text());
      const retry =
        response.status >= 500 ||
        name === 'concurrent_idempotent_requests' ||
        (response.status === 429 && !name.endsWith('_quota_exceeded'));
      const retryAfter = Number(response.headers.get('retry-after') ?? NaN);
      return {
        outcome: retry ? 'RETRY' : 'REJECTED',
        reason: `${response.status} ${name}`.trim(),
        ...(retryAfter >= 0 ? { retryAfterMs: retryAfter * 1000 } : {}),
      };
    } catch (error) {
      const timedOut = error instanceof Error && error.name === 'TimeoutError';
      return { outcome: 'RETRY', reason: timedOut ? 'TIMEOUT' : 'NETWORK' };
    }
  }
}

function errorName(body: string): string {
  try {
    const name = (JSON.parse(body) as { name?: unknown } | null)?.name;
    return typeof name === 'string' && /^[a-z_]{1,64}$/u.test(name) ? name : '';
  } catch {
    return '';
  }
}

export function composeCodeEmail(
  message: Pick<EmailCodeMessage, 'code' | 'purpose' | 'ttlSeconds'>,
): { subject: string; text: string } {
  const { code, purpose, ttlSeconds } = message;
  const inMinutes = ttlSeconds % 60 === 0;
  const amount = inMinutes ? ttlSeconds / 60 : ttlSeconds;
  const english = `${amount} ${inMinutes ? 'minute' : 'second'}${amount === 1 ? '' : 's'}`;
  const chinese = `${amount} ${inMinutes ? '分钟' : '秒'}`;
  const [zh, en] =
    purpose === 'REGISTRATION'
      ? ['注册', 'registration']
      : ['重设密码', 'password reset'];
  return {
    subject: `iPoint ${zh}验证码 / ${en} code`,
    text: [
      `您的 iPoint ${zh}验证码：${code}`,
      `${chinese}内有效。只能用在申请它的页面；如果无效，请在该页面重发。请勿告诉任何人。如果不是您本人操作，请忽略此邮件。`,
      '',
      `Your iPoint ${en} code: ${code}`,
      `Valid for ${english}. It works only on the page that requested it; if it is refused, request a new one there. Do not share it. If you did not request it, ignore this email.`,
    ].join('\n'),
  };
}
