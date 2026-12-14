-- D-086 / EXT-017. ADJ-021 remains five digits. Shared by all markets.
CREATE FUNCTION commission_reference_limit(p_prefix text)
RETURNS integer LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT CASE p_prefix WHEN 'COM' THEN 99999999 WHEN 'ADJ' THEN 99999 END
$$;

ALTER TABLE commission_reference_counters
  DROP CONSTRAINT commission_reference_counters_last_number_check,
  ADD CONSTRAINT commission_reference_counters_last_number_check
    CHECK (last_number BETWEEN 1 AND commission_reference_limit(prefix));

-- Reconcile imports since 0045, including canonical wide COM numbers.
-- Never lower an allocated high-water mark or mutate an existing reference.
INSERT INTO commission_reference_counters AS c (prefix, utc_day, last_number)
SELECT left(ref, 3), substr(ref, 5, 8), max(substr(ref, 14)::integer)
FROM (
  SELECT public_reference AS ref FROM commission_ledger
  UNION ALL
  SELECT public_reference FROM commission_adjustment_request
) history
WHERE (ref ~ '^(COM|ADJ)-[0-9]{8}-[0-9]{5}$' AND right(ref, 5) <> '00000')
   OR (ref ~ '^COM-[0-9]{8}-[0-9]{8}$' AND left(right(ref, 8), 3) <> '000')
GROUP BY 1, 2
ON CONFLICT (prefix, utc_day) DO UPDATE
  SET last_number = EXCLUDED.last_number WHERE c.last_number < EXCLUDED.last_number;

CREATE OR REPLACE FUNCTION next_commission_reference(p_prefix text, p_day date)
RETURNS text LANGUAGE plpgsql VOLATILE STRICT AS $$
DECLARE
  day_key text := to_char(p_day, 'YYYYMMDD');
  allocated integer;
BEGIN
  INSERT INTO commission_reference_counters AS c (prefix, utc_day, last_number)
    VALUES (p_prefix, day_key, 1)
  ON CONFLICT (prefix, utc_day) DO UPDATE
    SET last_number = c.last_number + 1
    WHERE c.last_number < commission_reference_limit(c.prefix)
  RETURNING last_number INTO allocated;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'COMMISSION_REFERENCE_EXHAUSTED: % %', p_prefix, day_key;
  END IF;
  RETURN p_prefix || '-' || day_key || '-' ||
    lpad(allocated::text, CASE WHEN allocated <= 99999 THEN 5 ELSE 8 END, '0');
END;
$$;
