import { commissionRateVersions as rates } from '@ipoint/database';
import { Decimal } from 'decimal.js';
import { and, desc, eq, lte } from 'drizzle-orm';
import type { DatabaseTransaction } from '../../database/database.service.js';

const Exact = Decimal.clone({ precision: 80, rounding: Decimal.ROUND_HALF_UP });
type Rate = Pick<
  typeof rates.$inferSelect,
  'rateValue' | 'rateType' | 'createdBy' | 'reason'
>;
export type SourceRate = Rate & { id: string };

// Migrations 0018/0029 use multipliers. 0032 retained NULL reasons on legacy
// versions and introduced mandatory reasons on D-054 admin percentage inputs.
// System seed versions have the reserved nil actor. Never infer units by size.
export function rateUnitFor(rate: Rate) {
  if (rate.rateType === 'FIXED') return 'FIXED';
  if (rate.createdBy === '00000000-0000-0000-0000-000000000000')
    return 'MULTIPLIER';
  // Pre-0032 administrator entries have no durable evidence of input units.
  return rate.reason === null ? 'UNVERIFIED' : 'PERCENTAGE_POINTS';
}

export function percentageTerms(rate: Rate) {
  if (rate.rateType !== 'PERCENTAGE')
    throw new Error('COMMISSION_RATE_TYPE_MISMATCH');
  const rateUnit = rateUnitFor(rate);
  if (rateUnit === 'UNVERIFIED')
    throw new Error('COMMISSION_RATE_UNIT_UNVERIFIED');
  const value = new Exact(rate.rateValue);
  const factor = rateUnit === 'MULTIPLIER' ? value : value.div(100);
  if (!factor.isFinite() || factor.lt(0) || factor.gt(1))
    throw new Error('COMMISSION_RATE_OUT_OF_RANGE');
  return {
    rateUnit,
    appliedFactor: factor.toFixed(),
    percentage: factor.times(100).toFixed(),
  };
}

export function calculateCommission(fee: string, rate: Rate) {
  const terms = percentageTerms(rate);
  const gross = new Exact(fee).times(terms.appliedFactor).toDecimalPlaces(10);
  const posted = gross.toDecimalPlaces(2);
  return {
    ...terms,
    unroundedAmount: gross.toFixed(10),
    postedAmount: posted.toFixed(2),
    residualAmount: gross.minus(posted).toFixed(10),
  };
}

export async function findSourceRate(
  db: Pick<DatabaseTransaction, 'select'>,
  commissionType: string,
  generation: number,
  market: string,
  at: Date,
) {
  const [row] = await db
    .select()
    .from(rates)
    .where(
      and(
        eq(rates.commissionType, commissionType),
        eq(rates.generation, generation),
        eq(rates.market, market),
        lte(rates.effectiveFrom, at),
      ),
    )
    .orderBy(desc(rates.effectiveFrom))
    .limit(1);
  // D-054: a successor closes its predecessor permanently, even after expiry.
  if (!row || (row.effectiveUntil && row.effectiveUntil <= at)) return null;
  return row;
}
