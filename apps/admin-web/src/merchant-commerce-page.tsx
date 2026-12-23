import {
  describeApiError,
  type CommerceEvidenceDto,
  type McpBankTopupDto,
  type MerchantStorefrontItemDto,
} from '@ipoint/api-client';
import {
  Alert,
  Button,
  Card,
  FormField,
  Input,
  PageHeader,
  Textarea,
} from '@ipoint/ui';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { useParams } from 'react-router-dom';
import { adminApi, operationsApi } from './admin-api.js';
import { useAdminSession } from './admin-session.js';
import {
  canPerformSensitiveAdminWrite,
  useAdminWriteEnvironment,
} from './pwa-policy.js';
import { stepUpMustRestart } from './step-up-error.js';
import { StoreDetailsReview } from './store-details.js';

function useReviewQueue<T>(path: string) {
  const [items, setItems] = useState<T[]>();
  const [message, setMessage] = useState<{
    tone: 'error' | 'success';
    text: string;
  }>();
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [page, setPage] = useState(0);
  function refresh() {
    setRevision((value) => value + 1);
  }
  useEffect(() => {
    let active = true;
    void operationsApi
      .get<T[]>(`${path}?offset=${page * 100}`)
      .then(({ data }) => {
        if (active) setItems(data);
      })
      .catch((error: unknown) => {
        if (active)
          setMessage({ tone: 'error', text: describeApiError(error).detail });
      });
    return () => {
      active = false;
    };
  }, [path, page, revision]);
  async function run(operation: () => Promise<void>, success?: string) {
    if (busy) return;
    setBusy(true);
    setMessage(undefined);
    try {
      await operation();
      if (success) {
        setMessage({ tone: 'success', text: success });
        refresh();
      }
    } catch (error) {
      setMessage({ tone: 'error', text: describeApiError(error).detail });
    } finally {
      setBusy(false);
    }
  }
  const pages = (
    <nav aria-label="Review pages" className="commerce-queue-actions">
      <Button
        size="sm"
        variant="secondary"
        disabled={!page || busy}
        onClick={() => setPage((value) => value - 1)}
      >
        Previous page
      </Button>
      <span>Page {page + 1}</span>
      <Button
        size="sm"
        variant="secondary"
        disabled={items?.length !== 100 || busy}
        onClick={() => setPage((value) => value + 1)}
      >
        Next page
      </Button>
    </nav>
  );
  return { items, message, busy, refresh, run, pages };
}

export function StorefrontReviewPage() {
  const { marketId } = useParams<{ marketId: string }>();
  return marketId ? (
    <StorefrontQueue key={marketId} marketId={marketId} />
  ) : null;
}

function StorefrontQueue({ marketId }: { marketId: string }) {
  const id = useId();
  const path = `/admin/markets/${marketId}/storefront`;
  const queue = useReviewQueue<MerchantStorefrontItemDto>(path);
  const writable = canPerformSensitiveAdminWrite(useAdminWriteEnvironment());
  const [refreshes, setRefreshes] = useState(0);
  const [selectedId, select] = useState('');
  const [image, setImage] = useState('');
  const [reason, setReason] = useState('');
  const current = queue.items?.find((item) => item.id === selectedId);

  function review(decision: 'PUBLISH' | 'REJECT' | 'UNPUBLISH') {
    if (!current || !writable) return;
    void queue.run(
      async () => {
        await operationsApi.post(`${path}/${current.id}/review`, {
          decision,
          reason: reason.trim() || undefined,
        });
        select('');
        setImage('');
        setReason('');
      },
      decision === 'PUBLISH'
        ? 'Published to the member store page.'
        : 'Review decision saved.',
    );
  }
  return (
    <section className="commerce-queue">
      <PageHeader
        title="Store content review"
        description="Review store details, images, products and store promotions before members see them."
        actions={
          <Button
            variant="secondary"
            onClick={() => {
              queue.refresh();
              setRefreshes((value) => value + 1);
            }}
          >
            Refresh
          </Button>
        }
      />
      <StoreDetailsReview marketId={marketId} refreshes={refreshes} />
      <h2>Store pages</h2>
      {queue.message ? (
        <Alert tone={queue.message.tone}>{queue.message.text}</Alert>
      ) : null}
      {queue.items?.length === 0 ? (
        <Card>No store content is waiting for review or published.</Card>
      ) : null}
      {!queue.items && !queue.message ? (
        <p role="status">Loading store content…</p>
      ) : null}
      {queue.items?.map((item) => (
        <Card key={item.id} className="commerce-queue-card">
          <h2>{item.title}</h2>
          <p>
            {item.branchName} ·{' '}
            {item.kind === 'AVATAR'
              ? 'Store logo'
              : item.kind === 'BANNER'
                ? 'Cover image'
                : item.kind === 'PRODUCT'
                  ? 'Product'
                  : 'Store promotion'}{' '}
            · {item.status === 'PENDING' ? 'Awaiting review' : 'Published'}
          </p>
          {item.description ? <p>{item.description}</p> : null}
          {item.referencePrice !== null ? (
            <p>Reference price {item.referencePrice}</p>
          ) : null}
          {item.expiresAt ? (
            <p>Ends {new Date(item.expiresAt).toLocaleString()}</p>
          ) : null}
          <Button
            size="sm"
            variant="secondary"
            disabled={queue.busy}
            onClick={() =>
              void queue.run(async () => {
                const { data } = await operationsApi.get<CommerceEvidenceDto>(
                  `${path}/${item.id}/image`,
                );
                setReason('');
                setImage(`data:${data.type};base64,${data.base64}`);
                select(item.id);
              })
            }
          >
            Inspect content
          </Button>
          {current?.id === item.id ? (
            <>
              <img
                className="commerce-queue-image"
                src={image}
                alt={item.title}
              />
              <FormField label="Review reason" htmlFor={id}>
                <Textarea
                  id={id}
                  value={reason}
                  maxLength={500}
                  onChange={(event) => setReason(event.target.value)}
                />
              </FormField>
              <div className="commerce-queue-actions">
                {item.status === 'PENDING' ? (
                  <>
                    <Button
                      disabled={queue.busy || !writable}
                      onClick={() => review('PUBLISH')}
                    >
                      Publish to members
                    </Button>
                    <Button
                      variant="secondary"
                      disabled={queue.busy || !writable || !reason.trim()}
                      onClick={() => review('REJECT')}
                    >
                      Reject
                    </Button>
                  </>
                ) : (
                  <Button
                    variant="secondary"
                    disabled={queue.busy || !writable || !reason.trim()}
                    onClick={() => review('UNPUBLISH')}
                  >
                    Unpublish
                  </Button>
                )}
              </div>
            </>
          ) : null}
        </Card>
      ))}
      {queue.pages}
    </section>
  );
}

export function BankTopupQueuePage() {
  const { marketId } = useParams<{ marketId: string }>();
  return marketId ? (
    <BankTopupQueue key={marketId} marketId={marketId} />
  ) : null;
}

function BankTopupQueue({ marketId }: { marketId: string }) {
  const id = useId();
  const path = `/admin/markets/${marketId}/mcp/bank-topups`;
  const queue = useReviewQueue<McpBankTopupDto>(path);
  const permissions = useAdminSession().bootstrap?.effectivePermissions ?? [];
  const writable = canPerformSensitiveAdminWrite(useAdminWriteEnvironment());
  const canVerify =
    writable && permissions.includes('merchant.mcp.topup.verify');
  const canDecide =
    writable && permissions.includes('merchant.mcp.topup.approve');
  const [selectedId, select] = useState('');
  const [reason, setReason] = useState('');
  const [challenge, setChallenge] = useState<{
    id: string;
    decision: 'APPROVE' | 'REQUEST_INFO' | 'REJECT';
    reason: string;
  }>();
  const current = queue.items?.find((item) => item.id === selectedId);

  function download(item: McpBankTopupDto) {
    void queue.run(async () => {
      const { data } = await operationsApi.get<CommerceEvidenceDto>(
        `${path}/${item.id}/receipt`,
      );
      const blob = Uint8Array.from(atob(data.base64), (character) =>
        character.charCodeAt(0),
      );
      const url = URL.createObjectURL(new Blob([blob], { type: data.type }));
      const link = document.createElement('a');
      const extensions: Record<string, string> = {
        'image/png': 'png',
        'image/jpeg': 'jpg',
        'image/webp': 'webp',
        'application/pdf': 'pdf',
      };
      link.href = url;
      link.download = `bank-receipt.${extensions[data.type] ?? 'bin'}`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  }

  function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!current || !canVerify) return;
    const data = Object.fromEntries(new FormData(event.currentTarget));
    void queue.run(async () => {
      await operationsApi.post(`${path}/${current.id}/verify`, {
        ...data,
        reason: reason.trim(),
      });
      select('');
      setReason('');
    }, 'Bank transfer verified. A separate finance approver must approve the credit.');
  }

  function startDecision(decision: 'APPROVE' | 'REQUEST_INFO' | 'REJECT') {
    if (!current || !canDecide || !reason.trim()) return;
    void queue.run(async () => {
      const grant = await adminApi.beginStepUp({
        action_class: 'merchant.mcp.topup.approve',
        market_id: marketId,
        target: current.id,
      });
      setChallenge({
        id: grant.step_up_challenge_id,
        decision,
        reason: reason.trim(),
      });
    });
  }

  function finishDecision(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!current || !challenge || !canDecide) return;
    const code = String(new FormData(event.currentTarget).get('code') ?? '');
    void queue.run(
      async () => {
        const grant = await adminApi
          .verifyStepUp({ challenge_id: challenge.id, code })
          .catch((error: unknown) => {
            if (stepUpMustRestart(error)) setChallenge(undefined);
            throw error;
          });
        setChallenge(undefined);
        await operationsApi.post(
          `${path}/${current.id}/decision`,
          { decision: challenge.decision, reason: challenge.reason },
          { headers: { 'x-step-up-token': grant.step_up_token } },
        );
        select('');
        setReason('');
      },
      challenge.decision === 'APPROVE'
        ? 'Top-up approved and credited to the MCP ledger.'
        : challenge.decision === 'REQUEST_INFO'
          ? 'Corrected evidence requested. No MCP was credited.'
          : 'Top-up rejected. No MCP was credited.',
    );
  }

  return (
    <section className="commerce-queue">
      <PageHeader
        title="MCP bank top-ups"
        description="Match requests against bank receipts, then have a separate approver authorize the MCP credit."
        actions={
          <Button variant="secondary" onClick={queue.refresh}>
            Refresh
          </Button>
        }
      />
      {queue.message ? (
        <Alert tone={queue.message.tone}>{queue.message.text}</Alert>
      ) : null}
      {queue.items?.length === 0 ? (
        <Card>No manual top-ups in this market.</Card>
      ) : null}
      {!queue.items && !queue.message ? (
        <p role="status">Loading top-ups…</p>
      ) : null}
      {queue.items?.map((item) => (
        <Card key={item.id} className="commerce-queue-card">
          <h2>
            {item.branchName} · {item.currency} {item.amount}
          </h2>
          <p>
            {item.mcpAmount} MCP ·{' '}
            {item.status === 'PENDING'
              ? 'Awaiting bank verification'
              : item.status === 'VERIFIED'
                ? 'Awaiting approval'
                : item.status === 'COMPLETED'
                  ? 'Credited'
                  : item.status === 'NEEDS_INFO'
                    ? 'Corrected evidence requested'
                    : 'Rejected'}
          </p>
          <p>
            {item.bankName} · Account ending {item.destinationLast4} · Reference{' '}
            {item.bankReference}
          </p>
          {item.reviewNote ? <p>{item.reviewNote}</p> : null}
          <div className="commerce-queue-actions">
            <Button
              size="sm"
              variant="secondary"
              disabled={queue.busy}
              onClick={() => download(item)}
            >
              Download receipt
            </Button>
            {(item.status === 'PENDING' || item.status === 'VERIFIED') &&
            (canVerify || canDecide) ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  select(item.id);
                  setReason('');
                  setChallenge(undefined);
                }}
              >
                Review top-up
              </Button>
            ) : null}
          </div>
          {current?.id === item.id ? (
            <>
              <FormField label="Review reason" htmlFor={`${id}-reason`}>
                <Textarea
                  id={`${id}-reason`}
                  value={reason}
                  maxLength={500}
                  onChange={(event) => setReason(event.target.value)}
                  disabled={Boolean(challenge)}
                />
              </FormField>
              {canVerify && item.status === 'PENDING' && !challenge ? (
                <form className="commerce-queue-card" onSubmit={verify}>
                  <FormField label="Amount received" htmlFor={`${id}-amount`}>
                    <Input
                      id={`${id}-amount`}
                      name="amount"
                      required
                      inputMode="decimal"
                    />
                  </FormField>
                  <FormField
                    label="Reference on bank statement"
                    htmlFor={`${id}-reference`}
                  >
                    <Input
                      id={`${id}-reference`}
                      name="bankReference"
                      required
                    />
                  </FormField>
                  <Button type="submit" disabled={queue.busy || !reason.trim()}>
                    Verify bank transfer
                  </Button>
                </form>
              ) : null}
              {canDecide && !challenge ? (
                <div className="commerce-queue-actions">
                  {item.status === 'VERIFIED' ? (
                    <Button
                      disabled={queue.busy || !reason.trim()}
                      onClick={() => startDecision('APPROVE')}
                    >
                      Approve and credit MCP
                    </Button>
                  ) : null}
                  <Button
                    variant="secondary"
                    disabled={queue.busy || !reason.trim()}
                    onClick={() => startDecision('REQUEST_INFO')}
                  >
                    Request corrected evidence
                  </Button>
                  <Button
                    variant="secondary"
                    disabled={queue.busy || !reason.trim()}
                    onClick={() => startDecision('REJECT')}
                  >
                    Reject top-up
                  </Button>
                </div>
              ) : null}
              {challenge ? (
                <form className="commerce-queue-card" onSubmit={finishDecision}>
                  <FormField label="Authentication code" htmlFor={`${id}-code`}>
                    <Input
                      id={`${id}-code`}
                      name="code"
                      inputMode="numeric"
                      pattern="[0-9]{6}"
                      required
                    />
                  </FormField>
                  <div className="commerce-queue-actions">
                    <Button disabled={queue.busy} type="submit">
                      {challenge.decision === 'APPROVE'
                        ? 'Confirm approval'
                        : challenge.decision === 'REQUEST_INFO'
                          ? 'Confirm evidence request'
                          : 'Confirm rejection'}
                    </Button>
                    <Button
                      variant="secondary"
                      onClick={() => setChallenge(undefined)}
                    >
                      Cancel
                    </Button>
                  </div>
                </form>
              ) : null}
            </>
          ) : null}
        </Card>
      ))}
      {queue.pages}
    </section>
  );
}
