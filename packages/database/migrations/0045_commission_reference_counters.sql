-- P5-S0 EXT-017 / ADJ-021. Reference uniqueness spans all markets.
CREATE TABLE commission_reference_counters (
  prefix varchar(3) NOT NULL CHECK (prefix IN ('COM','ADJ')),
  utc_day varchar(8) NOT NULL CHECK (utc_day ~ '^[0-9]{8}$'),
  last_number integer NOT NULL CHECK (last_number BETWEEN 1 AND 99999),
  PRIMARY KEY (prefix, utc_day)
);

-- Preserve existing references verbatim. Only the exact new namespace
-- participates in the high-water mark, including imported history.
INSERT INTO commission_reference_counters (prefix, utc_day, last_number)
SELECT left(ref,3), substr(ref,5,8), max(right(ref,5)::integer)
FROM (
  SELECT public_reference AS ref FROM commission_ledger
  UNION ALL
  SELECT public_reference FROM commission_adjustment_request
) history
WHERE ref ~ '^(COM|ADJ)-[0-9]{8}-[0-9]{5}$' AND right(ref,5) <> '00000'
GROUP BY 1,2;

-- Invoked in the INSERT itself. Failed inserts and rolled-back business
-- transactions also roll back their allocations. Never wrap or truncate.
CREATE FUNCTION next_commission_reference(p_prefix text, p_day date)
RETURNS text LANGUAGE plpgsql VOLATILE STRICT AS $$
DECLARE
  day_key text := to_char(p_day, 'YYYYMMDD');
  allocated integer;
BEGIN
  INSERT INTO commission_reference_counters AS c (prefix, utc_day, last_number)
    VALUES (p_prefix, day_key, 1)
  ON CONFLICT (prefix, utc_day) DO UPDATE
    SET last_number = c.last_number + 1 WHERE c.last_number < 99999
  RETURNING last_number INTO allocated;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'COMMISSION_REFERENCE_EXHAUSTED: % %', p_prefix, day_key;
  END IF;
  RETURN p_prefix || '-' || day_key || '-' || lpad(allocated::text, 5, '0');
END;
$$;
