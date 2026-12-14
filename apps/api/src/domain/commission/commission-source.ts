import { sql } from 'drizzle-orm';
import type { DatabaseTransaction } from '../../database/database.service.js';

type Reader = Pick<DatabaseTransaction, 'execute'>;

async function parentAt(db: Reader, memberId: string, at: Date) {
  const time = at.toISOString();
  // Registration writes the edge and its history together. Earlier installations
  // may have only the immutable P5 edge. A void never revives that legacy edge.
  const {
    rows: [row],
  } = await db.execute<{
    current_id: string | null;
    legacy_id: string | null;
    has_primary: boolean;
    history_id: string | null;
    event_type: string | null;
    ambiguous: boolean;
  }>(sql`
    WITH history AS (
      SELECT new_referrer_member_id, event_type, count(*) OVER (PARTITION BY occurred_at) > 1 ambiguous
      FROM member_referral_history WHERE member_id=${memberId}
      AND occurred_at<=${time}::timestamptz
      ORDER BY occurred_at DESC LIMIT 1
    )
    SELECT (SELECT referrer_member_id FROM member_referrals WHERE member_id=${memberId}
      AND status='ACTIVE' AND created_at<=${time}::timestamptz) current_id,
      EXISTS (SELECT FROM member_referrals WHERE member_id=${memberId}
        AND created_at<=${time}::timestamptz) has_primary,
      (SELECT referrer_id FROM referral_relationship WHERE referee_id=${memberId}
        AND created_at<=${time}::timestamptz) legacy_id,
      (SELECT new_referrer_member_id FROM history) history_id,
      (SELECT event_type FROM history) event_type, (SELECT ambiguous FROM history) ambiguous
  `);
  if (!row || row.ambiguous) throw new Error('COMMISSION_REFERRAL_AMBIGUOUS');
  if (row.event_type === 'VOIDED') return null;
  if (row.history_id && row.current_id && row.history_id !== row.current_id)
    throw new Error('COMMISSION_REFERRAL_CONFLICT');
  const primary = row.history_id ?? row.current_id;
  if (primary && row.legacy_id && primary !== row.legacy_id)
    throw new Error('COMMISSION_REFERRAL_CONFLICT');
  return primary ?? (row.has_primary ? null : row.legacy_id);
}

export async function referralChainAt(db: Reader, memberId: string, at: Date) {
  const g1BeneficiaryId = await parentAt(db, memberId, at);
  const g2BeneficiaryId = g1BeneficiaryId
    ? await parentAt(db, g1BeneficiaryId, at)
    : null;
  if (g2BeneficiaryId === memberId)
    throw new Error('COMMISSION_REFERRAL_CYCLE');
  return { g1BeneficiaryId, g2BeneficiaryId };
}

// One read supplies both the eligibility decision and the immutable snapshot.
// The first later transition can establish the previous state of a legacy row.
export async function activeAgentAt(
  db: Reader,
  memberId: string,
  market: string,
  at: Date | string,
  rejectOtherMarket = false,
) {
  const time = typeof at === 'string' ? at : at.toISOString();
  const { rows } = await db.execute<{
    id: string;
    market: string;
    state: string | null;
    ambiguous: boolean;
    revoked_at: string | null;
    reactivated_at: string | null;
  }>(sql`
    SELECT a.id, a.market, a.revoked_at, COALESCE(p.to_status, n.from_status,
      CASE WHEN a.reactivation_count=0 AND a.status='ACTIVE' THEN a.status
           WHEN a.updated_at<=${time}::timestamptz THEN a.status END) state,
      COALESCE(p.ambiguous,n.ambiguous,false) ambiguous,
      CASE WHEN p.from_status='SUSPENDED' AND p.to_status='ACTIVE' THEN p.changed_at END reactivated_at
    FROM agent_activation a
    LEFT JOIN LATERAL (
      SELECT from_status,to_status,changed_at,count(*) OVER (PARTITION BY changed_at)>1 ambiguous
      FROM agent_activation_status_log WHERE activation_id=a.id AND changed_at<=${time}::timestamptz
      ORDER BY changed_at DESC LIMIT 1
    ) p ON true
    LEFT JOIN LATERAL (
      SELECT from_status,count(*) OVER (PARTITION BY changed_at)>1 ambiguous
      FROM agent_activation_status_log WHERE activation_id=a.id AND changed_at>${time}::timestamptz
      ORDER BY changed_at LIMIT 1
    ) n ON p.to_status IS NULL
    WHERE a.member_id=${memberId} AND a.activated_at<=${time}::timestamptz
      AND (a.revoked_at IS NULL OR a.revoked_at>${time}::timestamptz)
      AND (a.market=${market} OR ${rejectOtherMarket}::boolean)
  `);
  const local = rows.find((r) => r.market === market);
  if (local?.ambiguous) throw new Error('COMMISSION_AGENT_HISTORY_AMBIGUOUS');
  if (local && !local.state)
    throw new Error('COMMISSION_AGENT_HISTORY_INCOMPLETE');
  if (local?.state !== 'ACTIVE') {
    if (
      rejectOtherMarket &&
      rows.some((r) => r.market !== market && r.state === 'ACTIVE')
    )
      throw new Error('COMMISSION_MARKET_MISMATCH');
    return null;
  }
  return {
    activationId: local.id,
    status: local.state,
    revokedAt: local.revoked_at
      ? new Date(local.revoked_at).toISOString()
      : null,
    reactivatedAt: local.reactivated_at
      ? new Date(local.reactivated_at).toISOString()
      : null,
  };
}
