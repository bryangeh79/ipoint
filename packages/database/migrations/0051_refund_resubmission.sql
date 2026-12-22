-- A declined refund may be requested again; every earlier request is retained.
-- One open request per sale is already enforced by
-- correction_requests_active_transaction_unique.
ALTER TABLE correction_requests
  DROP CONSTRAINT correction_requests_transaction_type_unique;

CREATE UNIQUE INDEX correction_requests_executed_transaction_unique
  ON correction_requests (transaction_id)
  WHERE status = 'EXECUTED';
CREATE INDEX correction_requests_transaction_created_idx
  ON correction_requests (transaction_id, created_at, id);

-- An earlier declined request must not release a sale whose newer request is
-- still open.
CREATE OR REPLACE FUNCTION enforce_transaction_correction_update()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF to_jsonb(NEW) - 'status' IS DISTINCT FROM to_jsonb(OLD) - 'status' THEN
    RAISE EXCEPTION 'Confirmed transaction financial snapshot is immutable'
      USING ERRCODE = '55000';
  END IF;

  IF NOT (
    (OLD.status = 'CONFIRMED' AND NEW.status IN ('REVERSAL_REQUESTED', 'REFUND_REQUESTED'))
    OR (OLD.status = 'REFUND_REQUESTED' AND NEW.status = 'CONFIRMED'
        AND EXISTS (SELECT FROM correction_requests r WHERE r.transaction_id = OLD.id
                    AND r.market_id = OLD.market_id AND r.request_type = 'REFUND' AND r.status = 'REJECTED')
        AND NOT EXISTS (SELECT FROM correction_requests r WHERE r.transaction_id = OLD.id
                        AND r.status = 'REQUESTED'))
    OR (OLD.status = 'REVERSAL_REQUESTED' AND NEW.status IN ('REVERSED', 'REJECTED'))
    OR (OLD.status = 'REFUND_REQUESTED' AND NEW.status IN ('REFUNDED', 'REJECTED'))
  ) THEN
    RAISE EXCEPTION 'Invalid transaction correction state transition'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
