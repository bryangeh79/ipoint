import { describe, expect, it } from 'vitest';
import { calculateCommission, percentageTerms } from './commission-rate.js';

const version = {
  rateType: 'PERCENTAGE',
  createdBy: '11111111-1111-1111-1111-111111111111',
  reason: 'Owner rate',
  rateValue: '0.5',
};

describe('commission amounts from source versions', () => {
  it('distinguishes legacy multipliers from admin percentage points without a magnitude heuristic', () => {
    expect(percentageTerms(version).appliedFactor).toBe('0.005');
    expect(
      percentageTerms({
        ...version,
        createdBy: '00000000-0000-0000-0000-000000000000',
        reason: null,
      }).appliedFactor,
    ).toBe('0.5');
    expect(() => percentageTerms({ ...version, reason: null })).toThrow(
      'UNIT_UNVERIFIED',
    );
    expect(
      percentageTerms({
        ...version,
        createdBy: '00000000-0000-0000-0000-000000000000',
        rateValue: '0.01',
      }).percentage,
    ).toBe('1');
    expect(() => percentageTerms({ ...version, rateType: 'FIXED' })).toThrow(
      'TYPE_MISMATCH',
    );
    expect(() =>
      percentageTerms({ ...version, rateValue: '100.0000000001' }),
    ).toThrow('OUT_OF_RANGE');
  });
  it.each([
    ['2.50', '0.5', '0.0125000000', '0.01', '0.0025000000'],
    ['3', '0.5', '0.0150000000', '0.02', '-0.0050000000'],
    ['0.01', '49.9999995', '0.0050000000', '0.01', '-0.0050000000'],
    ['100', '0.0000000001', '0.0000000001', '0.00', '0.0000000001'],
    ['25', '0', '0.0000000000', '0.00', '0.0000000000'],
    ['25', '100', '25.0000000000', '25.00', '0.0000000000'],
  ])(
    'rounds %s at %s percent to 10 then 2 places',
    (fee, rateValue, unroundedAmount, postedAmount, residualAmount) => {
      expect(calculateCommission(fee, { ...version, rateValue })).toMatchObject(
        { unroundedAmount, postedAmount, residualAmount },
      );
    },
  );
});
