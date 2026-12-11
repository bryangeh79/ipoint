ALTER TYPE member_wallet_entry_type ADD VALUE 'PENDING_RELEASE';

-- Existing versions retain their original market/global scope. Package and
-- merchant scopes are assigned explicitly to new immutable versions.
ALTER TABLE reward_rule_versions
  ADD COLUMN package_reference text,
  ADD COLUMN merchant_branch_id uuid,
  ADD CONSTRAINT reward_rule_versions_purchase_scope_check CHECK (
    (package_reference IS NULL AND merchant_branch_id IS NULL)
    OR (market_id IS NOT NULL AND (
      (package_reference IS NOT NULL AND package_reference IN ('A','B','C','D','E','F') AND merchant_branch_id IS NULL)
      OR (merchant_branch_id IS NOT NULL AND package_reference IS NULL)
    ))
  ),
  ADD CONSTRAINT reward_rule_versions_branch_market_fk
    FOREIGN KEY (merchant_branch_id, market_id) REFERENCES merchant_branches (id, market_id) ON DELETE RESTRICT;

CREATE INDEX reward_rule_versions_purchase_scope_idx
  ON reward_rule_versions (market_id, merchant_branch_id, package_reference, effective_from DESC)
  WHERE archived_at IS NULL;

ALTER TABLE reward_daily_accruals ADD COLUMN applied_rate numeric(38,10),
  ADD CONSTRAINT reward_daily_accruals_applied_rate_check CHECK (applied_rate >= 0);

ALTER TABLE reward_plans ADD COLUMN next_settlement_business_date date;
CREATE INDEX reward_plans_next_purchase_settlement_idx
  ON reward_plans (market_id, next_settlement_business_date)
  WHERE next_settlement_business_date IS NOT NULL AND status IN ('SCHEDULED', 'ACTIVE');
