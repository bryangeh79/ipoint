import type { Database } from '@ipoint/database';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readMemberPurchaseRewards } from './purchase-reward-read.js';

const marketId = 'market';
const memberId = 'member';
const date = '2026-12-15';
const purchase = {
  id: 'purchase-a',
  transactionNumber: '1',
  merchantName: 'Demo merchant',
  merchantId: 'merchant',
  purchaseDate: '2026-12-13',
  purchaseAmount: '1000',
  currency: 'MYR',
  status: 'ACTIVE',
  totalEarned: '0.8',
  capAmount: '1',
  principal: '1000',
  packageReference: null,
  nextDate: date,
  startDate: '2026-12-14',
  eligible: true,
  position: 1,
  issued: '0.8',
  unreconciled: false,
};
const rule = { rewardRate: '0.05', minimumReward: '0' };
const query = { marketId, page: 1, pageSize: 1 };

function mockDatabase(purchases: (typeof purchase)[], ratedPlans: string[]) {
  const execute = vi
    .fn()
    .mockResolvedValueOnce({
      rows: [{ timezone: 'Asia/Kuala_Lumpur', today: '2026-12-14' }],
    })
    .mockResolvedValueOnce({ rows: [{ total: purchases.length, purchases }] })
    .mockResolvedValueOnce({
      rows: ratedPlans.map((planId) => ({ ...rule, planId })),
    });
  const db = {
    transaction: (read: (tx: { execute: typeof execute }) => unknown) =>
      read({ execute }),
  } as unknown as Database;
  return { db, execute };
}

describe('member purchase reward estimates', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-14T12:00:00+08:00'));
  });
  afterEach(() => vi.useRealTimers());

  it('clips to the remaining cap and includes matching plans outside the displayed page', async () => {
    const second = {
      ...purchase,
      id: 'purchase-b',
      position: 2,
      capAmount: '5',
    };
    const { db } = mockDatabase([purchase, second], [purchase.id, second.id]);
    const page = await readMemberPurchaseRewards(db, memberId, query);
    expect(page.nextCredit).toEqual({
      businessDate: date,
      amount: '0.7000000000',
    });
    expect(page.items).toHaveLength(1);
    expect(page.estimatedRemaining).toBe('4.4000000000');
    expect(page.items[0]?.remainingToCap).toBe('0.2000000000');
    expect(page.items[0]?.nextCredit).toEqual({
      businessDate: date,
      amount: '0.2000000000',
      dailyRate: '0.05',
    });
    expect(page.awaitingEstimate).toBe(false);
  });

  it('keeps an overdue date and does not present a later estimate as the next credit', async () => {
    const overdue = {
      ...purchase,
      id: 'overdue',
      nextDate: '2026-12-13',
      startDate: '2026-12-13',
      purchaseDate: '2026-12-12',
      position: 1,
    };
    const { db } = mockDatabase(
      [overdue, { ...purchase, position: 2 }],
      [purchase.id],
    );
    const page = await readMemberPurchaseRewards(db, memberId, query);
    expect(page.nextCredit).toBeNull();
    expect(page.estimatedRemaining).toBe('0.4000000000');
    expect(page.awaitingEstimate).toBe(true);
    expect(page.items[0]).toMatchObject({
      scheduledBusinessDate: '2026-12-13',
      nextCredit: null,
      awaitingEstimate: true,
    });
  });

  it('marks an estimate partial when a same-day plan cannot be reconciled', async () => {
    const unreconciled = {
      ...purchase,
      id: 'waiting',
      position: 2,
      unreconciled: true,
    };
    const reversed = {
      ...purchase,
      id: 'reversed',
      position: 3,
      status: 'REVERSED',
      eligible: false,
    };
    const { db } = mockDatabase(
      [purchase, unreconciled, reversed],
      [purchase.id],
    );
    const page = await readMemberPurchaseRewards(db, memberId, {
      ...query,
      pageSize: 4,
    });
    expect(page.nextCredit?.amount).toBe('0.2000000000');
    expect(page.estimatedRemaining).toBe('0.4000000000');
    expect(page.awaitingEstimate).toBe(true);
    expect(page.items[1]).toMatchObject({
      nextCredit: null,
      awaitingEstimate: true,
    });
    expect(page.items[2]).toMatchObject({
      nextCredit: null,
      awaitingEstimate: false,
      scheduledBusinessDate: null,
      remainingToCap: '0.2000000000',
      includedInRemainingEstimate: false,
    });
  });

  it('clamps a previously overpaid plan to zero and excludes a suspended plan', async () => {
    const overpaid = { ...purchase, issued: '1.0000000001' };
    const suspended = {
      ...purchase,
      id: 'suspended',
      status: 'SUSPENDED',
      eligible: false,
      position: 2,
    };
    const { db } = mockDatabase([overpaid, suspended], [overpaid.id]);
    const page = await readMemberPurchaseRewards(db, memberId, {
      ...query,
      pageSize: 2,
    });
    expect(page.estimatedRemaining).toBe('0.0000000000');
    expect(
      page.items.map(({ remainingToCap, includedInRemainingEstimate }) => [
        remainingToCap,
        includedInRemainingEstimate,
      ]),
    ).toEqual([
      ['0.0000000000', true],
      ['0.2000000000', false],
    ]);
  });
});
