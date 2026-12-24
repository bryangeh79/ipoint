import type {
  MerchantRegistrationMarketDto,
  MerchantStoreDto,
} from '@ipoint/api-client';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  FormField,
  PageHeader,
  Select,
  Skeleton,
} from '@ipoint/ui';
import { ChevronRight, Store } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { merchantStoresApi } from './api/client';
import { unfinishedSales } from './unfinished-sales';

const statuses: Record<string, string> = {
  PENDING_APPLICATION: 'Not active yet',
  PENDING_KYC: 'Not active yet',
  PENDING_MCP: 'Not active yet',
  SUSPENDED: 'Suspended',
  CLOSURE_PENDING: 'Being closed',
  CLOSED: 'Closed',
};

/** The open store, always in sight. Only a second store makes it a button. */
export function CurrentStore({
  store,
  several,
  onChange,
}: {
  store: MerchantStoreDto;
  several: boolean;
  onChange: () => void;
}) {
  const content = (
    <>
      <Store size={16} aria-hidden="true" />
      <span>{store.name}</span>
    </>
  );
  return several ? (
    <button
      type="button"
      className="merchant-current-store"
      aria-label={`Store: ${store.name}. Change store`}
      title={store.name}
      onClick={onChange}
    >
      {content}
      <ChevronRight size={16} aria-hidden="true" />
    </button>
  ) : (
    <span className="merchant-current-store" title={store.name}>
      {content}
    </span>
  );
}

/**
 * Shown when no store is open yet, and to change store. The list comes from
 * the server for the signed-in account, so there is nothing to type in.
 */
export function StoreChooser({
  stores,
  failed,
  current,
  onChoose,
  onRetry,
  onSignOut,
}: {
  stores?: MerchantStoreDto[];
  failed: boolean;
  current?: string;
  onChoose: (store: MerchantStoreDto) => void;
  onRetry: () => void;
  onSignOut: () => void;
}) {
  const signOut = (
    <Button variant="secondary" onClick={onSignOut}>
      Sign out
    </Button>
  );
  if (failed)
    return (
      <EmptyState
        title="Your stores could not be loaded"
        description="You are signed in. Check the connection and try again."
        action={
          <div className="merchant-commerce-actions">
            <Button onClick={onRetry}>Try again</Button>
            {signOut}
          </div>
        }
      />
    );
  if (!stores)
    return (
      <div role="status" aria-label="Loading your stores">
        <Skeleton height={180} />
      </div>
    );
  if (stores.length === 0)
    return (
      <EmptyState
        title="This account has no store"
        description="You are signed in, but this account cannot open any store. If you expected one, check that you used the right email, or contact iPoint."
        action={
          <div className="merchant-commerce-actions">
            <Button onClick={onRetry}>Check again</Button>
            {signOut}
          </div>
        }
      />
    );
  return (
    <section className="merchant-stores">
      <PageHeader
        title="Choose a store"
        description="Everything you do next, sales included, belongs to the store you open."
      />
      <Card>
        <ul>
          {stores.map((store) => (
            <li key={store.branch_id}>
              <button
                type="button"
                aria-current={store.branch_id === current ? true : undefined}
                onClick={() => onChoose(store)}
              >
                <span>
                  <strong>{store.name}</strong>
                  <small>
                    {store.merchant_id} · {store.market_name}
                    {store.access === 'sales' ? ' · Sales only' : ''}
                  </small>
                  {unfinishedSales(store.branch_id).length > 0 ? (
                    <small className="merchant-stores-warning">
                      Has a sale without a result
                    </small>
                  ) : null}
                </span>
                {store.branch_id === current ? (
                  <Badge tone="success">Open now</Badge>
                ) : store.status !== 'ACTIVE' ? (
                  <Badge tone="warning">
                    {statuses[store.status] ?? 'Not active'}
                  </Badge>
                ) : null}
                <ChevronRight size={18} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      </Card>
      {signOut}
    </section>
  );
}

/** Markets by name for the registration form; a single one is filled in. */
export function RegistrationMarketField({ version }: { version: number }) {
  const id = useId();
  const [markets, setMarkets] = useState<MerchantRegistrationMarketDto[]>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [choice, setChoice] = useState('');
  useEffect(() => {
    let active = true;
    setFailed(false);
    merchantStoresApi
      .listRegistrationMarkets()
      .then((items) => {
        if (active) setMarkets(items);
      })
      .catch(() => {
        if (!active) return;
        setMarkets(undefined);
        setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [version, attempt]);
  const only = markets?.length === 1 ? markets[0]!.id : '';
  const value = markets?.some((market) => market.id === choice) ? choice : only;
  return (
    <>
      <FormField label="Market" htmlFor={id}>
        <Select
          id={id}
          name="marketId"
          required
          value={value}
          onChange={(event) => setChoice(event.target.value)}
        >
          <option value="" disabled>
            {failed
              ? 'Markets could not be loaded'
              : !markets
                ? 'Loading markets…'
                : markets.length === 0
                  ? 'No market is open for registration'
                  : 'Choose a market'}
          </option>
          {markets?.map((market) => (
            <option key={market.id} value={market.id}>
              {market.name}
            </option>
          ))}
        </Select>
      </FormField>
      {failed ? (
        <Alert tone="error" title="Markets could not be loaded">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => setAttempt((current) => current + 1)}
          >
            Load markets again
          </Button>
        </Alert>
      ) : null}
    </>
  );
}
