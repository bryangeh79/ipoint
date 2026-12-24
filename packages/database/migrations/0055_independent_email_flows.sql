-- Each registration and each password reset is a record of its own (D-103), so
-- several may be pending for one address. The API must be stopped first: the
-- previous version relies on the dropped index.
DROP INDEX member_email_otps_active_unique;

-- Finds expired pending records, which the API removes.
CREATE INDEX member_email_otps_pending_expiry_idx
  ON member_email_otps (expires_at)
  WHERE used_at IS NULL;

-- A record started before this change may have been shared. Those requests
-- start again.
DELETE FROM member_email_otps WHERE used_at IS NULL;

-- Request digests are now keyed with a server secret. The earlier ones cannot
-- be converted. A registration request repeated from before this change starts
-- afresh; a merchant registration is answered as a conflict.
DELETE FROM auth_idempotency_keys
WHERE scope = 'member.registration.initiate';

UPDATE merchant_api_idempotency_keys
SET request_hash = encode(
  sha256((gen_random_uuid()::text || gen_random_uuid()::text)::bytea), 'hex'
)
WHERE scope LIKE 'merchant.register:%';
