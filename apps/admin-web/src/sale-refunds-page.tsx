import { useEffect, useState } from 'react';
import { ApiError } from '@ipoint/api-client';
import { useParams } from 'react-router-dom';
import { Button, Card, FormField, Input, PageHeader } from '@ipoint/ui';
import { adminApi, operationsApi } from './admin-api.js';
import { useAdminSession } from './admin-session.js';

interface PendingRefund {
  id: string;
  transactionNumber: string;
  amount: string;
  currency: string;
  mcp: string;
  reason: string;
  requestedAt: string;
}
type Decision = 'approve' | 'reject';
type DecisionResult = 'EXECUTED' | 'REJECTED';

export function SaleRefundsPage() {
  const { marketId } = useParams();
  const market = useAdminSession().bootstrap?.currentMarket;
  return market && market.id === marketId ? (
    <RefundQueue
      key={market.id}
      marketId={market.id}
      marketName={market.name}
    />
  ) : null;
}

function RefundQueue({
  marketId,
  marketName,
}: {
  marketId: string;
  marketName: string;
}) {
  const base = '/admin/sale-refunds/markets/' + encodeURIComponent(marketId);
  const [rows, setRows] = useState<PendingRefund[] | null>(null);
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    const ac = new AbortController();
    setRows(null);
    setError(false);
    void operationsApi
      .get<PendingRefund[]>(base + '/pending', { signal: ac.signal })
      .then(
        (r) => {
          if (!ac.signal.aborted) setRows(r.data);
        },
        () => {
          if (!ac.signal.aborted) setError(true);
        },
      );
    return () => ac.abort();
  }, [base, refresh]);
  return (
    <section>
      <PageHeader
        title="Sale refund approvals"
        description={
          marketName +
          ' · Full refunds requested on merchant receipts. Oldest pending requests appear first.'
        }
      />
      {notice && <p role="status">{notice}</p>}
      <Button
        onClick={() => {
          setSelected(null);
          setRefresh((v) => v + 1);
        }}
      >
        Refresh pending requests
      </Button>
      {error ? (
        <p role="alert">Pending requests could not be loaded.</p>
      ) : rows === null ? (
        <p role="status">Loading requests…</p>
      ) : !rows.length ? (
        <p>No pending sale refunds.</p>
      ) : (
        rows.map((row) => (
          <Card key={row.id}>
            <h3>Receipt #{row.transactionNumber}</h3>
            <p>
              {row.currency} {row.amount} · Original merchant debit {row.mcp}{' '}
              MCP
            </p>
            <p>
              Request reason: {row.reason} ·{' '}
              {new Date(row.requestedAt).toLocaleString()}
            </p>
            {selected === row.id ? (
              <RefundDecision
                row={row}
                base={base}
                marketId={marketId}
                marketName={marketName}
                onDone={(status) => {
                  setNotice(
                    'Receipt #' +
                      row.transactionNumber +
                      (status === 'EXECUTED'
                        ? ' · Refund completed.'
                        : ' · Refund declined.'),
                  );
                  setSelected(null);
                  setRefresh((v) => v + 1);
                }}
              />
            ) : (
              <Button
                onClick={() => {
                  setSelected(row.id);
                  setNotice('');
                }}
              >
                Review receipt #{row.transactionNumber}
              </Button>
            )}
          </Card>
        ))
      )}
    </section>
  );
}

function RefundDecision({
  row,
  base,
  marketId,
  marketName,
  onDone,
}: {
  row: PendingRefund;
  base: string;
  marketId: string;
  marketName: string;
  onDone: (status: DecisionResult) => void;
}) {
  const [reason, setReason] = useState(''),
    [code, setCode] = useState(''),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState('');
  const [decision, setDecision] = useState<Decision | null>(null);
  const [challenge, setChallenge] = useState('');
  const [key] = useState(() => crypto.randomUUID());
  async function start(choice: Decision) {
    setDecision(choice);
    setBusy(true);
    setMessage('');
    try {
      const c = await adminApi.beginStepUp({
        action_class: 'transaction.refund.review',
        market_id: marketId,
        target: row.id + ':' + choice,
      });
      setChallenge(c.step_up_challenge_id);
    } catch (error) {
      setMessage(
        error instanceof ApiError && error.status === 429
          ? 'Verification limit reached. Wait before starting verification again.'
          : 'Identity verification could not be started.',
      );
    } finally {
      setBusy(false);
    }
  }
  async function confirm() {
    if (!decision || !challenge) return;
    setBusy(true);
    setMessage('');
    let decisionSent = false;
    try {
      const verified = await adminApi.verifyStepUp({
        challenge_id: challenge,
        code,
      });
      decisionSent = true;
      const response = await operationsApi.post<{ status: DecisionResult }>(
        base + '/' + row.id + '/' + decision,
        { reason: reason.trim() },
        {
          headers: {
            'x-step-up-token': verified.step_up_token,
            'idempotency-key': key,
          },
        },
      );
      if (
        response.data.status !==
        (decision === 'approve' ? 'EXECUTED' : 'REJECTED')
      )
        throw new Error('Unconfirmed refund decision');
      onDone(response.data.status);
    } catch (error) {
      if (!decisionSent) {
        setMessage(
          error instanceof ApiError && error.status === 429
            ? 'Verification limit reached. Wait before retrying. This attempt did not send a decision.'
            : 'Verification did not complete. Verify again to send this decision.',
        );
      } else if (
        error instanceof ApiError &&
        error.body.code === 'TRANSACTION_CORRECTION_EXECUTION_FAILED'
      ) {
        setMessage(
          'Refund was not executed. Review the request before retrying.',
        );
      } else {
        setMessage(
          'Decision unconfirmed. Refresh the queue or verify again to retry the same decision.',
        );
      }
    } finally {
      setBusy(false);
      setCode('');
      setChallenge('');
    }
  }
  return (
    <div>
      <p>
        {marketName} · Approval immediately restores {row.mcp} MCP and reverses
        the linked points and applicable commission. Rejection keeps the
        purchase in force. The Finance Approver verifies the decision with MFA
        and cannot be the merchant requester.
      </p>
      <FormField label="Decision reason" htmlFor={'reason-' + row.id}>
        <Input
          id={'reason-' + row.id}
          maxLength={500}
          value={reason}
          disabled={busy || !!decision}
          onChange={(e) => setReason(e.target.value)}
        />
      </FormField>
      {challenge ? (
        <>
          <FormField label="Authentication code" htmlFor="sale-refund-code">
            <Input
              id="sale-refund-code"
              autoComplete="one-time-code"
              inputMode="numeric"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </FormField>
          <Button
            disabled={busy || !/^\d{6}$/.test(code)}
            onClick={() => void confirm()}
          >
            {decision === 'approve'
              ? 'Confirm refund approval'
              : 'Confirm refund rejection'}
          </Button>
        </>
      ) : (
        <>
          {(['approve', 'reject'] as const)
            .filter((d) => !decision || d === decision)
            .map((d) => (
              <Button
                key={d}
                disabled={busy || !reason.trim()}
                onClick={() => void start(d)}
              >
                {d === 'approve' ? 'Approve full refund' : 'Reject refund'}
              </Button>
            ))}
        </>
      )}
      {message && <p role="alert">{message}</p>}
    </div>
  );
}
