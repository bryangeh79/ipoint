import {
  ApiError,
  type MerchantTransactionConfirmDto,
} from '@ipoint/api-client';
import { Alert, Button, Card } from '@ipoint/ui';
import { useState } from 'react';
import { money } from './amount';
import { merchantTransactionApi } from './api/client';

/**
 * A sale whose confirmation was sent but whose answer has not arrived. It is
 * kept so that a reload cannot lose it and lead to a second sale. The quote
 * reference and key are useless without a signed-in account of the same store,
 * and nothing about the member is stored.
 */
export interface UnfinishedSale {
  branchId: string;
  previewSessionId: string;
  key: string;
  amount: string;
  currency: string;
  startedAt: string;
}

const storageKey = 'ipoint.merchant.unfinished-sales';
const keepForMs = 7 * 24 * 60 * 60 * 1000;

function readAll(): UnfinishedSale[] {
  try {
    const sales: unknown = JSON.parse(
      window.localStorage.getItem(storageKey) ?? '[]',
    );
    if (!Array.isArray(sales)) return [];
    return (sales as UnfinishedSale[]).filter(
      (sale) => Date.now() - Date.parse(sale.startedAt) < keepForMs,
    );
  } catch {
    return [];
  }
}

function writeAll(sales: UnfinishedSale[]): void {
  try {
    if (sales.length === 0) window.localStorage.removeItem(storageKey);
    else window.localStorage.setItem(storageKey, JSON.stringify(sales));
  } catch {
    // Storage is blocked. The sale itself is still protected by its key.
  }
}

const others = (previewSessionId: string) =>
  readAll().filter((sale) => sale.previewSessionId !== previewSessionId);

export function unfinishedSales(branchId: string): UnfinishedSale[] {
  return readAll().filter((sale) => sale.branchId === branchId);
}

export function rememberSale(sale: UnfinishedSale): void {
  writeAll([...others(sale.previewSessionId), sale]);
}

export function forgetSale(previewSessionId: string): void {
  writeAll(others(previewSessionId));
}

export function onUnfinishedSalesChange(listener: () => void): () => void {
  const changed = (event: StorageEvent) => {
    if (event.key === storageKey) listener();
  };
  window.addEventListener('storage', changed);
  return () => window.removeEventListener('storage', changed);
}

/**
 * Refusals that prove the sale was never recorded: the server looks for an
 * earlier result of the same key before it checks any of these.
 */
const notRecordedCodes = new Set([
  'TRANSACTION_PREVIEW_EXPIRED',
  'TRANSACTION_PREVIEW_INVALID_STATE',
  'TRANSACTION_QUOTE_LIMITS_CHANGED',
  'TRANSACTION_MERCHANT_INACTIVE',
  'TRANSACTION_MEMBER_INACTIVE',
  'TRANSACTION_MCP_ACCOUNT_MISSING',
  'TRANSACTION_INSUFFICIENT_MCP',
]);

export function provesNotRecorded(error: unknown): boolean {
  return (
    error instanceof ApiError && notRecordedCodes.has(error.body.code ?? '')
  );
}

/** Lets the cashier settle a sale before a new one can be started. */
export function UnfinishedSaleNotice({
  sale,
  onRecorded,
  onNotRecorded,
  onDismiss,
}: {
  sale: UnfinishedSale;
  onRecorded: (confirmed: MerchantTransactionConfirmDto) => void;
  onNotRecorded: () => void;
  onDismiss: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  const finish = async () => {
    setPending(true);
    setFailed(false);
    try {
      const confirmed = await merchantTransactionApi.confirm(
        sale.previewSessionId,
        {},
        sale.key,
      );
      forgetSale(sale.previewSessionId);
      onRecorded(confirmed);
    } catch (error) {
      if (provesNotRecorded(error)) {
        forgetSale(sale.previewSessionId);
        onNotRecorded();
        return;
      }
      setFailed(true);
      setPending(false);
    }
  };

  return (
    <Card className="merchant-unfinished-sale" data-testid="unfinished-sale">
      <h2>Do not charge this member again yet</h2>
      <p>
        The sale of <strong>{money(sale.currency, sale.amount)}</strong> from{' '}
        {new Date(sale.startedAt).toLocaleString()} was sent, but its result did
        not arrive. It may already be recorded.
      </p>
      <p>
        Finish this sale to see its receipt. If it was not recorded yet, it is
        recorded now. It is never recorded twice.
      </p>
      {failed ? (
        <Alert tone="error" title="Still no result">
          Check the connection and try again, or look for the sale in
          Transactions.
        </Alert>
      ) : null}
      <div className="merchant-commerce-actions">
        <Button onClick={() => void finish()} disabled={pending}>
          {pending ? 'Checking…' : 'Finish this sale'}
        </Button>
        <Button variant="secondary" onClick={onDismiss} disabled={pending}>
          Close, I checked Transactions
        </Button>
      </div>
    </Card>
  );
}
