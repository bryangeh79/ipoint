import { parseArgs } from 'node:util';
import { createDatabase } from '@ipoint/database';
import { createFirstMarket, FirstMarketError } from './first-market.js';

const usage =
  'Usage: pnpm market:create-first --code <two characters> --name <name> --currency <three letters> --timezone <area/city> --locale <language-country>';

function readArguments() {
  const option = { type: 'string' } as const;
  let values;
  try {
    ({ values } = parseArgs({
      options: {
        code: option,
        name: option,
        currency: option,
        timezone: option,
        locale: option,
      },
    }));
  } catch {
    throw new FirstMarketError(usage);
  }
  const { code, name, currency, timezone, locale } = values;
  if (!code || !name || !currency || !timezone || !locale)
    throw new FirstMarketError(usage);
  return {
    code,
    name,
    currencyCode: currency,
    timezone,
    defaultLocale: locale,
  };
}

async function main(): Promise<void> {
  const input = readArguments();
  const databaseUrl = process.env['DATABASE_URL'];
  if (!databaseUrl) throw new FirstMarketError('DATABASE_URL is required.');
  const { db, pool } = createDatabase(databaseUrl);
  try {
    const { id, code } = await createFirstMarket(db, input);
    console.log(`Market ${code} was created and is active. Market ID: ${id}`);
    console.log(
      'Next: a Super Admin gives themselves access to it on the staff pages.',
    );
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  if (error instanceof FirstMarketError) console.error(error.message);
  else {
    const cause = (error as { cause?: unknown }).cause ?? error;
    const code = (cause as { code?: unknown }).code;
    console.error(
      `Nothing was changed. The database refused the request${
        typeof code === 'string' ? ` (${code})` : ''
      }.`,
    );
  }
  process.exitCode = 1;
});
