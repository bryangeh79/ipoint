import {
  ApiError,
  describeApiError,
  type MerchantStoreDetailsDto,
  type StoreDetailsDto,
  type StoreDetailsReviewItemDto,
} from '@ipoint/api-client';
import { Alert, Badge, Button, Card, FormField, Textarea } from '@ipoint/ui';
import { useCallback, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { adminStoreDetailsApi } from './admin-api.js';
import { formatMerchantTimestamp } from './merchant-model.js';
import {
  canPerformSensitiveAdminWrite,
  useAdminWriteEnvironment,
} from './pwa-policy.js';
import { useLoaded } from './use-loaded.js';

/** Category, way of selling and map location of a store (D-099). */

const PAGE_SIZE = 100;
const modes = { in_store: 'In store', online: 'Online', both: 'Both' };

/** Coordinates stay text: no outside map service is connected. */
function rows(details: StoreDetailsDto): Array<[string, string]> {
  const { category, business_mode: mode, coordinates: place } = details;
  return [
    ['Category', category?.name ?? 'Not given'],
    ['Sells', mode ? modes[mode] : 'Not given'],
    [
      'Map location',
      place
        ? `Latitude ${place.latitude}, longitude ${place.longitude}`
        : mode === 'online'
          ? 'Not needed for an online store'
          : 'Not given',
    ],
  ];
}

/** What members cannot do yet because a detail is missing. */
export function missingStoreDetails(details: StoreDetailsDto): string[] {
  return [
    details.category
      ? ''
      : 'Category is missing, so members do not find it when they choose a category.',
    details.business_mode
      ? ''
      : 'Online or in store is missing, so members do not find it with that filter.',
    details.coordinates || details.business_mode === 'online'
      ? ''
      : 'Map location is missing, so it does not appear in Nearby.',
  ].filter(Boolean);
}

export function StoreDetailsCard({
  marketId,
  details,
  canReview,
}: {
  marketId: string;
  details: MerchantStoreDetailsDto;
  canReview: boolean;
}) {
  const missing = missingStoreDetails(details.approved);
  const last = details.latest_request;
  return (
    <Card className="admin-merchant-section">
      <h2>Store details</h2>
      <dl
        className="admin-merchant-definition"
        aria-label="Details members see now"
      >
        {rows(details.approved).map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {missing.length ? (
        <>
          <ul aria-label="Missing store details">
            {missing.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
          <p>
            This does not stop the store from being listed. The merchant fills
            in the details in the Merchant app.
          </p>
        </>
      ) : null}
      {last?.status === 'PENDING' ? (
        <p>
          A change sent on {formatMerchantTimestamp(last.submitted_at)} is
          waiting for review.{' '}
          {canReview ? (
            <Link to={`/admin/${marketId}/storefront-review`}>
              Open Store content review
            </Link>
          ) : null}
        </p>
      ) : null}
      {last?.status === 'REJECTED' ? (
        <p>The last change was rejected: {last.review_note}</p>
      ) : null}
    </Card>
  );
}

/** The request can no longer be decided here, so it leaves the list. */
const gone: Record<string, string> = {
  MERCHANT_STORE_DETAILS_ALREADY_REVIEWED:
    'Someone else already made a different decision about these details. Your decision was not saved, and the list was reloaded.',
  MERCHANT_STORE_DETAILS_NOT_FOUND:
    'These details are no longer available in this market. Nothing was saved, and the list was reloaded.',
};

export function StoreDetailsReview({
  marketId,
  refreshes,
}: {
  marketId: string;
  /** Raised by the Refresh button of the page. */
  refreshes: number;
}) {
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [handled, setHandled] = useState<string[]>([]);
  const [message, setMessage] = useState<{
    tone: 'error' | 'success';
    text: string;
  }>();
  const writable = canPerformSensitiveAdminWrite(useAdminWriteEnvironment());
  const { data, error, reload } = useLoaded(
    useCallback(
      () =>
        adminStoreDetailsApi.listStoreDetailsRequests(
          marketId,
          page * PAGE_SIZE,
        ),
      // A new refresh count loads the same page again.
      [marketId, page, refreshes],
    ),
  );
  const items = data?.items.filter(({ id }) => !handled.includes(id));

  async function review(
    item: StoreDetailsReviewItemDto,
    decision: 'APPROVE' | 'REJECT',
    reason: string,
  ) {
    if (busy || !writable) return;
    setBusy(true);
    setMessage(undefined);
    try {
      await adminStoreDetailsApi.reviewStoreDetails(
        marketId,
        item.id,
        decision === 'APPROVE' ? { decision } : { decision, reason },
      );
      setMessage({
        tone: 'success',
        text:
          decision === 'APPROVE'
            ? `The details of ${item.branch_name} were approved. Members see them now.`
            : `The details of ${item.branch_name} were rejected. The merchant can read your reason.`,
      });
      setHandled((before) => [...before, item.id]);
      // The first page always holds what waits longest.
      setPage(0);
    } catch (reviewError) {
      const code =
        reviewError instanceof ApiError ? reviewError.body.code : undefined;
      const text = gone[code ?? ''];
      if (text) setHandled((before) => [...before, item.id]);
      setMessage({
        tone: 'error',
        text: text ?? describeApiError(reviewError).detail,
      });
    } finally {
      setBusy(false);
      reload();
    }
  }

  return (
    <section className="commerce-queue" aria-labelledby="store-details-title">
      <h2 id="store-details-title">Store details</h2>
      <p>
        Members use these details in Nearby and the store filters. The current
        details stay visible until a change is approved.
      </p>
      {writable ? null : (
        <Alert tone="info" title="View only">
          Reviewing store details needs the Admin website on a computer.
        </Alert>
      )}
      {message ? <Alert tone={message.tone}>{message.text}</Alert> : null}
      {error ? (
        <Alert tone="error">{describeApiError(error).detail}</Alert>
      ) : null}
      {!items && !error ? <p role="status">Loading store details…</p> : null}
      {items?.length === 0 ? (
        <Card>No store details are waiting for review.</Card>
      ) : null}
      {items?.map((item) => (
        <ReviewCard
          key={item.id}
          item={item}
          disabled={busy || !writable}
          onReview={(decision, reason) => void review(item, decision, reason)}
        />
      ))}
      {data && (page > 0 || data.total > PAGE_SIZE) ? (
        <nav
          aria-label="Store details pages"
          className="commerce-queue-actions"
        >
          <Button
            size="sm"
            variant="secondary"
            disabled={!page || busy}
            onClick={() => setPage((value) => value - 1)}
          >
            Previous page
          </Button>
          <span>
            Page {page + 1}, {data.total} waiting
          </span>
          <Button
            size="sm"
            variant="secondary"
            disabled={(page + 1) * PAGE_SIZE >= data.total || busy}
            onClick={() => setPage((value) => value + 1)}
          >
            Next page
          </Button>
        </nav>
      ) : null}
    </section>
  );
}

function ReviewCard({
  item,
  disabled,
  onReview,
}: {
  item: StoreDetailsReviewItemDto;
  disabled: boolean;
  onReview: (decision: 'APPROVE' | 'REJECT', reason: string) => void;
}) {
  const id = useId();
  const [reason, setReason] = useState('');
  const now = rows(item.approved);
  return (
    <Card className="commerce-queue-card">
      <h3 id={`${id}-name`}>{item.branch_name}</h3>
      <p>Sent {formatMerchantTimestamp(item.submitted_at)}</p>
      <table className="admin-store-details" aria-labelledby={`${id}-name`}>
        <thead>
          <tr>
            <th scope="col">Detail</th>
            <th scope="col">Members see now</th>
            <th scope="col">Sent for review</th>
          </tr>
        </thead>
        <tbody>
          {rows(item.requested).map(([label, value], index) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              <td>{now[index]![1]}</td>
              <td>
                {value}{' '}
                {value === now[index]![1] ? null : (
                  <Badge tone="warning">Changed</Badge>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <FormField
        label="Reason for rejecting"
        hint="Needed to reject. The merchant can read it."
        htmlFor={id}
      >
        <Textarea
          id={id}
          value={reason}
          maxLength={500}
          disabled={disabled}
          onChange={(event) => setReason(event.target.value)}
        />
      </FormField>
      <div className="commerce-queue-actions">
        <Button disabled={disabled} onClick={() => onReview('APPROVE', '')}>
          Approve details
        </Button>
        <Button
          variant="secondary"
          disabled={disabled || !reason.trim()}
          onClick={() => onReview('REJECT', reason.trim())}
        >
          Reject details
        </Button>
      </div>
    </Card>
  );
}
