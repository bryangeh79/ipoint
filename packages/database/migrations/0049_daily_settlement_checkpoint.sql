-- Preserve the market-local midnight and eligibility mode across a worker loss.
-- Old job rows remain unchanged. Set both fields with the first committed batch.
ALTER TABLE daily_job_runs
  ADD COLUMN settlement_timezone text,
  ADD COLUMN tracked_only boolean;
