import { ConflictException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { DatabaseTransaction } from '../../database/database.service.js';

export const families = ['MEMBER_CONSUMPTION', 'MERCHANT_RECRUITMENT'] as const;
export type Family = (typeof families)[number];
export interface Control extends Record<string, unknown> {
  market_id: string;
  event_type: Family;
  phase: 'RUNNING' | 'REQUESTED' | 'DRAINING' | 'PAUSED';
  revision: number;
  requested_by: string | null;
  reason: string | null;
  review_digest: string | null;
  updated_at: Date;
}

export class DispatchPaused extends ConflictException {
  constructor(
    readonly marketId: string,
    readonly family: Family,
  ) {
    super({
      code: 'COMMISSION_DISPATCH_PAUSED',
      message: 'Commission issuance is on hold for this market and source.',
    });
  }
}

export async function controlAudit(
  tx: DatabaseTransaction,
  input: {
    marketId?: string;
    family: string;
    action: string;
    reason: string;
    actor?: string;
    result?: 'DENIED' | 'SUCCESS' | 'FAILURE';
    requestId?: string;
    before?: unknown;
    after?: unknown;
    account?: string;
  },
) {
  const {
    marketId,
    family,
    action,
    reason,
    actor,
    account,
    requestId,
    before,
    after,
    result,
  } = input;
  await tx.execute(sql`
   INSERT INTO audit_logs(actor_type,actor_id,market_id,action,entity_type,entity_id,reason,result,request_id,before,after)
   VALUES(${actor ? 'ADMIN_USER' : account ? 'ACCOUNT' : 'SYSTEM'}::actor_type,${actor ?? account ?? null}::uuid,${marketId ?? null}::uuid,
     ${'COMMISSION_CONTROL_' + action},'commission_dispatch_control',${family},${reason},${result ?? 'SUCCESS'}::event_result,
     ${requestId ?? null},${JSON.stringify(before ?? null)}::jsonb,${JSON.stringify(after ?? null)}::jsonb)
 `);
}

// One committed phase per poll. Do not hold the gate while waiting for an
// owner to finish. A worker can disappear after claiming an entire batch.
export async function advancePauses(tx: DatabaseTransaction) {
  const { rows } = await tx.execute<Control>(sql`
   SELECT * FROM commission_dispatch_control WHERE phase IN ('REQUESTED','DRAINING')
   ORDER BY updated_at,market_id,event_type FOR UPDATE SKIP LOCKED
 `);
  for (const row of rows) {
    const marketId = row.market_id,
      family = row.event_type;
    const next = row.phase === 'REQUESTED' ? 'DRAINING' : 'PAUSED';
    let released = 0;
    if (next === 'PAUSED') {
      const lock = await tx.execute<{ ok: boolean }>(sql`
       SELECT pg_try_advisory_xact_lock(commission_dispatch_key(${marketId},${family})) AS ok`);
      if (!lock.rows[0]?.ok) continue;
      const held = sql`FROM transaction_commission_dispatch d
       JOIN transactions t ON t.id=d.transaction_id
       WHERE d.status='PROCESSING' AND t.market_id=${marketId} AND d.event_type=${family}`;
      // No new claims or posting transactions can enter behind this fence.
      // Return unstarted leases without consuming an A2 attempt or changing due dates.
      const freed = await tx.execute(sql`
       UPDATE transaction_commission_dispatch SET status='PENDING',claim_unstarted=false,
         attempts=greatest(0,attempts-1),locked_by=NULL,locked_at=NULL
       WHERE id IN (SELECT d.id ${held} AND d.claim_unstarted FOR UPDATE OF d SKIP LOCKED)
     `);
      released = freed.rowCount ?? 0;
      const busy = await tx.execute(sql`SELECT 1 ${held} LIMIT 1`);
      if (busy.rowCount) {
        if (released)
          await controlAudit(tx, {
            marketId,
            family,
            action: 'RELEASED',
            reason: 'Unstarted leases returned',
            after: { released, revision: row.revision },
          });
        continue;
      }
    }
    await tx.execute(sql`UPDATE commission_dispatch_control SET phase=${next},revision=revision+1,updated_at=clock_timestamp()
     WHERE market_id=${marketId} AND event_type=${family}`);
    await controlAudit(tx, {
      marketId,
      family,
      action: next,
      reason: row.reason!,
      before: { phase: row.phase, revision: row.revision },
      after: {
        phase: next,
        revision: row.revision + 1,
        released,
        requestedBy: row.requested_by,
      },
    });
  }
}
