import {
  ApiError,
  createIdempotencyKey,
  describeApiError,
  type MerchantCorrectionRequestDto,
} from '@ipoint/api-client';
import { Alert, Button, Card, FormField, Select, Textarea } from '@ipoint/ui';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { merchantTransactionApi } from './api/client';

/** Codes sent to the API with the wording the merchant sees. */
const refundReasons: Record<string, string> = {
  CUSTOMER_REQUEST: 'Customer asked for a refund',
  GOODS_RETURNED: 'Goods returned or service not provided',
  WRONG_AMOUNT: 'Wrong amount entered',
  WRONG_MEMBER: 'Wrong member scanned',
  DUPLICATE_SALE: 'Sale recorded twice',
  OTHER: 'Other reason',
};
const typeLabels = { REFUND: 'Full refund', REVERSAL: 'Reversal' };
const statusLabels = {
  REQUESTED: 'Waiting for review',
  REJECTED: 'Declined',
  EXECUTED: 'Completed',
};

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
    /** Newest first, including reversals from before D-094. */
    requests: MerchantCorrectionRequestDto[];
  }>();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<unknown>();
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const attempt = useRef<{ payload: string; key: string } | undefined>(
    undefined,
  );
  useEffect(() => {
    let active = true;
    setState(undefined);
    async function read() {
      const detail = await merchantTransactionApi.detail(number);
      if (!active) return;
      onStatus(detail.currentTransactionStatus ?? detail.status);
      const canManage = detail.canManageCorrections === true;
      const history = canManage
        ? await merchantTransactionApi.correctionRequests(number)
        : { canRequestRefund: false, items: [] };
      if (active)
        setState({
          eligible: history.canRequestRefund,
          canManage,
          requests: history.items,
        });
    }
    void read().catch((caught) => {
      if (active) setError(caught);
    });
    return () => {
      active = false;
    };
  }, [number, revision, onStatus]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current || !state?.eligible || !state.canManage) return;
    const form = new FormData(event.currentTarget);
    const reasonNote = String(form.get('reasonNote') ?? '').trim();
    if (!reason || (noteRequired && !reasonNote)) return;
    const body = { reasonCode: reason, ...(reasonNote && { reasonNote }) };
    // A retry keeps its key. Once the history shows another request, the same
    // wording is a new request and needs a new key.
    const payload = JSON.stringify([number, state.requests.length, body]);
    if (attempt.current?.payload !== payload)
      attempt.current = { payload, key: createIdempotencyKey() };
    busy.current = true;
    setPending(true);
    setError(undefined);
    try {
      await merchantTransactionApi.requestRefund(
        number,
        body,
        attempt.current.key,
      );
      attempt.current = undefined;
      setReason('');
      reload((r) => r + 1);
    } catch (caught) {
      setError(caught);
      // The sale changed elsewhere, so show its current requests.
      if (caught instanceof ApiError && caught.status === 409)
        reload((r) => r + 1);
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  const message = error ? describeRequestError(error) : null;
  const declinedBefore = state?.requests.some(
    (r) => r.requestType === 'REFUND',
  );
  const noteRequired = Boolean(declinedBefore) || reason === 'OTHER';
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
        <div key={r.requestType + r.requestedAt}>
          <h4>
            {typeLabels[r.requestType]} · {statusLabels[r.status]}
          </h4>
          <p>
            {refundReasons[r.reasonCode] ?? r.reasonCode}
            {r.reasonNote ? ' — ' + r.reasonNote : ''}
          </p>
          {r.status === 'REJECTED' && (
            <p>
              <strong>Why it was declined:</strong>{' '}
              {r.rejectionReason ?? 'No reason was recorded.'}
            </p>
          )}
          <p>
            Requested{' '}
            <time dateTime={r.requestedAt}>
              {new Date(r.requestedAt).toLocaleString()}
            </time>
          </p>
        </div>
      ))}
      {state?.canManage && !state.eligible && state.requests.length === 0 && (
        <p>This transaction is ineligible for a new request.</p>
      )}
      {state &&
        !state.eligible &&
        state.requests.some((r) => r.requestType === 'REVERSAL') && (
          <p>
            Reversals are no longer offered. This earlier request stays on
            record, and a refund cannot be requested for the same sale. Contact
            iPoint if you need help with it.
          </p>
        )}
      {state?.canManage && state.eligible && (
        <form onSubmit={submit}>
          <h4>
            {declinedBefore
              ? 'Request a full refund again'
              : 'Request a full refund'}
          </h4>
          <FormField label="Refund reason" htmlFor="correction-reason">
            <Select
              id="correction-reason"
              required
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            >
              <option value="">Choose a reason</option>
              {Object.entries(refundReasons).map(([code, label]) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField
            label={noteRequired ? 'Explanation' : 'Explanation (optional)'}
            htmlFor="correction-note"
          >
            <Textarea
              id="correction-note"
              name="reasonNote"
              maxLength={500}
              required={noteRequired}
            />
          </FormField>
          <p>
            This submits a refund request for the full transaction amount for
            review.
          </p>
          <Button type="submit" disabled={pending}>
            {pending ? 'Submitting…' : 'Submit refund request'}
          </Button>
        </form>
      )}
      <Button
        variant="secondary"
        disabled={pending}
        onClick={() => {
          setError(undefined);
          reload((r) => r + 1);
        }}
      >
        Refresh request status
      </Button>
    </Card>
  );
}

function describeRequestError(error: unknown) {
  const code = error instanceof ApiError ? error.body.code : undefined;
  if (
    code === 'TRANSACTION_REFUND_ALREADY_REQUESTED' ||
    code === 'TRANSACTION_CORRECTION_CONFLICT'
  )
    return {
      title: 'A request is already on record',
      detail:
        'No new request was made. Check the current requests for this sale below.',
    };
  if (code === 'TRANSACTION_REFUND_NOT_ALLOWED')
    return {
      title: 'This sale cannot be refunded',
      detail:
        'No new request was made. The sale may already be refunded. Contact iPoint if you need help.',
    };
  return describeApiError(error);
}
