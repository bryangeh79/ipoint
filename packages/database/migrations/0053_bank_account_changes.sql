-- Changes to the bank account that receives merchant MCP top-ups (D-100). One
-- admin asks for a change and another decides. An approved change becomes a new
-- row in mcp_bank_topup_destinations, and the earlier row stays for its top-ups.
CREATE TABLE mcp_bank_account_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  market_id uuid NOT NULL REFERENCES markets(id) ON DELETE RESTRICT,
  currency char(3) NOT NULL,
  bank_name text NOT NULL,
  account_name text NOT NULL,
  account_number text NOT NULL,
  mcp_per_currency_unit numeric(18,10) NOT NULL,
  status text NOT NULL DEFAULT 'PENDING',
  reason text NOT NULL,
  requested_by_admin_user_id uuid NOT NULL REFERENCES admin_users(id) ON DELETE RESTRICT,
  requested_at timestamptz(6) NOT NULL DEFAULT now(),
  review_reason text,
  reviewed_by_admin_user_id uuid REFERENCES admin_users(id) ON DELETE RESTRICT,
  reviewed_at timestamptz(6),
  destination_id uuid UNIQUE REFERENCES mcp_bank_topup_destinations(id) ON DELETE RESTRICT,
  CONSTRAINT mcp_bank_account_changes_rate_check
    CHECK (mcp_per_currency_unit > 0 AND mcp_per_currency_unit <= 1000000),
  CONSTRAINT mcp_bank_account_changes_status_check
    CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  CONSTRAINT mcp_bank_account_changes_reason_check CHECK (btrim(reason) <> ''),
  CONSTRAINT mcp_bank_account_changes_review_check CHECK (
    (status = 'PENDING') = (reviewed_by_admin_user_id IS NULL)
    AND (status = 'PENDING') = (reviewed_at IS NULL)
    AND (status = 'PENDING') = (btrim(coalesce(review_reason, '')) = '')
    AND (status = 'APPROVED') = (destination_id IS NOT NULL)
  ),
  CONSTRAINT mcp_bank_account_changes_two_people_check
    CHECK (reviewed_by_admin_user_id <> requested_by_admin_user_id)
);

CREATE UNIQUE INDEX mcp_bank_account_changes_pending_unique
  ON mcp_bank_account_changes (market_id) WHERE status = 'PENDING';
CREATE INDEX mcp_bank_account_changes_market_idx
  ON mcp_bank_account_changes (market_id, requested_at DESC);

-- What was asked for never changes, and a decision is final.
CREATE FUNCTION protect_mcp_bank_account_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status <> 'PENDING' OR
     (NEW.id, NEW.market_id, NEW.currency, NEW.bank_name, NEW.account_name,
      NEW.account_number, NEW.mcp_per_currency_unit, NEW.reason,
      NEW.requested_by_admin_user_id, NEW.requested_at)
     IS DISTINCT FROM
     (OLD.id, OLD.market_id, OLD.currency, OLD.bank_name, OLD.account_name,
      OLD.account_number, OLD.mcp_per_currency_unit, OLD.reason,
      OLD.requested_by_admin_user_id, OLD.requested_at)
  THEN
    RAISE EXCEPTION 'bank account changes are immutable' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER mcp_bank_account_changes_protect
  BEFORE UPDATE OR DELETE ON mcp_bank_account_changes
  FOR EACH ROW EXECUTE FUNCTION protect_mcp_bank_account_change();

-- A merchant names the account they saw, so the row behind that ID must always
-- mean the same account and rate. It can only be taken out of use, for good.
CREATE FUNCTION protect_mcp_bank_topup_destination() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR (NEW.active AND NOT OLD.active) OR
     (NEW.id, NEW.market_id, NEW.currency, NEW.bank_name, NEW.account_name,
      NEW.account_number, NEW.mcp_per_currency_unit)
     IS DISTINCT FROM
     (OLD.id, OLD.market_id, OLD.currency, OLD.bank_name, OLD.account_name,
      OLD.account_number, OLD.mcp_per_currency_unit)
  THEN
    RAISE EXCEPTION 'receiving bank accounts are immutable' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER mcp_bank_topup_destinations_protect
  BEFORE UPDATE OR DELETE ON mcp_bank_topup_destinations
  FOR EACH ROW EXECUTE FUNCTION protect_mcp_bank_topup_destination();
