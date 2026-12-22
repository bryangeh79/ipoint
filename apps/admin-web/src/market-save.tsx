import {
  ApiError,
  createIdempotencyKey,
  type AdminMarketUpdateInput,
} from '@ipoint/api-client';
import { Alert, Button, Card, FormField, Input } from '@ipoint/ui';
import { useState } from 'react';
import { adminApi, adminMarketOpsApi } from './admin-api.js';
import { describeMarketWriteError } from './market-config-model.js';
import { stepUpMustRestart } from './step-up-error.js';

export interface MarketSaveRequest {
  input: AdminMarketUpdateInput;
  /** What is about to be saved, in plain words. */
  summary: string;
  /** Shown once the server has confirmed the save. */
  success: string;
}

interface MarketSaveMessage {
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
 * Saves a market change after a fresh authenticator check, which the server
 * requires for `market.manage`. One change keeps one Idempotency-Key until it
 * is confirmed, refused or cancelled, so a retry cannot apply it twice.
 */
export function useMarketSave(
  marketId: string | undefined,
  onSaved: () => void,
) {
  const [pending, setPending] = useState<
    (MarketSaveRequest & { key: string }) | null
  >(null);
  const [challenge, setChallenge] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<MarketSaveMessage | null>(null);

  async function verifyIdentity() {
    if (!marketId) return;
    setBusy(true);
    setMessage(null);
    try {
      const started = await adminApi.beginStepUp({
        action_class: 'market.manage',
        market_id: marketId,
      });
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

  function start(request: MarketSaveRequest) {
    setPending({ ...request, key: createIdempotencyKey() });
    void verifyIdentity();
  }

  function cancel() {
    setPending(null);
    setChallenge('');
    setMessage(null);
  }

  async function confirm(code: string) {
    if (!marketId || !pending || !challenge) return;
    setBusy(true);
    setMessage(null);
    let sent = false;
    try {
      const verified = await adminApi.verifyStepUp({
        challenge_id: challenge,
        code,
      });
      sent = true;
      await adminMarketOpsApi.updateMarket(
        marketId,
        pending.input,
        pending.key,
        verified.step_up_token,
      );
      setMessage({ tone: 'success', text: pending.success });
      setPending(null);
      onSaved();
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
        setMessage({ tone: 'error', text: describeMarketWriteError(error) });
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
    verifyIdentity,
    confirm,
    cancel,
  };
}

export function MarketSaveStatus({
  save,
}: {
  save: ReturnType<typeof useMarketSave>;
}) {
  const [code, setCode] = useState('');
  return (
    <>
      {save.message ? (
        <Alert
          tone={save.message.tone}
          title="Market configuration"
          role="status"
        >
          {save.message.text}
        </Alert>
      ) : null}
      {save.pending ? (
        <Card>
          <form
            aria-label="Verify and save"
            onSubmit={(event) => {
              event.preventDefault();
              void save.confirm(code);
              setCode('');
            }}
          >
            <h2 className="admin-reward-section">Verify and save</h2>
            <p>{save.pending.summary}</p>
            {save.challenge ? (
              <FormField
                label="Authentication code"
                hint="6 digits from your authenticator app."
                htmlFor="market-step-up-code"
              >
                <Input
                  id="market-step-up-code"
                  autoComplete="one-time-code"
                  inputMode="numeric"
                  maxLength={6}
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                />
              </FormField>
            ) : null}
            {save.challenge ? (
              <Button
                type="submit"
                disabled={save.busy || !/^\d{6}$/u.test(code)}
              >
                Confirm and save
              </Button>
            ) : (
              <Button
                type="button"
                disabled={save.busy}
                onClick={() => void save.verifyIdentity()}
              >
                Verify again
              </Button>
            )}{' '}
            <Button
              type="button"
              variant="secondary"
              disabled={save.busy}
              onClick={save.cancel}
            >
              Cancel
            </Button>
          </form>
        </Card>
      ) : null}
    </>
  );
}
