-- A3: no implicit grants, including for existing super administrators.
ALTER TABLE market_access ADD COLUMN commission_dispatch_control boolean NOT NULL DEFAULT false;
-- Pre-existing leases have no proof of being unstarted. Preserve their A2 budget.
ALTER TABLE transaction_commission_dispatch ADD COLUMN claim_unstarted boolean NOT NULL DEFAULT false;

CREATE TABLE commission_dispatch_control (
  market_id uuid NOT NULL REFERENCES markets(id) ON DELETE RESTRICT,
  event_type text NOT NULL CHECK(event_type IN ('MEMBER_CONSUMPTION','MERCHANT_RECRUITMENT')),
  phase text NOT NULL CHECK(phase IN ('RUNNING','REQUESTED','DRAINING','PAUSED')),
  revision integer NOT NULL DEFAULT 0 CHECK(revision>=0),
  requested_by uuid REFERENCES admin_users(id) ON DELETE RESTRICT,
  reason text,
  review_digest text,
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  PRIMARY KEY (market_id,event_type),
  CHECK (phase='RUNNING' OR (requested_by IS NOT NULL AND reason IS NOT NULL)),
  CHECK (review_digest IS NULL OR phase='PAUSED')
);

-- Claims and postings hold the same shared fence until transaction end.
-- VOLATILE gives the state recheck a fresh READ COMMITTED snapshot after
-- taking the fence. Draining only tries the exclusive lock and never waits.
CREATE FUNCTION commission_dispatch_key(market uuid, family text)
RETURNS bigint LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT hashtextextended('ipoint:commission:' || market::text || ':' || family,0)
$$;
CREATE FUNCTION commission_dispatch_admit(market uuid, family text)
RETURNS boolean LANGUAGE plpgsql VOLATILE STRICT AS $$
BEGIN
  IF EXISTS (SELECT FROM commission_dispatch_control WHERE market_id=market
             AND event_type=family AND phase<>'RUNNING') THEN RETURN false; END IF;
  IF NOT pg_try_advisory_xact_lock_shared(commission_dispatch_key(market,family))
    THEN RETURN false; END IF;
  RETURN NOT EXISTS (SELECT FROM commission_dispatch_control WHERE market_id=market
                     AND event_type=family AND phase<>'RUNNING');
END $$;

CREATE UNIQUE INDEX commission_dispatch_command_once ON audit_logs (market_id,request_id)
  WHERE entity_type='commission_dispatch_control' AND result='SUCCESS' AND request_id IS NOT NULL;
