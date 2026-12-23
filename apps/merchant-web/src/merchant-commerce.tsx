import {
  ApiError,
  createIdempotencyKey,
  describeApiError,
  type CommerceEvidenceDto,
  type McpBankDestinationDto,
  type McpBankTopupDto,
  type MerchantStorefrontItemDto,
  type StorefrontKind,
} from '@ipoint/api-client';
import {
  Alert,
  Button,
  Card,
  FormField,
  Input,
  PageHeader,
  Select,
  Textarea,
} from '@ipoint/ui';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { api } from './api/client';
import { money, trimAmount } from './amount';
import { StoreListingStatus, type StoreListingPage } from './store-listing';

type Context = { branchId: string; marketId: string };
const labels: Record<StorefrontKind, string> = {
  AVATAR: 'Store logo',
  BANNER: 'Cover image',
  PRODUCT: 'Product',
  PROMOTION: 'Store promotion',
};
const states: Record<string, string> = {
  DRAFT: 'Draft',
  PENDING: 'Awaiting review',
  PUBLISHED: 'Published',
  REJECTED: 'Rejected',
  NEEDS_INFO: 'More information required',
  VERIFIED: 'Bank transfer verified',
  COMPLETED: 'Credited',
};

function useListing<T>(path: string, marketId: string) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((current) => current + 1), []);
  useEffect(() => {
    let active = true;
    setError('');
    void api
      .get<T>(path, { marketId })
      .then(({ data: response }) => {
        if (active) setData(response);
      })
      .catch((caught: unknown) => {
        if (active) setError(describeApiError(caught).detail);
      });
    return () => {
      active = false;
    };
  }, [path, marketId, version]);
  return { data, error, reload };
}

export function StorefrontPage({
  context,
  onNavigate,
}: {
  context: Context;
  onNavigate: (page: StoreListingPage) => void;
}) {
  const id = useId();
  const { branchId, marketId } = context;
  const path = `/merchant/branches/${branchId}/storefront`;
  const listing = useListing<MerchantStorefrontItemDto[]>(path, marketId);
  const [kind, setKind] = useState<StorefrontKind>('AVATAR');
  const [revision, setRevision] = useState<MerchantStorefrontItemDto>();
  const [preview, setPreview] = useState<{ id: string; source: string }>();
  const [formVersion, setFormVersion] = useState(0);
  const [saves, setSaves] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{
    tone: 'success' | 'error';
    text: string;
  }>();

  async function run(operation: () => Promise<void>, success?: string) {
    if (busy) return;
    setBusy(true);
    setMessage(undefined);
    try {
      await operation();
      if (success) {
        setMessage({ tone: 'success', text: success });
        listing.reload();
        setSaves((value) => value + 1);
      }
    } catch (caught) {
      setMessage({ tone: 'error', text: describeApiError(caught).detail });
    } finally {
      setBusy(false);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const image = form.get('file');
    if (image instanceof File && !image.size) form.delete('file');
    if (!form.get('referencePrice')) form.delete('referencePrice');
    if (form.get('expiresAt'))
      form.set(
        'expiresAt',
        new Date(String(form.get('expiresAt'))).toISOString(),
      );
    if (revision) form.set('itemId', revision.itemId);
    void run(async () => {
      await api.upload(path, form, { marketId });
      setRevision(undefined);
      setFormVersion((value) => value + 1);
    }, 'Draft saved. Submit it for review when it is ready.');
  }

  return (
    <section className="merchant-commerce">
      <PageHeader
        title="Store content"
        description="Manage the images, products and promotions on your member-facing store page."
      />
      {/* Removing approved content can change the listing, so check again. */}
      <StoreListingStatus
        key={saves}
        context={context}
        currentPage="ads"
        onNavigate={onNavigate}
      />
      {message ? <Alert tone={message.tone}>{message.text}</Alert> : null}
      <Card>
        <h2>{revision ? 'Create a new version' : 'Add store content'}</h2>
        <form
          key={formVersion}
          onSubmit={save}
          className="merchant-commerce-form"
        >
          <FormField label="Content type" htmlFor={`${id}-kind`}>
            <Select
              id={`${id}-kind`}
              name="kind"
              value={kind}
              disabled={Boolean(revision)}
              onChange={(event) =>
                setKind(event.target.value as StorefrontKind)
              }
            >
              {Object.entries(labels).map(([code, label]) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </Select>
            {revision ? <input type="hidden" name="kind" value={kind} /> : null}
          </FormField>
          <FormField label="Title" htmlFor={`${id}-title`}>
            <Input
              id={`${id}-title`}
              name="title"
              required
              maxLength={100}
              defaultValue={revision?.title}
            />
          </FormField>
          {kind === 'PRODUCT' || kind === 'PROMOTION' ? (
            <>
              <FormField label="Description" htmlFor={`${id}-description`}>
                <Textarea
                  id={`${id}-description`}
                  name="description"
                  maxLength={500}
                  defaultValue={revision?.description}
                />
              </FormField>
              <FormField label="Display order" htmlFor={`${id}-position`}>
                <Input
                  id={`${id}-position`}
                  name="position"
                  type="number"
                  min={0}
                  max={999}
                  defaultValue={revision?.position ?? 0}
                  required
                />
              </FormField>
            </>
          ) : null}
          {kind === 'PRODUCT' ? (
            <FormField
              label="Reference price (optional)"
              htmlFor={`${id}-price`}
            >
              <Input
                id={`${id}-price`}
                name="referencePrice"
                inputMode="decimal"
                defaultValue={revision?.referencePrice ?? ''}
              />
            </FormField>
          ) : null}
          {kind === 'PROMOTION' ? (
            <FormField label="Promotion ends" htmlFor={`${id}-end`}>
              <Input
                id={`${id}-end`}
                name="expiresAt"
                type="datetime-local"
                required
              />
            </FormField>
          ) : null}
          <FormField
            label={revision ? 'Replacement image (optional)' : 'Image'}
            htmlFor={`${id}-image`}
          >
            <Input
              id={`${id}-image`}
              name="file"
              type="file"
              accept="image/png,image/jpeg,image/webp"
              required={!revision}
            />
          </FormField>
          <small>PNG, JPEG or WebP up to 2 MB.</small>
          <div className="merchant-commerce-actions">
            <Button type="submit" disabled={busy}>
              Save draft
            </Button>
            {revision ? (
              <Button
                variant="secondary"
                onClick={() => {
                  setRevision(undefined);
                  setFormVersion((value) => value + 1);
                }}
              >
                Cancel edit
              </Button>
            ) : null}
          </div>
        </form>
      </Card>
      <Card>
        <h2>Your store content</h2>
        {listing.error ? (
          <Alert tone="error">
            {listing.error}{' '}
            <Button variant="ghost" onClick={listing.reload}>
              Retry
            </Button>
          </Alert>
        ) : null}
        {!listing.error && !listing.data ? (
          <p role="status">Loading content…</p>
        ) : null}
        {listing.data?.length === 0 ? <p>No store content yet.</p> : null}
        {listing.data?.map((item) => (
          <article className="merchant-commerce-row" key={item.id}>
            <h3>{item.title}</h3>
            <p>
              {labels[item.kind]} · {states[item.status]}
            </p>
            {item.reviewNote ? <p>{item.reviewNote}</p> : null}
            {preview?.id === item.id ? (
              <img
                className="merchant-commerce-image"
                src={preview.source}
                alt={item.title}
              />
            ) : null}
            <div className="merchant-commerce-actions">
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const { data: image } = await api.get<CommerceEvidenceDto>(
                      `${path}/${item.id}/image`,
                      { marketId },
                    );
                    setPreview({
                      id: item.id,
                      source: `data:${image.type};base64,${image.base64}`,
                    });
                  })
                }
              >
                Preview image
              </Button>
              {item.status === 'DRAFT' ? (
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await api.post(
                        `${path}/${item.id}/submit`,
                        {},
                        { marketId },
                      );
                    }, 'Submitted for review.')
                  }
                >
                  Submit for review
                </Button>
              ) : null}
              {item.status === 'PUBLISHED' || item.status === 'REJECTED' ? (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setKind(item.kind);
                    setRevision(item);
                    setFormVersion((value) => value + 1);
                    document
                      .getElementById(`${id}-kind`)
                      ?.scrollIntoView({ block: 'center' });
                  }}
                >
                  New version
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() =>
                  void run(
                    async () => {
                      await api.post(
                        `${path}/${item.id}/archive`,
                        {},
                        { marketId },
                      );
                    },
                    item.status === 'PUBLISHED'
                      ? 'Removed from the member store page.'
                      : 'Version archived.',
                  )
                }
              >
                {item.status === 'PUBLISHED'
                  ? 'Unpublish'
                  : item.status === 'PENDING'
                    ? 'Withdraw'
                    : 'Archive'}
              </Button>
            </div>
          </article>
        ))}
      </Card>
    </section>
  );
}

function BankAccount({ account }: { account: McpBankDestinationDto }) {
  return (
    <dl className="merchant-application-activity">
      <div>
        <dt>Bank</dt>
        <dd>{account.bankName}</dd>
      </div>
      <div>
        <dt>Account holder</dt>
        <dd>{account.accountName}</dd>
      </div>
      <div>
        <dt>Account number</dt>
        <dd>{account.accountNumber}</dd>
      </div>
      <div>
        <dt>Top-up rate</dt>
        <dd>
          1 {account.currency} = {trimAmount(account.mcpPerCurrencyUnit)} MCP
        </dd>
      </div>
    </dl>
  );
}

export function WalletTopups({
  context,
  onBalanceRefresh,
}: {
  context: Context;
  onBalanceRefresh: () => void;
}) {
  const id = useId();
  const path = `/merchant/branches/${context.branchId}/mcp/bank-topups`;
  const marketId = context.marketId;
  const listing = useListing<{
    destination: McpBankDestinationDto | null;
    items: McpBankTopupDto[];
  }>(path, marketId);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{
    tone: 'success' | 'error';
    text: string;
  }>();
  const attempt = useRef<string | undefined>(undefined);
  const current = listing.data?.destination;
  /**
   * The account the merchant was shown. A refresh never swaps it, because the
   * money may already be on its way there.
   */
  const [shown, setShown] = useState<McpBankDestinationDto>();
  /** The server refused the shown account; cleared by the next good read. */
  const [refused, setRefused] = useState(false);
  /** No clear answer to the last send: only the same request may follow. */
  const [uncertain, setUncertain] = useState(false);
  const destination = shown ?? current;
  const changed =
    shown !== undefined &&
    !uncertain &&
    (refused || (listing.data !== undefined && current?.id !== shown.id));
  const seenCredits = useRef<Set<string> | undefined>(undefined);
  const reloadTopups = listing.reload;

  useEffect(() => {
    if (open && !shown && current) setShown(current);
  }, [open, shown, current]);

  useEffect(() => setRefused(false), [listing.data]);

  function acceptNewAccount() {
    if (!current) return;
    attempt.current = undefined;
    setMessage(undefined);
    setShown(current);
  }

  useEffect(() => {
    if (
      !listing.data?.items.some(
        (item) => item.status === 'PENDING' || item.status === 'VERIFIED',
      )
    )
      return;
    const refresh = () => {
      if (document.visibilityState === 'visible') reloadTopups();
    };
    const interval = window.setInterval(refresh, 15000);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', refresh);
    };
  }, [listing.data, reloadTopups]);

  useEffect(() => {
    if (!listing.data) return;
    const current = new Set(
      listing.data.items
        .filter((item) => item.status === 'COMPLETED')
        .map((item) => item.id),
    );
    const previous = seenCredits.current;
    seenCredits.current = current;
    if (previous && Array.from(current).some((credit) => !previous.has(credit)))
      onBalanceRefresh();
  }, [listing.data, onBalanceRefresh]);

  async function request(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || changed || !destination) return;
    const element = event.currentTarget;
    const form = new FormData(element);
    form.set('destinationId', destination.id);
    attempt.current ??= createIdempotencyKey();
    setBusy(true);
    setMessage(undefined);
    try {
      await api.upload(path, form, {
        marketId,
        idempotencyKey: attempt.current,
      });
      attempt.current = undefined;
      setUncertain(false);
      element.reset();
      // The next top-up starts from the account in use then.
      setShown(undefined);
      setOpen(false);
      setMessage({
        tone: 'success',
        text: 'Transfer submitted for review. Your available MCP has not changed.',
      });
      listing.reload();
    } catch (error) {
      const answered =
        error instanceof ApiError && error.status >= 400 && error.status < 500;
      setUncertain(!answered);
      if (
        error instanceof ApiError &&
        error.body.code === 'MCP_BANK_ACCOUNT_CHANGED'
      ) {
        attempt.current = undefined;
        setRefused(true);
        listing.reload();
      } else
        setMessage({
          tone: 'error',
          text: answered
            ? describeApiError(error).detail
            : 'It is not clear whether iPoint received this top-up. Submit it again without changing anything. It will not be recorded twice.',
        });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="merchant-commerce">
      <h2>Top Up MCP</h2>
      <div className="merchant-commerce-actions">
        <Button
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          aria-controls={`${id}-manual`}
        >
          Manual Top Up
        </Button>
        <Button variant="secondary" disabled>
          Payment Gateway · Coming soon
        </Button>
      </div>
      {listing.error ? (
        <Alert tone="error">
          {listing.error}{' '}
          <Button variant="ghost" onClick={listing.reload}>
            Retry
          </Button>
        </Alert>
      ) : null}
      {message ? <Alert tone={message.tone}>{message.text}</Alert> : null}
      {open ? (
        <div id={`${id}-manual`}>
          {destination ? (
            <>
              {changed ? (
                <Alert
                  tone="error"
                  title={
                    current || refused
                      ? 'The receiving account has changed'
                      : 'Top-ups are not available right now'
                  }
                >
                  <p>
                    This top-up has not been sent. If you already transferred
                    money to {shown.bankName}, account {shown.accountNumber}, do
                    not transfer it again. Contact iPoint first.
                  </p>
                  {refused ? (
                    <p>Reading the current account…</p>
                  ) : current ? (
                    <>
                      <p>Check the new account and top-up rate:</p>
                      <BankAccount account={current} />
                      <Button type="button" onClick={acceptNewAccount}>
                        Use the new account
                      </Button>
                    </>
                  ) : (
                    <>
                      <p>This market has no receiving account now.</p>
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={listing.reload}
                      >
                        Check again
                      </Button>
                    </>
                  )}
                </Alert>
              ) : (
                <>
                  <h3>Bank transfer details</h3>
                  <BankAccount account={destination} />
                  <p>
                    Submit only a transfer you made to this account. If you used
                    an earlier account, contact iPoint first.
                  </p>
                </>
              )}
              <form
                className="merchant-commerce-form"
                onSubmit={(event) => void request(event)}
                onChange={() => {
                  attempt.current = undefined;
                  setUncertain(false);
                }}
              >
                <FormField
                  label={`Amount (${destination.currency})`}
                  htmlFor={`${id}-amount`}
                >
                  <Input
                    id={`${id}-amount`}
                    name="amount"
                    inputMode="decimal"
                    required
                  />
                </FormField>
                <FormField
                  label="Bank transaction reference"
                  htmlFor={`${id}-reference`}
                >
                  <Input
                    id={`${id}-reference`}
                    name="bankReference"
                    required
                    minLength={4}
                    maxLength={100}
                  />
                </FormField>
                <FormField label="Transfer receipt" htmlFor={`${id}-receipt`}>
                  <Input
                    id={`${id}-receipt`}
                    name="file"
                    type="file"
                    accept="image/png,image/jpeg,image/webp,application/pdf"
                    required
                  />
                </FormField>
                <small>PNG, JPEG, WebP or PDF up to 5 MB.</small>
                <Button type="submit" disabled={busy || changed}>
                  Submit bank transfer
                </Button>
              </form>
            </>
          ) : (
            <p>
              {listing.data
                ? 'You cannot top up right now because this market has no receiving account. Do not transfer money to an earlier account. Contact iPoint if you need help.'
                : listing.error
                  ? 'The receiving account could not be loaded.'
                  : 'Loading bank transfer instructions…'}
            </p>
          )}
        </div>
      ) : null}
      <div className="merchant-commerce-actions">
        <h3>Top-up history</h3>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            listing.reload();
            onBalanceRefresh();
          }}
        >
          Refresh balance and status
        </Button>
      </div>
      {listing.data?.items.length === 0 ? <p>No top-up requests yet.</p> : null}
      {listing.data?.items.map((item) => (
        <article className="merchant-commerce-row" key={item.id}>
          <strong>
            {money(item.currency, item.amount)} · {trimAmount(item.mcpAmount)}{' '}
            MCP
          </strong>
          <p>{states[item.status]}</p>
          {item.reviewNote ? <p>{item.reviewNote}</p> : null}
          {item.status === 'NEEDS_INFO' ? (
            <p>
              Submit a new request with the corrected evidence. No MCP has been
              credited.
            </p>
          ) : null}
        </article>
      ))}
    </Card>
  );
}
