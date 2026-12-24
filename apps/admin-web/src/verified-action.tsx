import { ApiError, createIdempotencyKey } from '@ipoint/api-client';
import { Alert, Button, Card, FormField, Input } from '@ipoint/ui';
import { useId, useState } from 'react';
import { adminApi } from './admin-api.js';
import { stepUpMustRestart } from './step-up-error.js';

export interface VerifiedActionRequest {
  /** The permission being used, with the market or target it is used on. */
  check: { action_class: string; market_id?: string; target?: string };
  /** What is about to happen, in plain words. */
  summary: string;
  /** Shown once the server has confirmed the change. */
  success: string;
  run: (stepUpToken: string, idempotencyKey: string) => Promise<unknown>;
}

export interface Message {
  tone: 'success' | 'error';
  text: string;
}

const rateLimited = (error: unknown) =>
  error instanceof ApiError && error.status === 429;

/** The server refused this change, so sending it again cannot succeed. */
const refused = (error: unknown) =>
  error instanceof ApiError &&
  error.status >= 400 &&
  error.status < 500 &&
  ![401, 408, 429].includes(error.status) &&
  error.body.code !== 'MFA_STEP_UP_REQUIRED';

/**
 * Makes one sensitive change after a fresh authenticator check. One change
 * keeps one Idempotency-Key until it is confirmed, refused or cancelled, so a
 * retry cannot apply it twice.
 */
export function useVerifiedAction(
  describeError: (error: unknown) => string,
  onDone: () => void,
) {
  const [pending, setPending] = useState<
    (VerifiedActionRequest & { key: string }) | null
  >(null);
  const [challenge, setChallenge] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);

  async function begin(request: VerifiedActionRequest) {
    setBusy(true);
    setMessage(null);
    try {
      const started = await adminApi.beginStepUp(request.check);
      setChallenge(started.step_up_challenge_id);
    } catch (error: unknown) {
      setMessage({
        tone: 'error',
        text: rateLimited(error)
          ? 'Verification limit reached. Wait before trying again. Nothing was saved.'
          : 'Identity verification could not be started. Nothing was saved.',
      });
    } finally {
      setBusy(false);
    }
  }

  function start(request: VerifiedActionRequest) {
    setPending({ ...request, key: createIdempotencyKey() });
    void begin(request);
  }

  function cancel() {
    setPending(null);
    setChallenge('');
    setMessage(null);
  }

  async function confirm(code: string) {
    if (!pending || !challenge) return;
    setBusy(true);
    setMessage(null);
    let sent = false;
    try {
      const verified = await adminApi.verifyStepUp({
        challenge_id: challenge,
        code,
      });
      sent = true;
      await pending.run(verified.step_up_token, pending.key);
      setMessage({ tone: 'success', text: pending.success });
      setPending(null);
      onDone();
    } catch (error: unknown) {
      if (!sent) {
        setMessage({
          tone: 'error',
          text: rateLimited(error)
            ? 'Verification limit reached. Wait before trying again. Nothing was saved.'
            : stepUpMustRestart(error)
              ? 'Your sign-in was renewed during this check. Verify again. Nothing was saved.'
              : error instanceof ApiError && error.status === 401
                ? 'The code was not accepted. Verify again. Nothing was saved.'
                : 'Verification did not complete. Verify again. Nothing was saved.',
        });
      } else if (refused(error)) {
        setMessage({ tone: 'error', text: describeError(error) });
        setPending(null);
      } else {
        setMessage({
          tone: 'error',
          text: 'The save is not confirmed. Verify again to retry the same change.',
        });
      }
    } finally {
      setBusy(false);
      setChallenge('');
    }
  }

  return {
    pending,
    challenge,
    busy,
    message,
    start,
    verifyIdentity: () => (pending ? begin(pending) : Promise.resolve()),
    confirm,
    cancel,
  };
}

export type VerifiedAction = ReturnType<typeof useVerifiedAction>;

export function VerifiedActionStatus({
  action,
  title,
}: {
  action: Omit<VerifiedAction, 'start'>;
  title: string;
}) {
  const [code, setCode] = useState('');
  const field = useId();
  return (
    <>
      {action.message ? (
        <Alert tone={action.message.tone} title={title} role="status">
          {action.message.text}
        </Alert>
      ) : null}
      {action.pending ? (
        <Card>
          <form
            aria-label="Verify and save"
            onSubmit={(event) => {
              event.preventDefault();
              void action.confirm(code);
              setCode('');
            }}
          >
            <h2 className="admin-reward-section">Verify and save</h2>
            <p>{action.pending.summary}</p>
            {action.challenge ? (
              <FormField
                label="Authentication code"
                hint="6 digits from your authenticator app."
                htmlFor={field}
              >
                <Input
                  id={field}
                  autoComplete="one-time-code"
                  inputMode="numeric"
                  maxLength={6}
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                />
              </FormField>
            ) : null}
            {action.challenge ? (
              <Button
                type="submit"
                disabled={action.busy || !/^\d{6}$/u.test(code)}
              >
                Confirm and save
              </Button>
            ) : (
              <Button
                type="button"
                disabled={action.busy}
                onClick={() => void action.verifyIdentity()}
              >
                Verify again
              </Button>
            )}{' '}
            <Button
              type="button"
              variant="secondary"
              disabled={action.busy}
              onClick={action.cancel}
            >
              Cancel
            </Button>
          </form>
        </Card>
      ) : null}
    </>
  );
}
