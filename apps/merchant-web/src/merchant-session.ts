import { ApiError } from '@ipoint/api-client';
import { api, merchantTransactionApi } from './api/client';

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

export function savedContext(): MerchantContext | undefined {
  return savedContexts()[0];
}

function saveContext(context: MerchantContext): void {
  const value = JSON.stringify(context);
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
 * What the server lets this account do in the store. It decides which pages are
 * offered; the server still checks every request.
 */
export type StoreAccess =
  /** The store owner: every page. */
  | 'full'
  /** Cashiers and other staff: sales only. */
  | 'sales';

export interface OpenStore {
  context: MerchantContext;
  access: StoreAccess;
}

/** The answer is a refusal, not a lost connection or a busy server. */
function isRefusal(error: unknown): error is ApiError {
  return (
    error instanceof ApiError && [400, 403, 404, 422].includes(error.status)
  );
}

/**
 * Asks the server whether the signed-in account may open this store. Throws
 * when there is no answer, because that says nothing about the access.
 */
async function storeAccess({
  branchId,
  marketId,
}: MerchantContext): Promise<StoreAccess | undefined> {
  try {
    await api.request(
      `/merchant/branches/${encodeURIComponent(branchId)}/profile`,
      { marketId },
    );
    return 'full';
  } catch (error) {
    if (!isRefusal(error)) throw error;
    if (error.body.code !== 'MERCHANT_OWNERSHIP_DENIED') return undefined;
  }
  // Cashiers cannot read the profile, but can work with the store's sales.
  try {
    await merchantTransactionApi.list({ branchId, limit: 1 });
    return 'sales';
  } catch (error) {
    if (!isRefusal(error)) throw error;
    return undefined;
  }
}

/** Remembers the store only once the server allows this account to open it. */
export async function openStore(
  context: MerchantContext,
): Promise<OpenStore | undefined> {
  const access = await storeAccess(context);
  if (!access) return undefined;
  saveContext(context);
  return { context, access };
}

export type SessionStart =
  | { state: 'signed-out' }
  | { state: 'unavailable' }
  /** `store` is missing when the account cannot open the saved store. */
  | { state: 'restored'; store?: OpenStore; refused: boolean };

/** Restores the sign-in and the store after a page load. */
export async function startSession(): Promise<SessionStart> {
  const restored = await api.restoreSession();
  if (restored !== 'restored') return { state: restored };
  const contexts = savedContexts();
  try {
    for (const context of contexts) {
      const store = await openStore(context);
      if (store) return { state: 'restored', store, refused: false };
    }
  } catch {
    // The sign-in may also have ended while the store was being checked.
    return { state: api.tokens ? 'unavailable' : 'signed-out' };
  }
  write('sessionStorage', contextKey, null);
  write('localStorage', contextKey, null);
  return { state: 'restored', refused: contexts.length > 0 };
}
