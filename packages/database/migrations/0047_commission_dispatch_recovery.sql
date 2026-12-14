-- A2: the UTC deferral marker is retained through completion and lease loss.
-- No backfill. Existing FAILED rows require explicit source reconciliation.
ALTER TABLE transaction_commission_dispatch ADD COLUMN recovery_at timestamptz(6);
CREATE INDEX idx_commission_result_processing
  ON commission_processing_result (processing_id);
