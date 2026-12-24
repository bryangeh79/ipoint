import { describe, expect, it } from 'vitest';
import { updateMerchantProfileSchema } from '../dto/profile.dto.js';

const at = (...times: string[]) =>
  times.map((time) => {
    const [opens, closes] = time.split('-');
    return { opens, closes };
  });
const check = (business_hours: unknown) =>
  updateMerchantProfileSchema.safeParse({ business_hours });
const paths = (business_hours: unknown) =>
  check(business_hours).error?.issues.map(({ path }) =>
    path.slice(1).join('.'),
  );

describe('Business hours (D-101)', () => {
  it.each([
    ['a closed day', { monday: [] }],
    ['a whole day', { monday: at('00:00-00:00') }],
    [
      'whole days in a row, also from Sunday to Monday',
      {
        monday: at('00:00-00:00'),
        tuesday: at('00:00-00:00'),
        sunday: at('00:00-00:00'),
      },
    ],
    ['two periods', { monday: at('09:00-12:00', '14:00-18:00') }],
    ['two periods in any order', { monday: at('14:00-18:00', '09:00-12:00') }],
    ['periods that touch', { monday: at('09:00-12:00', '12:00-18:00') }],
    [
      'an end at midnight before a whole day',
      {
        monday: at('18:00-00:00'),
        tuesday: at('00:00-00:00'),
      },
    ],
    [
      'a late end that touches the next day',
      {
        sunday: at('18:00-02:00'),
        monday: at('02:00-10:00'),
      },
    ],
    [
      'an early and a late period on one day',
      {
        monday: at('01:00-03:00', '18:00-02:00'),
      },
    ],
    [
      'a late end before a closed day',
      {
        monday: at('18:00-02:00'),
        tuesday: [],
      },
    ],
    ['no hours', null],
  ])('accepts %s', (_, hours) => {
    const result = check(hours);
    expect(result.data).toEqual({ business_hours: hours });
  });

  it.each([
    ['equal times', { friday: at('09:00-09:00') }, ['friday.0']],
    [
      'a whole day with another period',
      { friday: at('09:00-10:00', '00:00-00:00') },
      ['friday.1', 'friday.1'],
    ],
    [
      'three periods',
      { friday: at('01:00-02:00', '03:00-04:00', '05:00-06:00') },
      ['friday'],
    ],
    ['an overlap', { friday: at('09:00-13:00', '12:00-18:00') }, ['friday.1']],
    [
      'the same period twice',
      { friday: at('09:00-13:00', '09:00-13:00') },
      ['friday.1'],
    ],
    [
      'an overlap after midnight on one day',
      { friday: at('18:00-02:00', '23:00-23:30') },
      ['friday.1'],
    ],
    [
      'an overlap with the next day',
      { friday: at('09:00-12:00', '18:00-02:00'), saturday: at('01:59-10:00') },
      ['friday.1'],
    ],
    [
      'an overlap from Sunday to Monday',
      { sunday: at('18:00-02:00'), monday: at('00:00-00:00') },
      ['sunday.0'],
    ],
    ['an unreadable time', { friday: at('24:00-10:00') }, ['friday.0.opens']],
    ['an unknown day', { holiday: [] }, ['']],
  ])('refuses %s and names the day', (_, hours, expected) => {
    expect(paths(hours)).toEqual(expected);
  });

  it('does not ask for hours when another field changes', () => {
    expect(updateMerchantProfileSchema.parse({ phone: '+60 3-1234' })).toEqual({
      phone: '+60 3-1234',
    });
  });
});
