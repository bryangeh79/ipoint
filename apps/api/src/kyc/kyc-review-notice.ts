import { memberKycHistory, type Database } from '@ipoint/database';
import { and, eq, sql } from 'drizzle-orm';

export const MANUAL_REVIEW_REQUIRED = 'MANUAL_REVIEW_REQUIRED';

export async function hasManualReviewNotice(
  db: Pick<Database, 'select'>,
  caseId: string,
  caseVersion: number,
): Promise<boolean> {
  const [notice] = await db
    .select({ id: memberKycHistory.id })
    .from(memberKycHistory)
    .where(
      and(
        eq(memberKycHistory.memberKycCaseId, caseId),
        eq(memberKycHistory.eventType, MANUAL_REVIEW_REQUIRED),
        sql`${memberKycHistory.metadata}->>'caseVersion' = ${String(caseVersion)}`,
      ),
    )
    .limit(1);
  return Boolean(notice);
}
