import {
  ApiError,
  type AdminPendingSaleRefundDto,
  type AdminPendingSaleRefundPageDto,
} from '@ipoint/api-client';
import { Alert, Button, Card, FormField, Input, PageHeader } from '@ipoint/ui';
import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { adminApi, adminSaleRefundApi } from './admin-api.js';
import { useAdminSession } from './admin-session.js';
import {
  canPerformSensitiveAdminWrite,
  useAdminWriteEnvironment,
} from './pwa-policy.js';
import {
  refundBlockedReason,
  refundReasonLabel,
  refundReference,
  refundRefusal,
  type RefundDecisionChoice,
  type RefundDecisionStatus,
} from './sale-refunds-model.js';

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
  const [page, setPage] = useState<AdminPendingSaleRefundPageDto | null>(null);
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [more, setMore] = useState<'idle' | 'loading' | 'failed'>('idle');
  const [selected, setSelected] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  // Changes on every reload, so a late answer cannot mix two lists.
  const load = useRef(0);
  // D-046: refunds are decided on a desktop only; other devices are read-only.
  const canDecide = canPerformSensitiveAdminWrite(useAdminWriteEnvironment());

  useEffect(() => {
    const current = ++load.current;
    setPage(null);
    setError(false);
    setMore('idle');
    adminSaleRefundApi.pending(marketId).then(
      (first) => {
        if (current === load.current) setPage(first);
      },
      () => {
        if (current === load.current) setError(true);
      },
    );
    return () => {
      load.current += 1;
    };
  }, [marketId, refresh]);

  async function showMore() {
    if (!page?.nextCursor) return;
    const current = load.current;
    setMore('loading');
    try {
      const next = await adminSaleRefundApi.pending(marketId, page.nextCursor);
      if (current !== load.current) return;
      setPage({
        items: [...page.items, ...next.items],
        nextCursor: next.nextCursor,
      });
      setMore('idle');
    } catch {
      if (current === load.current) setMore('failed');
    }
  }

  return (
    <section>
      <PageHeader
        title="Sale refund approvals"
        description={
          marketName +
          ' · Full refunds requested on merchant receipts. Oldest pending requests appear first.'
        }
      />
      <div className="admin-market-cards">
        {notice && <p role="status">{notice}</p>}
        {canDecide ? null : (
          <Alert title="View only">
            Refunds can be approved or declined only in a desktop browser that
            is online.
          </Alert>
        )}
        <div>
          <Button
            onClick={() => {
              setSelected(null);
              setRefresh((v) => v + 1);
            }}
          >
            Refresh pending requests
          </Button>
        </div>
        {error ? (
          <p role="alert">Pending requests could not be loaded.</p>
        ) : page === null ? (
          <p role="status">Loading requests…</p>
        ) : !page.items.length ? (
          <p>No pending sale refunds.</p>
        ) : (
          <>
            {page.nextCursor ? (
              <Alert tone="warning" title="More requests are waiting">
                Showing the {page.items.length} oldest. Use Show more requests
                at the end of the list for the rest.
              </Alert>
            ) : null}
            {page.items.map((row) => (
              <Card key={row.id}>
                <RefundRequest row={row} />
                {selected === row.id ? (
                  <RefundDecision
                    row={row}
                    marketId={marketId}
                    marketName={marketName}
                    canDecide={canDecide}
                    onDone={(status) => {
                      setNotice(
                        'Receipt #' +
                          row.transactionNumber +
                          ' · request ' +
                          refundReference(row.id) +
                          (status === 'EXECUTED'
                            ? ' · Refund completed.'
                            : ' · Refund declined.'),
                      );
                      setSelected(null);
                      setRefresh((v) => v + 1);
                    }}
                  />
                ) : canDecide ? (
                  <Button
                    onClick={() => {
                      setSelected(row.id);
                      setNotice('');
                    }}
                  >
                    Review receipt #{row.transactionNumber}
                  </Button>
                ) : null}
              </Card>
            ))}
            {more === 'failed' ? (
              <p role="alert">More requests could not be loaded. Try again.</p>
            ) : null}
            {page.nextCursor ? (
              <div>
                <Button
                  variant="secondary"
                  disabled={more === 'loading'}
                  onClick={() => void showMore()}
                >
                  Show more requests
                </Button>
              </div>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}

function RefundRequest({ row }: { row: AdminPendingSaleRefundDto }) {
  const blocked = refundBlockedReason(row.blockedBy);
  return (
    <>
      <h3>Receipt #{row.transactionNumber}</h3>
      <p>
        {row.merchantName} · {row.branchName}
      </p>
      <p>
        {row.currency} {row.amount} · Original merchant debit {row.mcp} MCP
      </p>
      <p>
        Request {refundReference(row.id)} ·{' '}
        <time dateTime={row.requestedAt}>
          {new Date(row.requestedAt).toLocaleString()}
        </time>
      </p>
      <p>Request reason: {refundReasonLabel(row.reason)}</p>
      <p className="admin-refund-note">
        Merchant note: {row.reasonNote || 'None'}
      </p>
      {blocked ? (
        <Alert tone="warning" title="This refund cannot be approved now">
          {blocked} The request stays here until it is handled manually. Refresh
          to check again.
        </Alert>
      ) : null}
    </>
  );
}

function RefundDecision({
  row,
  marketId,
  marketName,
  canDecide,
  onDone,
}: {
  row: AdminPendingSaleRefundDto;
  marketId: string;
  marketName: string;
  canDecide: boolean;
  onDone: (status: RefundDecisionStatus) => void;
}) {
  const [reason, setReason] = useState(''),
    [code, setCode] = useState(''),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState('');
  const [decision, setDecision] = useState<RefundDecisionChoice | null>(null);
  const [challenge, setChallenge] = useState('');
  // Kept while the outcome is unknown, so a retry cannot decide twice.
  const [key, setKey] = useState(() => crypto.randomUUID());
  async function start(choice: RefundDecisionChoice) {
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
    if (!decision || !challenge || !canDecide) return;
    setBusy(true);
    setMessage('');
    let decisionSent = false;
    try {
      const verified = await adminApi.verifyStepUp({
        challenge_id: challenge,
        code,
      });
      decisionSent = true;
      const response = await adminSaleRefundApi.decide(
        marketId,
        row.id,
        decision,
        reason.trim(),
        { stepUpToken: verified.step_up_token, idempotencyKey: key },
      );
      if (
        response.status !== (decision === 'approve' ? 'EXECUTED' : 'REJECTED')
      )
        throw new Error('Unconfirmed refund decision');
      onDone(response.status);
    } catch (error) {
      const refusal = refundRefusal(error);
      if (!decisionSent) {
        setMessage(
          error instanceof ApiError && error.status === 429
            ? 'Verification limit reached. Wait before retrying. This attempt did not send a decision.'
            : 'Verification did not complete. Verify again to send this decision.',
        );
      } else if (refusal) {
        // Nothing was decided, so either decision may be made next.
        setMessage(refusal);
        setDecision(null);
        setKey(crypto.randomUUID());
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
      <FormField
        label="Decision reason"
        hint="If you decline, the merchant sees this reason."
        htmlFor={'reason-' + row.id}
      >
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
            disabled={busy || !canDecide || !/^\d{6}$/.test(code)}
            onClick={() => void confirm()}
          >
            {decision === 'approve'
              ? 'Confirm refund approval'
              : 'Confirm refund rejection'}
          </Button>
        </>
      ) : (
        <div className="admin-refund-actions">
          {(['approve', 'reject'] as const)
            .filter((d) => !decision || d === decision)
            .map((d) => (
              <Button
                key={d}
                disabled={
                  busy ||
                  !canDecide ||
                  !reason.trim() ||
                  (d === 'approve' && row.blockedBy !== null)
                }
                onClick={() => void start(d)}
              >
                {d === 'approve' ? 'Approve full refund' : 'Reject refund'}
              </Button>
            ))}
        </div>
      )}
      {message && <p role="alert">{message}</p>}
    </div>
  );
}
