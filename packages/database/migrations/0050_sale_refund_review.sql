-- Declining a refund preserves the original purchase and its entitlements.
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
                    AND r.market_id = OLD.market_id AND r.request_type = 'REFUND' AND r.status = 'REJECTED'))
    OR (OLD.status = 'REVERSAL_REQUESTED' AND NEW.status IN ('REVERSED', 'REJECTED'))
    OR (OLD.status = 'REFUND_REQUESTED' AND NEW.status IN ('REFUNDED', 'REJECTED'))
  ) THEN
    RAISE EXCEPTION 'Invalid transaction correction state transition'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

INSERT INTO permissions (code, description) VALUES
  ('transaction.refund.review', 'Review merchant sale refund requests in the selected market.');
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code = 'FINANCE_APPROVER' AND p.code = 'transaction.refund.review';

CREATE INDEX correction_requests_pending_refund_market_idx
  ON correction_requests (market_id, created_at, id)
  WHERE request_type = 'REFUND' AND status = 'REQUESTED';
