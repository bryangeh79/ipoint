CREATE TABLE merchant_storefront_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id uuid NOT NULL,
  branch_id uuid NOT NULL REFERENCES merchant_branches(id),
  kind text NOT NULL CHECK (kind IN ('AVATAR', 'BANNER', 'PRODUCT', 'PROMOTION')),
  status text NOT NULL CHECK (status IN ('DRAFT', 'PENDING', 'PUBLISHED', 'REJECTED', 'ARCHIVED')),
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  reference_price numeric(18,2) CHECK (reference_price >= 0),
  position integer NOT NULL DEFAULT 0 CHECK (position BETWEEN 0 AND 999),
  expires_at timestamptz,
  image_type text NOT NULL CHECK (image_type IN ('image/png', 'image/jpeg', 'image/webp')),
  image_bytes bytea NOT NULL CHECK (octet_length(image_bytes) BETWEEN 1 AND 2097152),
  review_note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX merchant_storefront_branch_status_idx ON merchant_storefront_versions(branch_id, status, created_at DESC);
CREATE UNIQUE INDEX merchant_storefront_published_item_unique
  ON merchant_storefront_versions(branch_id, item_id) WHERE status = 'PUBLISHED';
CREATE UNIQUE INDEX merchant_storefront_published_brand_unique
  ON merchant_storefront_versions(branch_id, kind) WHERE status = 'PUBLISHED' AND kind IN ('AVATAR', 'BANNER');
CREATE UNIQUE INDEX merchant_storefront_pending_item_unique
  ON merchant_storefront_versions(branch_id, item_id) WHERE status = 'PENDING';
CREATE UNIQUE INDEX merchant_storefront_pending_brand_unique
  ON merchant_storefront_versions(branch_id, kind) WHERE status = 'PENDING' AND kind IN ('AVATAR', 'BANNER');

CREATE TABLE mcp_bank_topup_destinations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  market_id uuid NOT NULL REFERENCES markets(id),
  currency char(3) NOT NULL,
  bank_name text NOT NULL,
  account_name text NOT NULL,
  account_number text NOT NULL,
  mcp_per_currency_unit numeric(18,10) NOT NULL CHECK (mcp_per_currency_unit > 0 AND mcp_per_currency_unit <= 1000000),
  active boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX mcp_bank_topup_active_market_unique
  ON mcp_bank_topup_destinations(market_id) WHERE active;

CREATE TABLE mcp_bank_topups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  market_id uuid NOT NULL REFERENCES markets(id),
  branch_id uuid NOT NULL REFERENCES merchant_branches(id),
  mcp_account_id uuid NOT NULL REFERENCES mcp_accounts(id),
  destination_id uuid NOT NULL REFERENCES mcp_bank_topup_destinations(id),
  requested_by_account_id uuid NOT NULL REFERENCES accounts(id),
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  currency char(3) NOT NULL,
  mcp_amount numeric(38,10) NOT NULL CHECK (mcp_amount > 0),
  bank_reference text NOT NULL,
  normalized_bank_reference text NOT NULL,
  receipt_type text NOT NULL CHECK (receipt_type IN ('image/png', 'image/jpeg', 'image/webp', 'application/pdf')),
  receipt_bytes bytea NOT NULL CHECK (octet_length(receipt_bytes) BETWEEN 1 AND 5242880),
  receipt_hash text NOT NULL,
  idempotency_key text NOT NULL,
  payload_hash text NOT NULL,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'VERIFIED', 'NEEDS_INFO', 'REJECTED', 'COMPLETED')),
  verified_by uuid REFERENCES admin_users(id),
  reviewed_by uuid REFERENCES admin_users(id),
  review_note text,
  ledger_entry_id uuid UNIQUE REFERENCES mcp_ledger_entries(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (mcp_account_id, idempotency_key),
  CHECK (reviewed_by IS NULL OR verified_by IS DISTINCT FROM reviewed_by)
);
CREATE INDEX mcp_bank_topup_queue_idx ON mcp_bank_topups(market_id, status, created_at DESC);
CREATE INDEX mcp_bank_topup_branch_idx ON mcp_bank_topups(branch_id, created_at DESC);
CREATE UNIQUE INDEX mcp_bank_topup_payment_unique ON mcp_bank_topups(market_id, normalized_bank_reference)
  WHERE status IN ('VERIFIED', 'COMPLETED');
CREATE UNIQUE INDEX mcp_bank_topup_receipt_unique ON mcp_bank_topups(market_id, receipt_hash)
  WHERE status IN ('VERIFIED', 'COMPLETED');

INSERT INTO permissions (code, description) VALUES
  ('merchant.mcp.topup.view', 'View manual bank top-up requests and private evidence.'),
  ('merchant.mcp.topup.verify', 'Match a manual top-up to funds received.'),
  ('merchant.mcp.topup.approve', 'Approve a verified manual bank top-up and post the credit.')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM (VALUES
  ('SUPER_ADMIN', 'merchant.mcp.topup.view'),
  ('SUPER_ADMIN', 'merchant.mcp.topup.verify'),
  ('SUPER_ADMIN', 'merchant.mcp.topup.approve'),
  ('FINANCE_OPERATOR', 'merchant.mcp.topup.view'),
  ('FINANCE_OPERATOR', 'merchant.mcp.topup.verify'),
  ('FINANCE_APPROVER', 'merchant.mcp.topup.view'),
  ('FINANCE_APPROVER', 'merchant.mcp.topup.approve')
) AS grants(role_code, permission_code)
JOIN roles r ON r.code = grants.role_code AND r.is_system
JOIN permissions p ON p.code = grants.permission_code
ON CONFLICT DO NOTHING;
