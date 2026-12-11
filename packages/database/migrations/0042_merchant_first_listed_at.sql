ALTER TABLE merchant_branches ADD COLUMN first_listed_at timestamptz;

-- Existing public branches have no reliable first-public timestamp.
UPDATE merchant_branches
SET first_listed_at = created_at
WHERE status = 'ACTIVE' AND is_publicly_visible;

CREATE FUNCTION record_merchant_first_listing() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.first_listed_at IS NULL AND NEW.status = 'ACTIVE' AND NEW.is_publicly_visible THEN
    NEW.first_listed_at := statement_timestamp();
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER merchant_first_listing
BEFORE INSERT OR UPDATE OF status, is_publicly_visible ON merchant_branches
FOR EACH ROW EXECUTE FUNCTION record_merchant_first_listing();
