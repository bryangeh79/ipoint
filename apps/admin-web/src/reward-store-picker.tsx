import type { AdminMerchantListItemDto } from '@ipoint/api-client';
import { Button, FormField, Input, Select } from '@ipoint/ui';
import { useState } from 'react';
import { adminMerchantApi } from './admin-api.js';
import { describeRewardReadError } from './reward-config-model.js';

export interface RewardStore {
  id: string;
  name: string;
}

const pageSize = 20;

/** Finds one store of the selected market by name. */
export function RewardStorePicker({
  marketId,
  store,
  onChange,
}: {
  marketId: string;
  store: RewardStore | null;
  onChange: (store: RewardStore | null) => void;
}) {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<AdminMerchantListItemDto[]>([]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  // The search results are lost when the form reloads; the choice is not.
  const chosenOnly =
    store !== null && !found.some((item) => item.branch_id === store.id);

  async function search() {
    if (!query.trim() || busy) return;
    setBusy(true);
    setNote('');
    setFound([]);
    onChange(null);
    try {
      const { items } = await adminMerchantApi.merchantList(marketId, {
        query: query.trim(),
        limit: pageSize,
        offset: 0,
      });
      setFound(items);
      if (items.length === 0) setNote('No store in this market matches.');
      else if (items.length === pageSize)
        setNote(`Showing the first ${pageSize} stores. Type more to narrow.`);
    } catch (error: unknown) {
      setNote(`Stores not loaded. ${describeRewardReadError(error).title}.`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <FormField label="Find a store" htmlFor="reward-store-query">
        <Input
          id="reward-store-query"
          aria-label="Find a store"
          placeholder="Store name"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void search();
          }}
        />
      </FormField>
      <Button
        variant="secondary"
        disabled={busy || !query.trim()}
        onClick={() => void search()}
      >
        Search stores
      </Button>
      {note ? (
        <p className="admin-reward-muted" role="status">
          {note}
        </p>
      ) : null}
      {found.length > 0 || store ? (
        <FormField
          label="Store"
          htmlFor="reward-store"
          hint="This rate replaces the package rate at this store, up to the package maximum."
        >
          <Select
            id="reward-store"
            aria-label="Store"
            value={store?.id ?? ''}
            onChange={(event) => {
              if (store && event.target.value === store.id) return;
              const item = found.find(
                (candidate) => candidate.branch_id === event.target.value,
              );
              onChange(item ? { id: item.branch_id, name: item.name } : null);
            }}
          >
            <option value="">Choose a store</option>
            {chosenOnly ? <option value={store.id}>{store.name}</option> : null}
            {found.map((item) => (
              <option key={item.branch_id} value={item.branch_id}>
                {item.name} ({item.merchant_id}, {item.status})
              </option>
            ))}
          </Select>
        </FormField>
      ) : null}
    </>
  );
}
