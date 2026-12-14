-- A3 evidence for the isolated six-month fixture only. Pass -v market=MY to
-- psql. The snapshot reports observed facts, never permission to resume.
\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
DO $$
BEGIN
  IF current_database() !~ '^ipoint_sixmonth_qa_[a-z0-9_]+$'
     OR to_regclass('qa.stores') IS NULL OR to_regclass('qa.members') IS NULL THEN
    RAISE EXCEPTION 'Expected an isolated simulation fixture';
  END IF;
END $$;

WITH scope AS (
  SELECT d.id, d.status, d.event_type, d.available_at, d.locked_at, d.recovery_at,
         t.id::text AS sale, t.status AS sale_status, t.currency, m.code AS market,
         CASE d.event_type WHEN 'MEMBER_CONSUMPTION' THEN 'MEMBER_CONSUMPTION'
              WHEN 'MERCHANT_RECRUITMENT' THEN 'MERCHANT_TRANSACTION' END AS source_type
  FROM transaction_commission_dispatch d
  JOIN transactions t ON t.id=d.transaction_id
  JOIN markets m ON m.id=t.market_id
  WHERE m.code=:'market'
), evidence AS (
  SELECT s.*, p.processors, p.created, p.generations, p.outcome, p.posted, p.invalid,
         l.earns, l.offsets, l.gross, l.net, l.unmatched
  FROM scope s
  CROSS JOIN LATERAL (
    SELECT count(DISTINCT c.id) AS processors, array_agg(r.generation ORDER BY r.generation) AS generations,
           bool_or(c.status<>'COMPLETED'
             OR c.canonical_processing_key<>concat_ws(':',s.market,s.source_type,s.sale)
             OR (r.outcome<>'CREATED' AND coalesce(r.posted_amount,0)<>0)) AS invalid,
           count(*) FILTER (WHERE r.outcome='CREATED') AS created,
           min(c.completion_outcome) AS outcome,
           coalesce(sum(r.posted_amount) FILTER (WHERE r.outcome='CREATED'),0) AS posted
    FROM commission_processing c
    LEFT JOIN commission_processing_result r ON r.processing_id=c.id
    WHERE c.source_type=s.source_type AND c.source_reference=s.sale
  ) p
  CROSS JOIN LATERAL (
    SELECT count(*) FILTER (WHERE e.reversal_linkage IS NULL) AS earns,
           count(*) FILTER (WHERE e.reversal_linkage IS NOT NULL) AS offsets,
           coalesce(sum(e.amount) FILTER (WHERE e.reversal_linkage IS NULL),0) AS gross,
           coalesce(sum(e.amount),0) AS net,
           count(*) FILTER (WHERE e.market<>s.market OR e.currency<>s.currency OR e.posting_status<>'EARNED'
             OR CASE WHEN e.reversal_linkage IS NULL THEN NOT EXISTS (
               SELECT FROM commission_processing_result r
               JOIN commission_processing c ON c.id=r.processing_id
               WHERE c.id=e.processing_id AND c.status='COMPLETED'
                 AND c.source_reference=s.sale AND c.source_type=s.source_type
                 AND r.outcome='CREATED' AND r.beneficiary_id=e.beneficiary_id
                 AND r.generation=e.generation AND r.entry_type=e.entry_type
                 AND r.posted_amount=e.amount AND e.amount>0
                 AND e.entry_type=CASE e.generation WHEN 0 THEN 'MERCHANT_RECRUITMENT_EARN'
                   WHEN 1 THEN 'MEMBER_CONSUMPTION_G1_EARN' WHEN 2 THEN 'MEMBER_CONSUMPTION_G2_EARN' END
                 AND e.canonical_entry_key=concat_ws(':',s.market,s.sale,e.beneficiary_id,e.generation,e.entry_type)
             ) ELSE NOT EXISTS (
               SELECT FROM commission_ledger o
               JOIN correction_executions x ON x.transaction_id::text=s.sale
                 AND x.id::text=e.audit_linkage
               WHERE o.id=e.reversal_linkage AND o.source_reference=s.sale
                 AND o.source_type=s.source_type AND o.beneficiary_id=e.beneficiary_id
                 AND o.generation=e.generation AND o.amount=-e.amount
                 AND o.rate_snapshot IS NOT DISTINCT FROM e.rate_snapshot
                 AND o.rate_version_id IS NOT DISTINCT FROM e.rate_version_id
                 AND o.calculation_basis IS NOT DISTINCT FROM e.calculation_basis
                 AND e.entry_type=CASE s.sale_status WHEN 'REFUNDED' THEN 'REFUND_COMPENSATION'
                   WHEN 'REVERSED' THEN 'REVERSAL_COMPENSATION' END
                 AND (SELECT count(*) FROM commission_ledger z WHERE z.reversal_linkage=o.id)=1
             ) END) AS unmatched
    FROM commission_ledger e
    WHERE e.source_reference=s.sale AND e.source_type=s.source_type
      AND e.entry_type IN ('MEMBER_CONSUMPTION_G1_EARN','MEMBER_CONSUMPTION_G2_EARN',
        'MERCHANT_RECRUITMENT_EARN','REFUND_COMPENSATION','REVERSAL_COMPENSATION')
  ) l
)
SELECT market,event_type,currency,
       count(*) AS tasks,
       count(*) FILTER (WHERE status='PENDING') AS pending,
       count(*) FILTER (WHERE status='PENDING' AND available_at>now() AND recovery_at IS NOT NULL) AS deferred,
       count(*) FILTER (WHERE status='PROCESSING') AS claimed,
       count(*) FILTER (WHERE status='PROCESSING' AND locked_at<now()-interval '5 minutes') AS stale,
       count(*) FILTER (WHERE status='FAILED') AS failed,
       count(*) FILTER (WHERE status='COMPLETED') AS completed,
       count(*) FILTER (WHERE status<>'COMPLETED' AND earns>0) AS posted_unacknowledged,
       sum(earns) AS earnings, sum(offsets) AS compensations, sum(gross) AS gross, sum(net) AS net,
       count(*) FILTER (WHERE source_type IS NULL OR invalid OR unmatched>0 OR created<>earns OR posted<>gross
         OR processors>1 OR (processors=1 AND (generations IS DISTINCT FROM
           CASE WHEN event_type='MEMBER_CONSUMPTION' THEN ARRAY[1,2] ELSE ARRAY[0] END
           OR outcome IS NULL OR outcome='FAILED' OR (outcome='CREATED')<>(earns>0)))
         OR (sale_status IN ('REFUNDED','REVERSED') AND (earns<>offsets OR net<>0))
         OR (status='COMPLETED' AND processors=0 AND sale_status NOT IN ('REFUNDED','REVERSED'))
       ) AS evidence_exceptions
FROM evidence GROUP BY market,event_type,currency ORDER BY market,event_type,currency;
ROLLBACK;
