import {
  ApiError,
  type AdminAuditTransactionSummaryDto,
} from '@ipoint/api-client';
import { Button, Card, FormField, Input } from '@ipoint/ui';
import { useEffect, useId, useState } from 'react';
import { adminAuditOpsApi } from './admin-api.js';

const refundLabels: Record<
  AdminAuditTransactionSummaryDto['refundStatus'],
  string
> = {
  NONE: 'No refund',
  REQUESTED: 'Refund requested',
  REFUNDED: 'Refund completed',
  REJECTED: 'Refund declined',
  UNAVAILABLE: 'Temporarily unavailable',
};

export function FinanceReceiptLookup({ marketId }: { marketId: string }) {
  const [input, setInput] = useState('');
  const [submitted, setSubmitted] = useState<{
    number: string;
    attempt: number;
  } | null>(null);
  return (
    <Card>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          setSubmitted((previous) => ({
            number: input,
            attempt: (previous?.attempt ?? 0) + 1,
          }));
        }}
      >
        <FormField
          label="Original iPoint transaction number"
          htmlFor="finance-receipt-number"
        >
          <Input
            id="finance-receipt-number"
            inputMode="numeric"
            required
            pattern="[1-9][0-9]{0,18}"
            title="Enter the complete positive transaction number without spaces or leading zeros."
            value={input}
            onChange={(event) => {
              const value = event.currentTarget.value;
              event.currentTarget.setCustomValidity(
                value.length === 19 && value > '9223372036854775807'
                  ? 'Enter a valid iPoint transaction number.'
                  : '',
              );
              setInput(value);
              setSubmitted(null);
            }}
          />
        </FormField>
        <Button type="submit">Find exact transaction</Button>
      </form>
      {submitted && (
        <AuditTransactionSummary
          key={submitted.attempt}
          marketId={marketId}
          transactionNumber={submitted.number}
        />
      )}
    </Card>
  );
}

export function AuditTransactionSummary({
  marketId,
  entryId,
  transactionNumber,
}: { marketId: string } & (
  | { entryId: string; transactionNumber?: never }
  | { entryId?: never; transactionNumber: string }
)) {
  const headingId = useId();
  const [result, setResult] = useState<
    AdminAuditTransactionSummaryDto | 'error' | 'not-found' | null
  >(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const request =
      transactionNumber === undefined
        ? adminAuditOpsApi.getTransactionSummary(
            marketId,
            entryId,
            controller.signal,
          )
        : adminAuditOpsApi.getReceiptSummary(
            marketId,
            transactionNumber,
            controller.signal,
          );
    void request.then(
      (summary) => {
        if (!controller.signal.aborted) setResult(summary);
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setResult(
            transactionNumber !== undefined &&
              error instanceof ApiError &&
              error.body.code === 'AUDIT_ENTRY_NOT_FOUND'
              ? 'not-found'
              : 'error',
          );
        }
      },
    );
    return () => controller.abort();
  }, [attempt, entryId, marketId, transactionNumber]);

  const unavailable = 'Temporarily unavailable';
  return (
    <section className="admin-audit-detail" aria-labelledby={headingId}>
      <h3 id={headingId}>Sale summary</h3>
      {result === null ? (
        <p role="status">Loading sale summary…</p>
      ) : result === 'not-found' ? (
        <p role="status">
          No unique matching confirmation found in this market. Refund status
          unconfirmed.
        </p>
      ) : result === 'error' ? (
        <>
          <p role="alert">Sale summary temporarily unavailable.</p>
          <Button
            onClick={() => {
              setResult(null);
              setAttempt((value) => value + 1);
            }}
          >
            Try again
          </Button>
        </>
      ) : (
        <dl className="admin-detail-grid">
          <div>
            <dt>iPoint transaction number</dt>
            <dd>{result.transactionNumber ?? unavailable}</dd>
          </div>
          <div>
            <dt>Original merchant MCP debit</dt>
            <dd>
              {result.mcpDeducted == null
                ? unavailable
                : `${result.mcpDeducted} MCP`}
            </dd>
          </div>
          <div>
            <dt>Member iPoint credited</dt>
            <dd>
              {result.credited.amount != null
                ? `${result.credited.amount} iPoint`
                : result.credited.status === 'NOT_POSTED'
                  ? 'Not yet credited'
                  : unavailable}
            </dd>
          </div>
          <div>
            <dt>Previously credited iPoint recovered</dt>
            <dd>
              {result.recovered.amount != null
                ? `${result.recovered.amount} iPoint`
                : result.recovered.status === 'NOT_RECOVERED'
                  ? 'No points recovery'
                  : unavailable}
            </dd>
          </div>
          <div>
            <dt>Sales refund</dt>
            <dd>{refundLabels[result.refundStatus] ?? unavailable}</dd>
          </div>
        </dl>
      )}
    </section>
  );
}
