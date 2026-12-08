-- Preserve the outcome independently of retry diagnostics.
ALTER TABLE transaction_commission_dispatch ADD COLUMN completion_reason text;

-- Requeue only errors emitted by the old confirmation guard for these states.
-- Keep other failures available for investigation. Reserve one attempt for
-- classifying the final correction under the transaction lock.
UPDATE transaction_commission_dispatch d
SET status = 'PENDING', attempts = least(attempts, max_attempts - 1),
    available_at = now()
FROM transactions t
WHERE d.transaction_id = t.id
  AND d.status IN ('PENDING', 'FAILED') AND d.max_attempts > 0
  AND d.event_type IN ('MEMBER_CONSUMPTION', 'MERCHANT_RECRUITMENT')
  AND t.status IN ('REFUND_REQUESTED','REVERSAL_REQUESTED','REFUNDED','REVERSED')
  AND EXISTS (
    SELECT 1 FROM unnest(ARRAY['REFUND_REQUESTED','REVERSAL_REQUESTED','REFUNDED','REVERSED']) AS prior(status)
    WHERE d.last_error = format('Transaction %s is not CONFIRMED (current status: %s). Commission can only be processed for CONFIRMED transactions.', t.id, prior.status)
  );
