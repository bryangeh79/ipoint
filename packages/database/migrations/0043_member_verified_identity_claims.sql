-- Use the existing KYC nationality and document type as the document namespace.
-- Only remove dashes from the recognized Malaysian 12-digit national ID format.
CREATE FUNCTION member_kyc_identity_fingerprint(
  document_type text, nationality text, document_number text
) RETURNS text
LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT encode(sha256(convert_to(
    document_type || ':' || upper(nationality) || ':' ||
    CASE
      WHEN document_type = 'NATIONAL_ID' AND upper(nationality) = 'MY'
        AND normalized ~ '^[0-9]{6}-[0-9]{2}-[0-9]{4}$'
      THEN replace(normalized, '-', '')
      ELSE normalized
    END,
    'UTF8'
  )), 'hex')
  FROM (SELECT regexp_replace(upper(document_number), '[[:space:]]+', '', 'g') AS normalized) n;
$$;

CREATE TABLE member_verified_identity_claims (
  document_fingerprint text PRIMARY KEY,
  -- A missing owner reserves a legacy duplicate for manual resolution.
  member_id uuid REFERENCES members(id) ON DELETE RESTRICT
);

INSERT INTO member_verified_identity_claims (document_fingerprint, member_id)
SELECT document_fingerprint,
  CASE WHEN count(*) = 1 THEN (array_agg(member_id))[1] END
FROM (
  SELECT kyc.member_id, member_kyc_identity_fingerprint(
    identification_type::text, nationality, identification_number
  ) AS document_fingerprint
  FROM member_kyc_cases kyc
  WHERE kyc.level_requested = 'LEVEL_2' AND (
    kyc.status = 'APPROVED'
    OR EXISTS (
      SELECT 1 FROM member_kyc_history approval
      WHERE approval.member_kyc_case_id = kyc.id AND approval.event_type = 'APPROVED'
        AND NOT EXISTS (
          SELECT 1 FROM member_kyc_history edit
          WHERE edit.member_kyc_case_id = kyc.id AND edit.event_type = 'DRAFT_UPDATED'
            AND edit.occurred_at >= approval.occurred_at
        )
    )
  )
) approved
WHERE document_fingerprint IS NOT NULL
GROUP BY document_fingerprint;
