import type { AdminAuditTransactionSummaryDto } from '@ipoint/api-client';
import { Button } from '@ipoint/ui';
import { useEffect, useState } from 'react';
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

export function AuditTransactionSummary({
  marketId,
  entryId,
}: {
  marketId: string;
  entryId: string;
}) {
  const [result, setResult] = useState<
    AdminAuditTransactionSummaryDto | 'error' | null
  >(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void adminAuditOpsApi
      .getTransactionSummary(marketId, entryId, controller.signal)
      .then(
        (summary) => {
          if (!controller.signal.aborted) setResult(summary);
        },
        () => {
          if (!controller.signal.aborted) setResult('error');
        },
      );
    return () => controller.abort();
  }, [attempt, entryId, marketId]);

  const unavailable = 'Temporarily unavailable';
  return (
    <section
      className="admin-audit-detail"
      aria-labelledby="audit-transaction-heading"
    >
      <h3 id="audit-transaction-heading">Sale summary</h3>
      {result === null ? (
        <p role="status">Loading sale summary…</p>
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
