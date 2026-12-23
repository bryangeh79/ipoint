import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  FormField,
  Input,
  PageHeader,
  Skeleton,
  Table,
  Textarea,
} from '@ipoint/ui';
import {
  ApiError,
  createIdempotencyKey,
  describeApiError,
  type MerchantTransactionListPageDto,
  type MerchantTransactionPreviewDto,
  type MerchantTransactionReceiptDto,
} from '@ipoint/api-client';
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useState,
  type ChangeEventHandler,
  type FormEvent,
  type ReactNode,
} from 'react';
import { merchantTransactionApi } from './api/client';
import { creditAmount, money, trimAmount } from './amount';
import { TransactionRequests } from './transaction-requests';
import {
  forgetSale,
  onUnfinishedSalesChange,
  provesNotRecorded,
  rememberSale,
  unfinishedSales,
  UnfinishedSaleNotice,
} from './unfinished-sales';
import { MobileCheckout } from './mobile-checkout';
import { QrCamera } from './qr-camera';
import {
  ServiceProfileChoices,
  chosenProfile,
  profilesChanged,
  useServiceProfiles,
} from './service-profiles';

interface MerchantContext {
  branchId: string;
  marketId: string;
}

type TransactionsView =
  | { name: 'history' }
  | { name: 'form' }
  | { name: 'preview'; preview: MerchantTransactionPreviewDto }
  | { name: 'receipt'; receipt?: MerchantTransactionReceiptDto };

/** Desktop form values kept so the cashier can requote with another package. */
interface CheckoutDraft {
  amount: string;
  memberQrToken: string;
  note: string;
  packageId: string;
}

const HISTORY_PAGE_SIZE = 20;

/**
 * Merchant Transactions surface (P8-S5C): history → preview → confirm →
 * receipt over the frozen Phase 4 merchant transaction endpoints.
 *
 * Idempotency (P8-S5b M-1 lesson): ONE key per logical order attempt.
 * The key is created lazily at the first preview submit, reused on any
 * retry of the same attempt (preview or confirm), and reset after
 * confirm success (or when the user explicitly starts a new attempt),
 * so "create another transaction" always begins with a fresh key.
 * Double submission is prevented by disabling the in-flight buttons.
 */
export function TransactionsPage({
  context,
  mobile = false,
  startCheckout = false,
}: {
  context: MerchantContext;
  mobile?: boolean;
  startCheckout?: boolean;
}) {
  const scanFirst =
    startCheckout ||
    mobile ||
    Boolean(window.matchMedia?.('(display-mode: standalone)').matches);
  const [view, setView] = useState<TransactionsView>(
    startCheckout ? { name: 'form' } : { name: 'history' },
  );
  const [error, setError] = useState<unknown>();
  const [notice, setNotice] = useState('');
  const [attemptKey, setAttemptKey] = useState<string>();
  const [confirmPending, setConfirmPending] = useState(false);
  const [confirmFailed, setConfirmFailed] = useState(false);
  const [draft, setDraft] = useState<CheckoutDraft>();
  const [receiptLoading, setReceiptLoading] = useState(false);
  const [unfinished, setUnfinished] = useState(() =>
    unfinishedSales(context.branchId),
  );
  const [notRecorded, setNotRecorded] = useState(false);
  /** Goes up when the server says the shown fee profiles are out of date. */
  const [profilesVersion, setProfilesVersion] = useState(0);

  const [history, setHistory] = useState<MerchantTransactionListPageDto>();
  const [historyError, setHistoryError] = useState<unknown>();
  const [historyLoading, setHistoryLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<unknown>();
  const [historyVersion, setHistoryVersion] = useState(0);

  const reloadHistory = useCallback(() => {
    setHistory(undefined);
    setHistoryError(undefined);
    setMoreError(undefined);
    setHistoryVersion((value) => value + 1);
  }, []);

  useEffect(() => {
    let active = true;
    setHistoryLoading(true);
    setHistoryError(undefined);
    merchantTransactionApi
      .list({
        limit: HISTORY_PAGE_SIZE,
        ...(mobile ? { branchId: context.branchId } : {}),
      })
      .then((page) => {
        if (active) setHistory(page);
      })
      .catch((caught: unknown) => {
        if (active) setHistoryError(caught);
      })
      .finally(() => {
        if (active) setHistoryLoading(false);
      });
    return () => {
      active = false;
    };
  }, [historyVersion, mobile, context.branchId]);

  useEffect(() => {
    const refresh = () => setUnfinished(unfinishedSales(context.branchId));
    refresh();
    return onUnfinishedSalesChange(refresh);
  }, [context.branchId]);

  const loadMore = async () => {
    if (!history?.nextCursor || loadingMore) return;
    setLoadingMore(true);
    setMoreError(undefined);
    try {
      const page = await merchantTransactionApi.list({
        limit: HISTORY_PAGE_SIZE,
        cursor: history.nextCursor,
        ...(mobile ? { branchId: context.branchId } : {}),
      });
      setHistory((current) =>
        current ? { ...page, items: [...current.items, ...page.items] } : page,
      );
    } catch (caught) {
      setMoreError(caught);
    } finally {
      setLoadingMore(false);
    }
  };

  /** Begin a fresh logical order attempt (new idempotency key). */
  const startNewAttempt = () => {
    setAttemptKey(undefined);
    setDraft(undefined);
    setError(undefined);
    setNotice('');
    setNotRecorded(false);
    setView({ name: 'form' });
  };

  /**
   * Another package is another quote: drop the old one with its key and
   * keep what the cashier typed. Never offered after a confirm attempt,
   * because the first sale may already be recorded.
   */
  const changePackage = () => {
    if (confirmPending || confirmFailed) return;
    setAttemptKey(undefined);
    setError(undefined);
    setView({ name: 'form' });
  };

  /** The refused quote recorded no sale, so its key and state can go. */
  const requote = () => {
    if (scanFirst) {
      startNewAttempt();
      return;
    }
    setAttemptKey(undefined);
    setError(undefined);
    setView({ name: 'form' });
  };

  const submitPreview = async (data: FormData) => {
    setError(undefined);
    setNotice('');
    const key = attemptKey ?? createIdempotencyKey();
    setAttemptKey(key);
    const note = text(data, 'note');
    const packageId = text(data, 'packageId');
    try {
      const preview = await merchantTransactionApi.preview(
        {
          amount: text(data, 'amount'),
          memberQrToken: text(data, 'memberQrToken'),
          ...(scanFirst ? { branchId: context.branchId } : {}),
          ...(packageId ? { packageId } : {}),
          ...(note ? { transactionNote: note } : {}),
        },
        context.marketId,
        key,
      );
      setConfirmFailed(false);
      setDraft({
        amount: text(data, 'amount'),
        memberQrToken: text(data, 'memberQrToken'),
        note,
        packageId,
      });
      setView({ name: 'preview', preview });
    } catch (caught) {
      setError(caught);
      if (profilesChanged(caught)) {
        // Another profile is another quote, so it gets another key.
        setAttemptKey(undefined);
        setProfilesVersion((value) => value + 1);
      }
      // Otherwise keep the key: a failed attempt replays with the same key.
    }
  };

  const confirmTransaction = async () => {
    if (view.name !== 'preview' || confirmPending) return;
    const key = attemptKey;
    if (!key) return;
    setConfirmPending(true);
    setError(undefined);
    const { previewSessionId, amount, currency } = view.preview;
    // Kept before sending, so a reload cannot lose a sale that was recorded.
    rememberSale({
      branchId: context.branchId,
      previewSessionId,
      key,
      amount,
      currency,
      startedAt: new Date().toISOString(),
    });
    try {
      const confirmed = await merchantTransactionApi.confirm(
        previewSessionId,
        {},
        key,
      );
      forgetSale(previewSessionId);
      // M-1: reset the key after success so the next transaction is a
      // fresh logical attempt.
      setAttemptKey(undefined);
      setView({ name: 'receipt', receipt: confirmed.receiptData });
    } catch (caught) {
      if (provesNotRecorded(caught)) forgetSale(previewSessionId);
      // Keep the key: retry of a failed confirm replays the same key.
      setConfirmFailed(true);
      setError(caught);
    } finally {
      setUnfinished(unfinishedSales(context.branchId));
      setConfirmPending(false);
    }
  };

  const openReceipt = async (transactionNumber: string) => {
    setError(undefined);
    setNotice('');
    setReceiptLoading(true);
    setView({ name: 'receipt' });
    try {
      const receipt = await merchantTransactionApi.detail(transactionNumber);
      setView({ name: 'receipt', receipt });
    } catch (caught) {
      setError(caught);
      setView({ name: 'history' });
    } finally {
      setReceiptLoading(false);
    }
  };

  // A new sale has to wait until the earlier one is settled.
  const blocked = view.name === 'form' && unfinished.length > 0;
  return (
    <>
      {view.name === 'history' || view.name === 'form' ? (
        <>
          {notRecorded ? (
            <Alert tone="info" title="The sale was not recorded">
              No MCP was taken. You can start the sale again.
            </Alert>
          ) : null}
          {unfinished.map((sale) => (
            <UnfinishedSaleNotice
              key={sale.previewSessionId}
              sale={sale}
              onRecorded={(confirmed) => {
                setAttemptKey(undefined);
                setNotRecorded(false);
                setUnfinished(unfinishedSales(context.branchId));
                setView({ name: 'receipt', receipt: confirmed.receiptData });
              }}
              onNotRecorded={() => {
                setAttemptKey(undefined);
                setNotRecorded(true);
                setUnfinished(unfinishedSales(context.branchId));
              }}
              onDismiss={() => {
                forgetSale(sale.previewSessionId);
                setAttemptKey(undefined);
                setUnfinished(unfinishedSales(context.branchId));
              }}
            />
          ))}
        </>
      ) : null}
      {blocked ? (
        <Button
          variant="secondary"
          onClick={() => {
            reloadHistory();
            setView({ name: 'history' });
          }}
        >
          View transactions
        </Button>
      ) : null}
      {view.name === 'history' ? (
        <HistoryView
          context={context}
          mobile={mobile}
          history={history}
          loading={historyLoading}
          error={historyError}
          moreError={moreError}
          loadingMore={loadingMore}
          onReload={reloadHistory}
          onLoadMore={loadMore}
          onOpenReceipt={openReceipt}
          onNewTransaction={startNewAttempt}
        />
      ) : null}
      {view.name === 'form' && !blocked ? (
        scanFirst ? (
          <MobileCheckout
            context={context}
            profilesVersion={profilesVersion}
            onPackageChange={() => {
              setAttemptKey(undefined);
              setError(undefined);
            }}
            error={error ? <ErrorAlert error={error} /> : null}
            onSubmit={submitPreview}
            onBack={() => setView({ name: 'history' })}
            onRescan={() => {
              setAttemptKey(undefined);
              setError(undefined);
            }}
          />
        ) : (
          <FormView
            context={context}
            profilesVersion={profilesVersion}
            error={error}
            notice={notice}
            draft={draft}
            onPackageChange={() => {
              setAttemptKey(undefined);
              setError(undefined);
            }}
            onSubmit={submitPreview}
            onBack={() => setView({ name: 'history' })}
          />
        )
      ) : null}
      {view.name === 'preview' ? (
        <PreviewView
          preview={view.preview}
          error={error}
          confirmPending={confirmPending}
          onConfirm={confirmTransaction}
          onStartOver={startNewAttempt}
          onRequote={requote}
          confirmFailed={confirmFailed}
          onChangePackage={
            !scanFirst && draft?.packageId ? changePackage : undefined
          }
        />
      ) : null}
      {view.name === 'receipt' ? (
        <ReceiptView
          receipt={view.receipt}
          loading={receiptLoading}
          error={error}
          onNewTransaction={startNewAttempt}
          onBack={() => {
            reloadHistory();
            setView({ name: 'history' });
          }}
        />
      ) : null}
    </>
  );
}

function HistoryView(props: {
  context: MerchantContext;
  mobile: boolean;
  history?: MerchantTransactionListPageDto;
  loading: boolean;
  error?: unknown;
  moreError?: unknown;
  loadingMore: boolean;
  onReload: () => void;
  onLoadMore: () => void;
  onOpenReceipt: (transactionNumber: string) => void;
  onNewTransaction: () => void;
}) {
  return (
    <>
      <PageHeader
        eyebrow={props.mobile ? undefined : `Branch ${props.context.branchId}`}
        title="Transactions"
        description={
          props.mobile
            ? undefined
            : 'Confirmed transaction history from the live transaction API; create a new transaction to preview and confirm.'
        }
        actions={
          <>
            <Button variant="secondary" onClick={props.onReload}>
              Refresh
            </Button>
            <Button onClick={props.onNewTransaction}>New transaction</Button>
          </>
        }
      />
      {props.error ? (
        <ErrorState error={props.error} retry={props.onReload} />
      ) : null}
      {!props.error && props.loading ? <Loading /> : null}
      {!props.error && !props.loading && props.history ? (
        props.history.items.length === 0 ? (
          <EmptyState
            data-testid="transaction-history-empty"
            title="No transactions yet"
            description="Confirmed transactions for this branch will appear here. Create the first transaction to get started."
            action={
              <Button onClick={props.onNewTransaction}>New transaction</Button>
            }
          />
        ) : (
          <Card>
            {props.mobile ? (
              <ul className="merchant-mobile-history">
                {props.history.items.map((item) => (
                  <li
                    key={item.transactionNumber}
                    data-testid="transaction-history-row"
                  >
                    <button
                      type="button"
                      onClick={() =>
                        props.onOpenReceipt(item.transactionNumber)
                      }
                      aria-label={`View receipt ${item.transactionNumber}`}
                    >
                      <span>
                        <strong>
                          {money(item.currency, item.purchaseAmount)}
                        </strong>
                        <small>{formatTimestamp(item.transactionTime)}</small>
                      </span>
                      <span>
                        <Badge>
                          {item.currentTransactionStatus ?? item.status}
                        </Badge>
                        <small>#{item.transactionNumber}</small>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <Table>
                <thead>
                  <tr>
                    <th>Transaction #</th>
                    <th>Time</th>
                    <th>Member</th>
                    <th>Amount</th>
                    <th>Status</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {props.history.items.map((item) => (
                    <tr
                      key={item.transactionNumber}
                      data-testid="transaction-history-row"
                    >
                      <td>{item.transactionNumber}</td>
                      <td>{formatTimestamp(item.transactionTime)}</td>
                      <td>{item.member.maskedReference}</td>
                      <td>{money(item.currency, item.purchaseAmount)}</td>
                      <td>
                        <Badge>
                          {item.currentTransactionStatus ?? item.status}
                        </Badge>
                      </td>
                      <td>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() =>
                            props.onOpenReceipt(item.transactionNumber)
                          }
                        >
                          View receipt
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
            {props.history.nextCursor ? (
              <div>
                <Button
                  variant="secondary"
                  disabled={props.loadingMore}
                  onClick={props.onLoadMore}
                  data-testid="transaction-load-more"
                >
                  {props.loadingMore ? 'Loading…' : 'Load more'}
                </Button>
              </div>
            ) : null}
            {props.moreError ? <ErrorAlert error={props.moreError} /> : null}
          </Card>
        )
      ) : null}
    </>
  );
}

function FormView(props: {
  context: MerchantContext;
  profilesVersion: number;
  error?: unknown;
  notice: string;
  draft?: CheckoutDraft;
  onPackageChange: () => void;
  onSubmit: (data: FormData) => void | Promise<void>;
  onBack: () => void;
}) {
  const { draft } = props;
  const [token, setToken] = useState(draft?.memberQrToken ?? '');
  const [camera, setCamera] = useState(false);
  const [pending, setPending] = useState(false);
  const serviceProfiles = useServiceProfiles(
    props.context,
    props.profilesVersion,
  );
  const { profiles, failed } = serviceProfiles;
  const [choice, setChoice] = useState(draft?.packageId ?? '');
  const selected = chosenProfile(profiles, choice);
  const canPreview = failed || profiles?.length === 1 || Boolean(selected);
  return (
    <>
      <PageHeader
        eyebrow={`Market ${props.context.marketId}`}
        title="New transaction"
        description="Enter the amount and scan the member’s QR code with the camera or a checkout scanner. You can also paste the token."
      />
      {props.error ? <ErrorAlert error={props.error} /> : null}
      {props.notice ? (
        <Alert tone="success" title="Request completed">
          {props.notice}
        </Alert>
      ) : null}
      <Card>
        <LiveForm
          submitLabel="Preview transaction"
          submitDisabled={!canPreview}
          onSubmit={async (data) => {
            if (!canPreview) return;
            setCamera(false);
            if (selected) data.set('packageId', selected);
            setPending(true);
            try {
              await props.onSubmit(data);
            } finally {
              setPending(false);
            }
          }}
          data-testid="transaction-preview-form"
        >
          <ServiceProfileChoices
            {...serviceProfiles}
            selected={selected}
            disabled={pending}
            onSelect={(id) => {
              setChoice(id);
              props.onPackageChange();
            }}
          />
          <div className="merchant-form-grid">
            <Field
              name="amount"
              label="Amount"
              required
              inputMode="decimal"
              defaultValue={draft?.amount}
              placeholder="0.00"
              pattern="[0-9]+(\.[0-9]+)?"
              title="Amount as a decimal, e.g. 120.50"
            />
            <Field
              name="memberQrToken"
              label="Member QR token"
              required
              placeholder="Scan or paste the member QR token"
              value={token}
              onChange={(event) => setToken(event.target.value)}
            />
          </div>
          <div className="merchant-desktop-camera">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setCamera(!camera)}
            >
              {camera ? 'Stop camera' : 'Open camera'}
            </Button>
            {camera ? (
              <div className="merchant-scan-stage">
                <div className="merchant-scan-frame">
                  <QrCamera
                    onRead={(value) => {
                      setToken(value);
                      setCamera(false);
                    }}
                  />
                </div>
                <p>Align QR code within the frame</p>
              </div>
            ) : null}
          </div>
          <FormField label="Note (optional)" htmlFor="transaction-note">
            <Textarea
              id="transaction-note"
              name="note"
              defaultValue={draft?.note}
              rows={3}
              maxLength={200}
            />
          </FormField>
        </LiveForm>
      </Card>
      <Button variant="secondary" onClick={props.onBack} disabled={pending}>
        Back to history
      </Button>
    </>
  );
}

function PreviewView(props: {
  preview: MerchantTransactionPreviewDto;
  error?: unknown;
  confirmPending: boolean;
  confirmFailed: boolean;
  onConfirm: () => void;
  onStartOver: () => void;
  onRequote: () => void;
  onChangePackage?: () => void;
}) {
  const quote = props.preview;
  const confirmBlocked = !quote.confirmAllowed || !quote.mcpSufficient;
  const outdated =
    props.error instanceof ApiError && props.error.body.code === LIMITS_CHANGED;
  return (
    <>
      <PageHeader
        eyebrow="Server quote"
        title="Review transaction"
        description="The preview session is valid until it expires; confirming creates the transaction."
      />
      {props.error ? <ErrorAlert error={props.error} /> : null}
      <div
        className="merchant-stat-grid"
        data-testid="transaction-preview-quote"
      >
        <LiveCard title="Amount" value={money(quote.currency, quote.amount)} />
        <LiveCard
          title="Service fee rate"
          value={`${trimAmount(quote.serviceFeeRate)}%`}
        />
        <LiveCard
          title="Service fee package"
          value={quote.selectedPackage.name}
        />
        <LiveCard
          title="Estimated MCP debit"
          value={creditAmount(quote.estimatedMcpDebit, 'MCP')}
        />
        <LiveCard
          title="Current MCP balance"
          value={creditAmount(quote.currentMcpBalance, 'MCP')}
        />
        <LiveCard
          title="MCP balance after"
          value={creditAmount(quote.estimatedMcpBalanceAfter, 'MCP')}
        />
        <LiveCard
          title="Expected daily reward"
          value={creditAmount(quote.expectedDailyRewardAmount, 'iPoint')}
        />
        <LiveCard
          title="Reward cap"
          value={creditAmount(quote.rewardCap, 'iPoint')}
        />
        <LiveCard
          title="Reward rate"
          value={`${trimAmount(quote.rewardRate)}%`}
        />
        <LiveCard title="Member" value={quote.protectedMemberReference} />
        <LiveCard
          title="Market"
          value={wrapTimezone(
            `${quote.transactionMarket.code} (${quote.transactionMarket.timezone})`,
          )}
        />
        <LiveCard
          title="Quote expires"
          value={formatTimestamp(quote.previewExpiresAt)}
        />
      </div>
      {confirmBlocked ? (
        <Alert tone="error" title="Transaction cannot be confirmed">
          The quote is not confirmable
          {quote.mcpSufficient
            ? ''
            : ` — MCP shortfall ${creditAmount(quote.mcpShortfall, 'MCP')}`}
          .
        </Alert>
      ) : null}
      {props.onChangePackage && props.confirmFailed && !outdated ? (
        <Alert tone="info">
          The sale may already be recorded. Confirm again to get the same
          result, or check Transactions before starting another sale.
        </Alert>
      ) : null}
      <div className="merchant-form-grid">
        {outdated ? (
          <Button onClick={props.onRequote}>Get a new quote</Button>
        ) : (
          <Button
            onClick={props.onConfirm}
            disabled={props.confirmPending || confirmBlocked}
            data-testid="transaction-confirm"
          >
            {props.confirmPending ? 'Confirming…' : 'Confirm transaction'}
          </Button>
        )}
        <Button
          variant="secondary"
          onClick={props.onStartOver}
          disabled={props.confirmPending}
          data-testid="transaction-start-over"
        >
          Start over
        </Button>
        {props.onChangePackage && !props.confirmFailed ? (
          <Button
            variant="secondary"
            onClick={props.onChangePackage}
            disabled={props.confirmPending}
          >
            Change service fee profile
          </Button>
        ) : null}
      </div>
    </>
  );
}

function ReceiptView(props: {
  receipt?: MerchantTransactionReceiptDto;
  loading: boolean;
  error?: unknown;
  onNewTransaction: () => void;
  onBack: () => void;
}) {
  const [showRequests, setShowRequests] = useState(false);
  const [latestStatus, setLatestStatus] = useState<string>();
  const status =
    latestStatus ??
    props.receipt?.currentTransactionStatus ??
    props.receipt?.status;
  return (
    <>
      <PageHeader
        eyebrow="Receipt"
        title="Transaction receipt"
        description="Confirmed receipt as returned by the transaction API."
      />
      {props.loading ? <Loading /> : null}
      {props.error ? <ErrorAlert error={props.error} /> : null}
      {!props.loading && props.receipt ? (
        <Card data-testid="transaction-receipt">
          <SectionHeading
            title={`Receipt ${props.receipt.transactionNumber} · ${status}`}
          />
          <dl className="merchant-definition-list">
            <ReceiptRow
              label="Transaction number"
              value={props.receipt.transactionNumber}
            />
            <ReceiptRow label="Status" value={status ?? props.receipt.status} />
            <ReceiptRow
              label="Merchant"
              value={props.receipt.merchant.merchantName}
            />
            <ReceiptRow
              label="Branch"
              value={props.receipt.merchant.branchName ?? '—'}
            />
            <ReceiptRow
              label="Member"
              value={props.receipt.member.maskedReference}
            />
            <ReceiptRow
              label="Member name"
              value={props.receipt.member.displayName ?? '—'}
            />
            <ReceiptRow
              label="Market"
              value={props.receipt.market.marketCode}
            />
            <ReceiptRow
              label="Amount"
              value={money(
                props.receipt.currency,
                props.receipt.purchaseAmount,
              )}
            />
            <ReceiptRow
              label="Service fee"
              value={money(
                props.receipt.currency,
                props.receipt.serviceFeeAmount,
              )}
            />
            <ReceiptRow
              label="Service fee rate"
              value={`${trimAmount(props.receipt.package.serviceFeeRate)}%`}
            />
            <ReceiptRow
              label="Package"
              value={props.receipt.package.packageName}
            />
            <ReceiptRow
              label="Reward rate"
              value={`${trimAmount(props.receipt.reward.rewardRate)}%`}
            />
            <ReceiptRow
              label="Daily reward"
              value={creditAmount(
                props.receipt.reward.dailyRewardAmount,
                'iPoint',
              )}
            />
            <ReceiptRow
              label="Reward cap"
              value={creditAmount(props.receipt.reward.rewardCap, 'iPoint')}
            />
            <ReceiptRow
              label="Reward start date"
              value={props.receipt.reward.rewardStartBusinessDate}
            />
            <ReceiptRow
              label="Merchant receipt number"
              value={props.receipt.merchantReceiptNumber ?? 'Not provided'}
            />
            <ReceiptRow
              label="Note"
              value={props.receipt.transactionNote ?? 'None'}
            />
            <ReceiptRow
              label="Transaction time"
              value={formatTimestamp(props.receipt.transactionTime)}
            />
          </dl>
          <Button
            variant="secondary"
            onClick={() => setShowRequests((v) => !v)}
            aria-expanded={showRequests}
          >
            Transaction requests
          </Button>
        </Card>
      ) : null}
      {props.receipt && showRequests && (
        <TransactionRequests
          key={props.receipt.transactionNumber}
          number={props.receipt.transactionNumber}
          onStatus={setLatestStatus}
        />
      )}
      <div className="merchant-form-grid">
        <Button
          onClick={props.onNewTransaction}
          data-testid="transaction-new-attempt"
        >
          Create another transaction
        </Button>
        <Button
          variant="secondary"
          onClick={props.onBack}
          data-testid="transaction-back-to-history"
        >
          Back to history
        </Button>
      </div>
    </>
  );
}

function ReceiptRow({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </>
  );
}

/* ---- shared form / presentation helpers (same pattern as merchant-app) ---- */

function LiveForm({
  children,
  submitLabel,
  submitDisabled = false,
  onSubmit,
  'data-testid': testId,
}: {
  children: ReactNode;
  submitLabel: string;
  submitDisabled?: boolean;
  onSubmit: (data: FormData) => void | Promise<void>;
  'data-testid'?: string;
}) {
  const [pending, setPending] = useState(false);
  return (
    <form
      data-testid={testId}
      className="merchant-panel"
      onSubmit={async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (pending) return;
        setPending(true);
        try {
          await onSubmit(new FormData(event.currentTarget));
        } finally {
          setPending(false);
        }
      }}
    >
      {children}
      <Button type="submit" disabled={pending || submitDisabled}>
        {pending ? 'Working…' : submitLabel}
      </Button>
    </form>
  );
}

function Field(props: {
  name: string;
  label: string;
  type?: string;
  required?: boolean;
  defaultValue?: string;
  minLength?: number;
  maxLength?: number;
  inputMode?:
    | 'search'
    | 'none'
    | 'text'
    | 'tel'
    | 'url'
    | 'email'
    | 'numeric'
    | 'decimal';
  placeholder?: string;
  pattern?: string;
  title?: string;
  value?: string;
  onChange?: ChangeEventHandler<HTMLInputElement>;
}) {
  const id = useId();
  return (
    <FormField label={props.label} htmlFor={id}>
      <Input id={id} {...props} />
    </FormField>
  );
}

function SectionHeading({ title }: { title: string }) {
  return (
    <div className="merchant-section-heading">
      <h2>{title}</h2>
    </div>
  );
}

/** Prefer line breaks after "/" and "_" so place names stay whole. */
function wrapTimezone(value: string): ReactNode {
  // The capture group keeps the separators, at the odd positions.
  return value.split(/([/_])/).map((part, index) => (
    <Fragment key={index}>
      {part}
      {index % 2 === 1 ? <wbr /> : null}
    </Fragment>
  ));
}

function LiveCard({ title, value }: { title: string; value: ReactNode }) {
  return (
    <Card>
      <small>{title}</small>
      <h2>{value}</h2>
    </Card>
  );
}

function ErrorAlert({ error }: { error: unknown }) {
  const described = describeTransactionError(error);
  return (
    <Alert tone="error" title={described.title}>
      {described.detail}
    </Alert>
  );
}

function ErrorState({ error, retry }: { error: unknown; retry: () => void }) {
  const described = describeTransactionError(error);
  return (
    <EmptyState
      title={described.title}
      description={described.detail}
      action={<Button onClick={retry}>Retry</Button>}
    />
  );
}

const packageRateMissing = {
  title: 'iPoint rate is not set up',
  detail:
    'This service fee profile has no iPoint rate yet, so the sale cannot be recorded. Contact iPoint to set it up.',
};
const profilesOutdated = {
  title: 'Check the service fee profile',
  detail:
    'The service fee profiles of this store changed, so there is no quote yet. Check the profile, then preview again.',
};
const LIMITS_CHANGED = 'TRANSACTION_QUOTE_LIMITS_CHANGED';
/** Refusals the cashier can act on, by API code. */
const checkoutErrors: Record<string, { title: string; detail: string }> = {
  TRANSACTION_AMOUNT_BELOW_MINIMUM: {
    title: 'Amount is too low',
    detail:
      'This amount is below the lowest sale allowed. Check the amount and correct it. Contact iPoint if it is right.',
  },
  TRANSACTION_AMOUNT_ABOVE_MAXIMUM: {
    title: 'Amount is too high',
    detail:
      'This amount is above the highest sale allowed. Check the amount and correct it. Contact iPoint if it is right.',
  },
  [LIMITS_CHANGED]: {
    title: 'Get a new quote',
    detail:
      'The sale limits changed after this quote and no longer allow this amount. No sale was recorded.',
  },
  TRANSACTION_PACKAGE_INVALID: profilesOutdated,
  TRANSACTION_PACKAGE_SELECTION_REQUIRED: profilesOutdated,
  TRANSACTION_PACKAGE_REWARD_RATE_MISSING: packageRateMissing,
  TRANSACTION_REWARD_RULE_MISSING: packageRateMissing,
};

/**
 * Market-scope errors surfaced by the frozen transaction controller
 * (TRANSACTION_MARKET_MISMATCH / TRANSACTION_MARKET_SETTINGS_MISSING) are
 * 403s but are not in describeApiError's market list, so without this map
 * they would render as "Permission denied". Map them to the market gate
 * copy so the real behaviour matches the page's market-gate claim.
 */
function describeTransactionError(error: unknown): {
  title: string;
  detail: string;
} {
  const described = describeApiError(error);
  const checkout =
    error instanceof ApiError
      ? checkoutErrors[error.body.code ?? '']
      : undefined;
  if (checkout) return checkout;
  if (
    error instanceof ApiError &&
    (error.body.code === 'TRANSACTION_MARKET_MISMATCH' ||
      error.body.code === 'TRANSACTION_MARKET_SETTINGS_MISSING')
  ) {
    return {
      title: 'Market access denied',
      detail:
        error.message ||
        'The transaction market does not match your current market context.',
    };
  }
  return described;
}

function Loading() {
  return (
    <section
      aria-label="Loading merchant workspace"
      className="merchant-loading"
    >
      <Skeleton width="38%" height={28} />
      <Skeleton width="70%" height={18} />
      <Skeleton height={180} />
    </section>
  );
}

function text(data: FormData, key: string): string {
  const value = data.get(key);
  return typeof value === 'string' ? value.trim() : '';
}

function formatTimestamp(value: string): string {
  const date = new Date(value);
  return date.toString() === 'Invalid Date' ? value : date.toLocaleString();
}
