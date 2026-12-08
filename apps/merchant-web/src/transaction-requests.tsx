import {
  ApiError,
  createIdempotencyKey,
  describeApiError,
} from '@ipoint/api-client';
import { Alert, Button, Card, FormField, Input, Textarea } from '@ipoint/ui';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, merchantTransactionApi } from './api/client';
type Kind = 'refund' | 'reversal';
interface Correction {
  requestType: 'REFUND' | 'REVERSAL';
  status: 'REQUESTED' | 'REJECTED' | 'EXECUTED';
  reasonCode: string;
  reasonNote: string | null;
  requestedAt: string;
}
const kinds: Kind[] = ['refund', 'reversal'];
export function TransactionRequests({
  number,
  onStatus,
}: {
  number: string;
  onStatus: (status: string) => void;
}) {
  const [revision, reload] = useState(0);
  const [state, setState] = useState<{
    eligible: boolean;
    canManage: boolean;
    requests: Correction[];
  }>();
  const [kind, setKind] = useState<Kind>('refund');
  const [error, setError] = useState<unknown>();
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const attempt = useRef<{ payload: string; key: string } | undefined>(
    undefined,
  );
  const path = '/merchant/transactions/' + encodeURIComponent(number);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setState(undefined);
    setError(undefined);
    async function read() {
      const detail = await merchantTransactionApi.detail(number);
      if (!active) return;
      const status = detail.currentTransactionStatus ?? detail.status;
      onStatus(status);
      const canManage = detail.canManageCorrections === true;
      const requests: Correction[] = [];
      if (canManage) {
        for (const type of kinds) {
          try {
            requests.push(
              (
                await api.get<Correction>(path + '/' + type + '-request', {
                  signal: controller.signal,
                })
              ).data,
            );
          } catch (caught) {
            if (
              !(
                caught instanceof ApiError &&
                caught.status === 404 &&
                caught.body.code === 'TRANSACTION_CORRECTION_NOT_FOUND'
              )
            )
              throw caught;
          }
        }
      }
      if (active)
        setState({
          eligible: status === 'CONFIRMED' && requests.length === 0,
          canManage,
          requests,
        });
    }
    void read().catch((caught) => {
      if (active) setError(caught);
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, [number, path, revision, onStatus]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current || !state?.eligible || !state.canManage) return;
    const form = new FormData(event.currentTarget);
    const reasonCode = String(form.get('reasonCode') ?? '').trim();
    const reasonNote = String(form.get('reasonNote') ?? '').trim();
    const body = { reasonCode, ...(reasonNote && { reasonNote }) };
    const payload = JSON.stringify([number, kind, body]);
    if (attempt.current?.payload !== payload)
      attempt.current = { payload, key: createIdempotencyKey() };
    busy.current = true;
    setPending(true);
    setError(undefined);
    try {
      await api.post<Correction>(path + '/' + kind + '-requests', body, {
        idempotencyKey: attempt.current.key,
      });
      attempt.current = undefined;
      reload((r) => r + 1);
    } catch (caught) {
      setError(caught);
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  const message = error ? describeApiError(error) : null;
  return (
    <Card>
      <h3>Transaction requests</h3>
      {message && (
        <Alert tone="error" title={message.title}>
          {message.detail}
        </Alert>
      )}
      {!state && !error && <p role="status">Loading requests…</p>}
      {state && !state.canManage && (
        <p>Only a merchant owner or admin can manage requests.</p>
      )}
      {state?.requests.map((r) => (
        <div key={r.requestType}>
          <h4>
            {r.requestType} · {r.status}
          </h4>
          <p>
            {r.reasonCode}
            {r.reasonNote ? ' — ' + r.reasonNote : ''}
          </p>
          <time>{new Date(r.requestedAt).toLocaleString()}</time>
        </div>
      ))}
      {state?.canManage && !state.eligible && state.requests.length === 0 && (
        <p>This transaction is ineligible for a new request.</p>
      )}
      {state?.canManage && state.eligible && (
        <form onSubmit={submit}>
          <FormField label="Request type" htmlFor="correction-kind">
            <select
              id="correction-kind"
              value={kind}
              onChange={(e) => setKind(e.target.value as Kind)}
            >
              <option value="refund">Full refund</option>
              <option value="reversal">Full reversal</option>
            </select>
          </FormField>
          <FormField label="Reason code" htmlFor="correction-reason">
            <Input
              id="correction-reason"
              name="reasonCode"
              required
              maxLength={64}
              pattern="[A-Z0-9]([A-Z0-9_]|-)*"
              title="Use uppercase letters, numbers, underscores or hyphens"
            />
          </FormField>
          <FormField label="Reason note (optional)" htmlFor="correction-note">
            <Textarea id="correction-note" name="reasonNote" maxLength={500} />
          </FormField>
          <p>
            This submits a request for the full transaction amount for review.
          </p>
          <Button type="submit" disabled={pending}>
            {pending ? 'Submitting…' : 'Submit ' + kind + ' request'}
          </Button>
        </form>
      )}
      <Button
        variant="secondary"
        disabled={pending}
        onClick={() => reload((r) => r + 1)}
      >
        Refresh request status
      </Button>
    </Card>
  );
}
