import type { MerchantStoreDto } from '@ipoint/api-client';
import { api, merchantStoresApi } from './api/client';

export interface MerchantContext {
  branchId: string;
  marketId: string;
}

/*
 * What this browser remembers between page loads. None of it is a credential:
 * the sign-in itself lives in a cookie that page scripts cannot read.
 */
const contextKey = 'ipoint.merchant.context';
const pageKey = 'ipoint.merchant.page';
const accountKey = 'ipoint.merchant.account';

function read(storage: 'localStorage' | 'sessionStorage', key: string) {
  try {
    return window[storage].getItem(key);
  } catch {
    return null;
  }
}

function write(
  storage: 'localStorage' | 'sessionStorage',
  key: string,
  value: string | null,
) {
  try {
    if (value === null) window[storage].removeItem(key);
    else window[storage].setItem(key, value);
  } catch {
    // Storage is blocked. The app still works until the next page load.
  }
}

function parseContext(value: string | null): MerchantContext | undefined {
  try {
    const { branchId, marketId } = JSON.parse(
      value ?? '{}',
    ) as Partial<MerchantContext>;
    return typeof branchId === 'string' && typeof marketId === 'string'
      ? { branchId, marketId }
      : undefined;
  } catch {
    return undefined;
  }
}

/** This tab's store first, then the one used last in any tab. */
function savedContexts(): MerchantContext[] {
  const own = parseContext(read('sessionStorage', contextKey));
  const last = parseContext(read('localStorage', contextKey));
  if (!own) return last ? [last] : [];
  return last &&
    (last.branchId !== own.branchId || last.marketId !== own.marketId)
    ? [own, last]
    : [own];
}

/** Only identifiers are kept, so a store name never outlives the sign-in. */
export function rememberStore(store: MerchantStoreDto): void {
  const value = JSON.stringify({
    branchId: store.branch_id,
    marketId: store.market_id,
  });
  write('sessionStorage', contextKey, value);
  write('localStorage', contextKey, value);
}

export function savedPage(): string | null {
  return read('sessionStorage', pageKey);
}

export function savePage(page: string | null): void {
  write('sessionStorage', pageKey, page);
}

/** Tells the other tabs who is signed in now, or that nobody is. */
export function announceAccount(accountId: string | null): void {
  write('localStorage', accountKey, accountId);
}

/** Runs when another tab signs out or signs in as someone else. */
export function onOtherTabAccountChange(
  listener: (accountId: string | null) => void,
): () => void {
  const changed = (event: StorageEvent) => {
    if (event.key === accountKey && event.newValue !== event.oldValue)
      listener(event.newValue);
  };
  window.addEventListener('storage', changed);
  return () => window.removeEventListener('storage', changed);
}

/**
 * What the server lets this account do in the store: `full` for the owner and
 * `sales` for other staff. It decides which pages are offered; the server
 * still checks every request.
 */
export type StoreAccess = MerchantStoreDto['access'];

export interface AccountStores {
  /** Every store the signed-in account can open. */
  stores: MerchantStoreDto[];
  /** Missing when there is none, or when the user has to choose. */
  store?: MerchantStoreDto;
}

/**
 * Asks the server for the stores of this account and picks the one to open:
 * the preferred one, then the one used last here, then the only one. A store
 * remembered from another account is never opened, because it has to be in the
 * list. Throws when there is no answer.
 */
export async function loadStores(preferred?: string): Promise<AccountStores> {
  const stores = await merchantStoresApi.listStores();
  const wanted = [
    preferred,
    ...savedContexts().map(({ branchId }) => branchId),
  ];
  const store =
    wanted
      .map((id) => stores.find(({ branch_id }) => branch_id === id))
      .find(Boolean) ?? (stores.length === 1 ? stores[0] : undefined);
  return { stores, store };
}

export type SessionStart =
  | { state: 'signed-out' }
  | { state: 'unavailable' }
  | ({ state: 'restored' } & AccountStores);

/** Restores the sign-in and the store after a page load. */
export async function startSession(): Promise<SessionStart> {
  const restored = await api.restoreSession();
  if (restored !== 'restored') return { state: restored };
  try {
    return { state: 'restored', ...(await loadStores()) };
  } catch {
    // The sign-in may also have ended while the stores were being read.
    return { state: api.tokens ? 'unavailable' : 'signed-out' };
  }
}
