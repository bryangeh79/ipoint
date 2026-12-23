import { markets, type Database } from '@ipoint/database';
import { sql } from 'drizzle-orm';
import type { DatabaseService } from '../database/database.service.js';
import { AuditService } from '../platform-access/audit.service.js';
import {
  validateMarketInput,
  type MarketInput,
} from '../platform-access/market.service.js';

/** A refusal that the operator can act on. */
export class FirstMarketError extends Error {}

/**
 * Creates and activates the first market of an installation (D-099). It
 * refuses once any market exists, also an inactive one.
 */
export async function createFirstMarket(
  db: Database,
  input: MarketInput,
): Promise<{ id: string; code: string }> {
  const values = checkInput(input);
  const audit = new AuditService({ db } as DatabaseService);
  return db.transaction(async (tx) => {
    // Nobody else can add a market until this transaction ends.
    await tx.execute(sql`LOCK TABLE markets IN SHARE ROW EXCLUSIVE MODE`);
    const [existing] = await tx
      .select({ code: markets.code })
      .from(markets)
      .limit(1);
    if (existing)
      throw new FirstMarketError(
        `A market already exists (${existing.code}). Nothing was changed.`,
      );
    const [market] = await tx
      .insert(markets)
      .values({ ...values, status: 'ACTIVE' })
      .returning();
    await audit.appendWithinTransaction(tx, {
      actor: { type: 'SYSTEM' },
      action: 'market.first_created',
      entity: { type: 'market', id: market!.id },
      marketId: market!.id,
      after: market,
      reason: 'First market created by the server command.',
      result: 'SUCCESS',
      summary: `First market ${market!.code} created and activated on the server.`,
    });
    return { id: market!.id, code: market!.code };
  });
}

function checkInput(input: MarketInput): MarketInput {
  let values: MarketInput;
  try {
    values = validateMarketInput(input);
  } catch (error) {
    throw new FirstMarketError(
      `${(error as Error).message} Nothing was changed.`,
    );
  }
  // Commission rates and records keep a market code of two characters.
  if (values.code.length !== 2)
    throw new FirstMarketError(
      'Use a market code of two characters. Nothing was changed.',
    );
  return values;
}
