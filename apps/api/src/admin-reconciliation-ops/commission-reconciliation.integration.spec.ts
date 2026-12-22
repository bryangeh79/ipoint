/**
 * Commission reconciliation against postings made by the real commission and
 * refund services on real PostgreSQL. See sale-ledger.helpers.ts for amounts.
 *
 * Damage is simulated only inside the testbed's private database, by switching
 * off the append-only triggers for one connection.
 */
import { randomUUID } from 'node:crypto';
import { agentActivations } from '@ipoint/database';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AgentUpgradeCommissionService } from '../domain/commission/agent-upgrade.service.js';
import {
  startSaleTestbed,
  type Admin,
  type Market,
  type Sale,
  type SaleTestbed,
  type Shop,
} from '../transaction/__tests__/sale-ledger.helpers.js';
import { AdminReconciliationOpsService } from './admin-reconciliation-ops.service.js';

interface Item {
  source: string;
  status: string;
  expected: string;
  actual: string;
  difference: string;
}

describe('Commission reconciliation (real PostgreSQL)', () => {
  let bed: SaleTestbed;
  let reconciliation: AdminReconciliationOpsService;
  let shop: Shop;
  let admin: Admin;

  beforeAll(async () => {
    bed = await startSaleTestbed();
    reconciliation = bed.app.get(AdminReconciliationOpsService);
  });

  beforeEach(async () => {
    shop = await bed.createShop();
    admin = await bed.createAdmin(shop.market, 'SUPER_ADMIN');
  });

  afterAll(async () => {
    await bed?.stop();
  });

  describe('normal postings', () => {
    it('matches a sale that pays both generations and the recruiter', async () => {
      await sellWithCommissions();
      expect(await reconcile()).toEqual([
        matched('MEMBER_CONSUMPTION', '0.1500000000'),
        matched('MERCHANT_TRANSACTION', '0.0500000000'),
      ]);
    });

    it('matches a sale that pays only the eligible generation', async () => {
      // The second generation becomes an agent only after the sale.
      await bed.rows(
        `UPDATE agent_activation SET activated_at = now() + interval '1 year'
          WHERE member_id = (
            SELECT up.referrer_id FROM referral_relationship up
            JOIN referral_relationship own ON own.referrer_id = up.referee_id
            WHERE own.referee_id = $1)`,
        [shop.memberId],
      );
      const sale = await bed.sell(shop, 0);
      await bed.processCommissions(sale, 2);
      expect(await reconcile()).toEqual([
        matched('MEMBER_CONSUMPTION', '0.1000000000'),
        matched('MERCHANT_TRANSACTION', '0.0500000000'),
      ]);
    });

    it('matches an agent upgrade that pays both generations', async () => {
      await upgradeMember();
      expect(await reconcile()).toEqual([
        matched('AGENT_ACTIVATION', '126.0000000000'),
      ]);
    });

    it('matches a refund that offsets all three commissions', async () => {
      await refund(await sellWithCommissions());
      expect(await reconcile()).toEqual([
        matched('CORRECTION_EXECUTION', '-0.2000000000'),
        matched('MEMBER_CONSUMPTION', '0.1500000000'),
        matched('MERCHANT_TRANSACTION', '0.0500000000'),
      ]);
    });
  });

  describe('damaged sale commissions', () => {
    let sale: Sale;
    beforeEach(async () => {
      sale = await sellWithCommissions();
    });

    it('reports one missing generation', async () => {
      await damage(
        `DELETE FROM commission_ledger WHERE source_reference = $1 AND generation = 2`,
        sale.id,
      );
      expect(await reconcile('MEMBER_CONSUMPTION')).toEqual([
        mismatched('0.1500000000', '0.1000000000', '-0.0500000000'),
      ]);
    });

    it('reports every posting missing', async () => {
      await damage(
        `DELETE FROM commission_ledger WHERE source_reference = $1 AND generation > 0`,
        sale.id,
      );
      expect(await reconcile('MEMBER_CONSUMPTION')).toEqual([
        {
          source: 'MEMBER_CONSUMPTION',
          status: 'MISSING',
          expected: '0.1500000000',
          actual: '0.0000000000',
          difference: '-0.1500000000',
        },
      ]);
    });

    it.each([
      ['linked to the calculation', 'processing_id'],
      ['not linked to any calculation', 'NULL::uuid'],
    ])('reports an extra posting %s', async (_, processing) => {
      await copyPosting(sale, 2, processing);
      expect(await reconcile('MEMBER_CONSUMPTION')).toEqual([
        mismatched('0.1500000000', '0.2000000000', '0.0500000000'),
      ]);
    });

    it('reports a wrong amount', async () => {
      await damage(
        `UPDATE commission_ledger SET amount = 0.11 WHERE source_reference = $1 AND generation = 1`,
        sale.id,
      );
      expect(await reconcile('MEMBER_CONSUMPTION')).toEqual([
        mismatched('0.1500000000', '0.1600000000', '0.0100000000'),
      ]);
    });

    it('reports amounts paid to the wrong generation although the total agrees', async () => {
      await damage(
        `UPDATE commission_ledger SET amount = 0.15 - amount
          WHERE source_reference = $1 AND generation > 0`,
        sale.id,
      );
      expect(await reconcile('MEMBER_CONSUMPTION')).toEqual([
        mismatched('0.1500000000', '0.1500000000', '0.0000000000'),
      ]);
    });

    it('reports a posting for the wrong person', async () => {
      await damage(
        `UPDATE commission_ledger SET beneficiary_id = '${shop.memberId}'
          WHERE source_reference = $1 AND generation = 1`,
        sale.id,
      );
      expect(await reconcile('MEMBER_CONSUMPTION')).toEqual([
        mismatched('0.1500000000', '0.1500000000', '0.0000000000'),
      ]);
    });

    it('reports a generation with neither a posting nor a recorded reason', async () => {
      await damage(
        `WITH gone AS (DELETE FROM commission_ledger
            WHERE source_reference = $1 AND generation = 2 RETURNING processing_id)
         DELETE FROM commission_processing_result r USING gone
          WHERE r.processing_id = gone.processing_id AND r.generation = 2`,
        sale.id,
      );
      expect(await reconcile('MEMBER_CONSUMPTION')).toEqual([
        mismatched('0.1000000000', '0.1000000000', '0.0000000000'),
      ]);
    });
  });

  it('reports a posting made although the calculation paid nobody', async () => {
    await bed.rows(
      `UPDATE agent_activation SET activated_at = now() + interval '1 year'
        WHERE market = $1`,
      [shop.market.code],
    );
    const sale = await bed.sell(shop, 0);
    await bed.processCommissions(sale, 0);
    expect(await reconcile()).toEqual([]);
    const donor = await bed.createShop();
    const paid = await bed.sell(donor, 0);
    await bed.processCommissions(paid, 3);
    await damage(
      `INSERT INTO commission_ledger (public_reference, beneficiary_id, source_type,
         source_reference, market, currency, amount, generation, entry_type,
         canonical_entry_key, processing_id, effective_time)
       SELECT 'EXTRA-1', l.beneficiary_id, l.source_type, $1, '${shop.market.code}',
         l.currency, l.amount, l.generation, l.entry_type, gen_random_uuid()::text,
         NULL, l.effective_time
         FROM commission_ledger l
        WHERE l.source_reference = '${paid.id}' AND l.generation = 1`,
      sale.id,
    );
    expect(await reconcile()).toEqual([
      {
        source: 'MEMBER_CONSUMPTION',
        status: 'UNEXPECTED',
        expected: '0.0000000000',
        actual: '0.1000000000',
        difference: '0.1000000000',
      },
    ]);
  });

  describe('damaged refund offsets', () => {
    let sale: Sale;
    const offsets = `source_reference = $1 AND entry_type = 'REFUND_COMPENSATION'`;
    beforeEach(async () => {
      sale = await sellWithCommissions();
      await refund(sale);
    });

    it('reports a missing offset', async () => {
      await damage(
        `DELETE FROM commission_ledger WHERE ${offsets} AND generation = 0`,
        sale.id,
      );
      expect(await reconcile('CORRECTION_EXECUTION')).toEqual([
        mismatched('-0.2000000000', '-0.1500000000', '0.0500000000', true),
      ]);
    });

    it('reports a missing offset even when its own record is missing too', async () => {
      await damage(
        `WITH gone AS (DELETE FROM commission_ledger
            WHERE ${offsets} AND generation = 0 RETURNING processing_id)
         DELETE FROM commission_processing_result r USING gone
          WHERE r.processing_id = gone.processing_id AND r.generation = 0`,
        sale.id,
      );
      expect(await reconcile('CORRECTION_EXECUTION')).toEqual([
        mismatched('-0.2000000000', '-0.1500000000', '0.0500000000', true),
      ]);
    });

    it('reports an offset of the wrong amount', async () => {
      await damage(
        `UPDATE commission_ledger SET amount = -0.01 WHERE ${offsets} AND generation = 1`,
        sale.id,
      );
      expect(await reconcile('CORRECTION_EXECUTION')).toEqual([
        mismatched('-0.2000000000', '-0.1100000000', '0.0900000000', true),
      ]);
    });

    it('reports a repeated offset', async () => {
      await damage(
        `INSERT INTO commission_ledger (public_reference, beneficiary_id, source_type,
           source_reference, market, currency, amount, generation, entry_type,
           canonical_entry_key, processing_id, effective_time, reversal_linkage)
         SELECT 'EXTRA-2', beneficiary_id, source_type, source_reference, market, currency,
           amount, generation, entry_type, gen_random_uuid()::text, processing_id,
           effective_time, reversal_linkage
           FROM commission_ledger WHERE ${offsets} AND generation = 0`,
        sale.id,
      );
      expect(await reconcile('CORRECTION_EXECUTION')).toEqual([
        mismatched('-0.2000000000', '-0.2500000000', '-0.0500000000', true),
      ]);
    });
  });

  it.each([
    [
      'missing',
      'DELETE FROM commission_ledger WHERE source_reference = $1 AND generation = 2',
      '88.0000000000',
      '-38.0000000000',
    ],
    [
      'wrong',
      'UPDATE commission_ledger SET amount = 83 WHERE source_reference = $1 AND generation = 2',
      '171.0000000000',
      '45.0000000000',
    ],
  ])(
    'reports a %s agent upgrade posting',
    async (_, statement, actual, difference) => {
      await damage(statement, await upgradeMember());
      expect(await reconcile()).toEqual([
        {
          source: 'AGENT_ACTIVATION',
          status: 'MISMATCHED',
          expected: '126.0000000000',
          actual,
          difference,
        },
      ]);
    },
  );

  it('reports a sale’s missing commissions only in its own market', async () => {
    const sale = await sellWithCommissions();
    await damage(
      'DELETE FROM commission_ledger WHERE source_reference = $1',
      sale.id,
    );
    const other = await bed.createMarket();
    const otherAdmin = await bed.createAdmin(other, 'SUPER_ADMIN');
    expect(await reconcile(undefined, other, otherAdmin)).toEqual([]);
    const own = await reconcile();
    expect(own.map((item) => item.status)).toEqual(['MISSING', 'MISSING']);
  });

  // ─── Helpers ──────────────────────────────────────────────────────────

  function matched(source: string, amount: string): Item {
    return {
      source,
      status: 'MATCHED',
      expected: amount,
      actual: amount,
      difference: '0.0000000000',
    };
  }

  function mismatched(
    expected: string,
    actual: string,
    difference: string,
    refunded = false,
  ): Item {
    return {
      source: refunded ? 'CORRECTION_EXECUTION' : 'MEMBER_CONSUMPTION',
      status: 'MISMATCHED',
      expected,
      actual,
      difference,
    };
  }

  async function sellWithCommissions(): Promise<Sale> {
    const sale = await bed.sell(shop, 0);
    await bed.processCommissions(sale, 3);
    return sale;
  }

  async function refund(sale: Sale) {
    const refundId = await bed.requestRefund(shop, sale);
    await bed.corrections.executeCorrection(refundId, randomUUID());
  }

  async function upgradeMember(): Promise<string> {
    const [activation] = await bed.database.db
      .insert(agentActivations)
      .values({
        memberId: shop.memberId,
        status: 'ACTIVE',
        market: shop.market.code,
        activatedAt: new Date(),
      })
      .returning({ id: agentActivations.id });
    await bed.app
      .get(AgentUpgradeCommissionService)
      .processAgentUpgrade(activation!.id);
    return activation!.id;
  }

  async function copyPosting(
    sale: Sale,
    generation: number,
    processing: string,
  ) {
    await damage(
      `INSERT INTO commission_ledger (public_reference, beneficiary_id, source_type,
         source_reference, market, currency, amount, generation, entry_type,
         canonical_entry_key, processing_id, effective_time)
       SELECT left(gen_random_uuid()::text, 30), beneficiary_id, source_type,
         source_reference, market, currency, amount, generation, entry_type,
         gen_random_uuid()::text, ${processing}, effective_time
         FROM commission_ledger
        WHERE source_reference = $1 AND generation = ${generation}`,
      sale.id,
    );
  }

  async function damage(statement: string, reference: string) {
    const client = await bed.database.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL session_replication_role = replica');
      const result = await client.query(statement, [reference]);
      expect(result.rowCount).toBeGreaterThan(0);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async function reconcile(
    source?: string,
    market: Market = shop.market,
    by: Admin = admin,
  ): Promise<Item[]> {
    const actor = {
      adminUserId: by.adminUserId,
      currentMarketId: market.id,
    };
    const run = (await reconciliation.createRun(
      actor,
      market.id,
      {
        kind: 'COMMISSION',
        windowStart: new Date(Date.now() - 3_600_000).toISOString(),
        windowEnd: new Date(Date.now() + 3_600_000).toISOString(),
        reason: 'Commission reconciliation test',
      },
      randomUUID(),
    )) as { id: string };
    await reconciliation.executeRun(actor, market.id, run.id, randomUUID());
    const items = await bed.rows<Item>(
      `SELECT p.source_type AS source, i.status::text AS status,
         i.expected_amount::text AS expected, i.actual_amount::text AS actual,
         i.difference_amount::text AS difference
         FROM reconciliation_run_items i
         JOIN commission_processing p ON p.id::text = i.reference_id
        WHERE i.run_id = $1 ORDER BY p.source_type`,
      [run.id],
    );
    return source ? items.filter((item) => item.source === source) : items;
  }
});
