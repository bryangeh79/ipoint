import { sql } from 'drizzle-orm';
import type { DatabaseTransaction } from '../../database/database.service.js';
import type { Family } from './dispatch-control.js';

// One statement snapshot. A new checkout, correction or change of evidence
// after review requires another review. Do not lock the checkout path.
export async function reconcileDispatch(
  tx: DatabaseTransaction,
  marketId: string,
  family: Family,
) {
  const {
    rows: [snapshot],
  } = await tx.execute<{
    digest: string;
    pending: number;
    posted: number;
    failed: number;
    claimed: number;
    deferred: number;
    earnings: string;
    offsets: string;
    gross: string;
    net: string;
    exceptions: number;
  }>(sql`
WITH scope AS (
  SELECT d.attempts,d.max_attempts,d.id,d.completion_reason,d.status,d.event_type,d.available_at,d.locked_at,d.recovery_at,
         t.id::text AS sale, t.status AS sale_status, t.currency, m.code AS market,
         CASE ${family}::text WHEN 'MEMBER_CONSUMPTION' THEN 'MEMBER_CONSUMPTION'
              WHEN 'MERCHANT_RECRUITMENT' THEN 'MERCHANT_TRANSACTION' END AS source_type
  FROM transactions t
  LEFT JOIN transaction_commission_dispatch d ON t.id=d.transaction_id AND d.event_type=${family}
  JOIN markets m ON m.id=t.market_id
  WHERE m.id=${marketId}
), evidence AS (
  SELECT s.*, p.processors, p.created, p.generations, p.outcome,p.expected, p.posted, p.invalid,
         l.earns, l.offsets, l.gross, l.net, l.unmatched
  FROM scope s
  CROSS JOIN LATERAL (
    SELECT count(DISTINCT c.id) AS processors, array_agg(r.generation ORDER BY r.generation) AS generations,
           bool_or(c.status<>'COMPLETED'
             OR c.canonical_processing_key<>concat_ws(':',s.market,s.source_type,s.sale)
             OR (r.outcome<>'CREATED' AND coalesce(r.posted_amount,0)<>0)) AS invalid,
           count(*) FILTER (WHERE r.outcome='CREATED') AS created,
           min(c.completion_outcome) AS outcome,
           CASE WHEN bool_or(r.outcome='CREATED') THEN 'CREATED'
             WHEN bool_or(r.outcome='SKIPPED_ZERO_AMOUNT') THEN 'SKIPPED_ZERO_AMOUNT'
             WHEN bool_or(r.outcome='SKIPPED_NO_BENEFICIARY') THEN 'SKIPPED_NO_BENEFICIARY'
             ELSE 'SKIPPED_INELIGIBLE' END AS expected,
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
             OR CASE WHEN e.reversal_linkage IS NULL THEN
               -- Follow the backward link even if an offset carries the wrong
               -- source and is therefore invisible to the source-scoped scan.
               (SELECT count(*) FROM commission_ledger z WHERE z.reversal_linkage=e.id)
                 <> CASE WHEN s.sale_status IN ('REFUNDED','REVERSED') THEN 1 ELSE 0 END
               OR NOT EXISTS (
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
               JOIN commission_processing cp ON cp.id=e.processing_id AND cp.status='COMPLETED'
                 AND cp.source_type='CORRECTION_EXECUTION' AND cp.source_reference=x.id::text
                 AND cp.canonical_processing_key=concat_ws(':',e.market,'CORRECTION_EXECUTION',x.id)
               WHERE o.id=e.reversal_linkage AND o.source_reference=s.sale
                 AND o.reversal_linkage IS NULL AND o.amount>0
                 AND e.canonical_entry_key=concat_ws(':',e.market,x.id,o.id,e.entry_type)
                 AND o.source_type=s.source_type AND o.beneficiary_id=e.beneficiary_id
                 AND o.generation=e.generation AND o.market=e.market AND o.currency=e.currency AND o.amount=-e.amount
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

SELECT encode(sha256(convert_to(coalesce(string_agg(encode(sha256(convert_to(to_jsonb(e)::text,'UTF8')),'hex'),'' ORDER BY e.id),''),'UTF8')),'hex') AS digest,
 count(*) FILTER(WHERE status='PENDING')::int AS pending,
 count(*) FILTER(WHERE status='PROCESSING')::int AS claimed,
 count(*) FILTER(WHERE status='FAILED')::int AS failed,
 count(*) FILTER(WHERE status='PENDING' AND recovery_at IS NOT NULL AND available_at>now())::int AS deferred,
 count(*) FILTER(WHERE status<>'COMPLETED' AND earns>0)::int AS posted,
 coalesce(sum(earns),0)::text AS earnings,coalesce(sum(offsets),0)::text AS offsets,
 coalesce(sum(gross),0)::text AS gross,coalesce(sum(net),0)::text AS net,
 count(*) FILTER (WHERE id IS NULL OR source_type IS NULL OR invalid OR unmatched>0 OR created<>earns OR posted<>gross
         OR processors>1 OR (processors=1 AND (generations IS DISTINCT FROM
           CASE WHEN event_type='MEMBER_CONSUMPTION' THEN ARRAY[1,2] ELSE ARRAY[0] END
           OR outcome IS DISTINCT FROM expected OR (outcome='CREATED')<>(earns>0)))
         OR (completion_reason IS NOT NULL AND (status<>'COMPLETED' OR sale_status NOT IN ('REFUNDED','REVERSED')
           OR completion_reason<>CASE WHEN earns>0 THEN 'ORIGINAL_COMMISSION_COMPENSATED' ELSE 'SKIPPED_NO_ORIGINAL_COMMISSION' END))
         OR (sale_status IN ('REFUNDED','REVERSED') AND (earns<>offsets OR net<>0))
         OR (status='COMPLETED' AND processors=0 AND completion_reason IS DISTINCT FROM 'SKIPPED_NO_ORIGINAL_COMMISSION')
       )::int AS exceptions
FROM evidence e
 `);
  if (!snapshot) throw new Error('COMMISSION_REVIEW_UNAVAILABLE');
  return snapshot;
}
