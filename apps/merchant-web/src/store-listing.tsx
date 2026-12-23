import { ApiError, type MerchantListingDto } from '@ipoint/api-client';
import { Button, Card } from '@ipoint/ui';
import { CircleCheck } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { api } from './api/client';
import { StoreDetailsHint } from './store-details';

export type StoreListingPage =
  | 'verification'
  | 'ads'
  | 'packages'
  | 'mcp'
  | 'store-details';

interface Step {
  text: string;
  page?: StoreListingPage;
}

const pageLinks: Record<StoreListingPage, string> = {
  verification: 'Open verification',
  ads: 'Open store content',
  packages: 'Open packages',
  mcp: 'Open MCP',
  'store-details': 'Open store details',
};

const suspended: Step = {
  text: 'Your store is suspended. Contact iPoint to ask what is needed.',
};
const closed: Step = {
  text: 'Your store is closed or being closed. Contact iPoint if this is wrong.',
};
/** What an inactive store has to do next, when its status is known. */
const inactiveSteps: Record<string, Step> = {
  PENDING_APPLICATION: {
    text: 'Your business application is not approved yet. Check it under Verification.',
    page: 'verification',
  },
  PENDING_KYC: {
    text: 'Your KYC verification is not approved yet. Check it under Verification.',
    page: 'verification',
  },
  PENDING_MCP: {
    text: 'Your store has no MCP yet. It becomes active when your first top-up is credited.',
    page: 'mcp',
  },
  SUSPENDED: suspended,
  CLOSURE_PENDING: closed,
  CLOSED: closed,
};
const inactive: Step = {
  text: 'Your store is not active. Check your application and KYC under Verification. If both are approved, contact iPoint.',
  page: 'verification',
};

/** Plain-word steps for the merchant. Only iPoint can list a store (D-098). */
function nextSteps(listing: MerchantListingDto, storeStatus?: string): Step[] {
  // A newer server may send reasons this version does not know.
  const reasons = new Set<string>(listing.reasons);
  const steps: Step[] = [];
  if (reasons.delete('STORE_NOT_ACTIVE'))
    steps.push(inactiveSteps[storeStatus ?? ''] ?? inactive);
  if (reasons.delete('STORE_PAGE_NOT_APPROVED'))
    steps.push({
      text: 'Your store page has no approved content. Add a logo, cover image, product or promotion and submit it for review. If you already did, wait for the review.',
      page: 'ads',
    });
  if (reasons.delete('NO_ACTIVE_PACKAGE'))
    steps.push({
      text: 'Your store has no service fee package in effect. If a package is paused, resume it. Otherwise contact iPoint.',
      page: 'packages',
    });
  const notListed = reasons.delete('NOT_LISTED_YET');
  const unlisted = reasons.delete('UNLISTED');
  if (reasons.size > 0 || listing.reasons.length === 0)
    steps.push({
      text: 'Something else still needs attention. Contact iPoint to find out what is missing.',
    });
  if (unlisted)
    steps.push({
      text: 'iPoint took your store off the member list. Contact iPoint to ask about listing it again.',
    });
  else if (notListed)
    steps.push({
      text: !listing.can_be_listed
        ? 'After that, iPoint can list your store.'
        : steps.length > 0
          ? 'Your store is also waiting for iPoint to list it.'
          : 'Your store is ready and is waiting for iPoint to list it. There is nothing you need to do now.',
    });
  return steps;
}

/**
 * Whether members can find the store, and what is still missing. It loads on
 * its own, so a failure here never blocks the page or checkout.
 */
export function StoreListingStatus({
  context,
  storeStatus,
  currentPage,
  onNavigate,
}: {
  context: { branchId: string; marketId: string };
  storeStatus?: string;
  /** The page this is shown on, which needs no link to itself. */
  currentPage?: StoreListingPage;
  onNavigate: (page: StoreListingPage) => void;
}) {
  const headingId = useId();
  const { branchId, marketId } = context;
  const [listing, setListing] = useState<MerchantListingDto>();
  const [error, setError] = useState<unknown>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setListing(undefined);
    setError(undefined);
    api
      .request<MerchantListingDto>(`/merchant/branches/${branchId}/listing`, {
        marketId,
      })
      .then((value) => {
        if (active) setListing(value);
      })
      .catch((caught: unknown) => {
        if (active) setError(caught);
      });
    return () => {
      active = false;
    };
  }, [branchId, marketId, attempt]);

  // Only the store owner can read this. For others it is simply not shown.
  if (error instanceof ApiError && error.status === 403) return null;

  const visible = listing?.visible_to_members === true;
  const title = !listing
    ? 'Store listing'
    : visible
      ? 'Members can find your store'
      : listing.reasons.includes('NOT_LISTED_YET')
        ? 'Members cannot find your store yet'
        : 'Members cannot find your store right now';
  return (
    <Card
      className={`merchant-listing${visible ? ' merchant-listing--visible' : ''}`}
      aria-labelledby={headingId}
    >
      <h2 id={headingId}>
        {visible ? <CircleCheck size={22} aria-hidden="true" /> : null}
        {title}
      </h2>
      {error ? (
        <>
          <p role="status">
            We could not check whether members can find your store.
          </p>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setAttempt((value) => value + 1)}
          >
            Try again
          </Button>
        </>
      ) : !listing ? (
        <p role="status">Checking whether members can find your store…</p>
      ) : visible ? (
        <p>Your store is listed in the iPoint member app.</p>
      ) : (
        <ul>
          {nextSteps(listing, storeStatus).map(({ text, page }) => (
            <li key={text}>
              <span>{text}</span>
              {page && page !== currentPage ? (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => onNavigate(page)}
                >
                  {pageLinks[page]}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <StoreDetailsHint
        context={context}
        onOpen={() => onNavigate('store-details')}
      />
    </Card>
  );
}
