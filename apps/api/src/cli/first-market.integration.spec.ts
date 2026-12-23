import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { migrate } from '@ipoint/database';
import { seedFoundation } from '@ipoint/database/seeds/foundation';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../app.module.js';
import { DatabaseService } from '../database/database.service.js';
import { MarketOwnerService } from '../market/market-owner.service.js';
import { AccessAdministrationService } from '../platform-access/access-administration.service.js';
import { RbacService } from '../platform-access/rbac.service.js';
import { TransactionCommissionOutboxWorker } from '../transaction/transaction-commission-outbox.worker.js';
import { createFirstMarket } from './first-market.js';
import { createFirstSuperAdmin } from './first-super-admin.js';

const databaseUrl = process.env['DATABASE_URL'];
const malaysia = {
  code: 'my',
  name: ' Malaysia ',
  currencyCode: 'myr',
  timezone: 'Asia/Kuala_Lumpur',
  defaultLocale: 'en-MY',
};
const malaysiaArguments = [
  ...['--code', 'MY', '--name', 'Malaysia', '--currency', 'MYR'],
  ...['--timezone', 'Asia/Kuala_Lumpur', '--locale', 'en-MY'],
];

/** Needs its own empty database: the command works once per installation. */
describe.skipIf(!databaseUrl)('First market command', () => {
  let app: INestApplication;
  let database: DatabaseService;

  beforeAll(async () => {
    vi.stubEnv('REDIS_URL', 'redis://localhost:6379');
    vi.stubEnv('AUTH_OTP_PEPPER', 'first-market-pepper-of-32-characters!!');
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('LOG_LEVEL', 'silent');
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(TransactionCommissionOutboxWorker)
      .useValue({})
      .compile();
    app = module.createNestApplication();
    await app.init();
    database = app.get(DatabaseService);
    await migrate(database.pool);
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    vi.unstubAllEnvs();
  });

  async function rows(statement: string) {
    return (await database.pool.query<Record<string, unknown>>(statement)).rows;
  }

  function run(args: string[]) {
    return new Promise<{ code: number; output: string }>((resolve) => {
      execFile(
        process.execPath,
        [
          '--import',
          'tsx',
          fileURLToPath(new URL('./create-first-market.ts', import.meta.url)),
          ...args,
        ],
        {
          cwd: fileURLToPath(new URL('../..', import.meta.url)),
          env: { ...process.env, DATABASE_URL: databaseUrl },
        },
        (error, stdout, stderr) =>
          resolve({ code: error ? 1 : 0, output: stdout + stderr }),
      );
    });
  }

  it.each([
    ['a long code', { code: 'MYS' }, 'two characters'],
    ['an unknown timezone', { timezone: 'Asia/Nowhere' }, 'timezone'],
    ['a wrong currency', { currencyCode: 'RM' }, 'currency'],
    ['a wrong locale', { defaultLocale: 'english language' }, 'locale'],
    ['no name', { name: ' ' }, 'name'],
  ])('refuses %s', async (_name, change, message) => {
    await expect(
      createFirstMarket(database.db, { ...malaysia, ...change }),
    ).rejects.toThrow(message);
    expect(await rows('SELECT id FROM markets')).toEqual([]);
  });

  it('explains missing values on the command line', async () => {
    const result = await run(['--code', 'MY']);
    expect(result.code).toBe(1);
    expect(result.output).toContain('Usage: pnpm market:create-first');
  }, 30_000);

  it('creates one active market when several run at the same time', async () => {
    const results = await Promise.allSettled(
      ['MY', 'SG', 'TH', 'ID'].map((code) =>
        createFirstMarket(database.db, { ...malaysia, code }),
      ),
    );
    const created = results.flatMap((result) =>
      result.status === 'fulfilled' ? [result.value] : [],
    );
    expect(created).toHaveLength(1);
    expect(
      await rows(
        'SELECT id, code, name, status, currency_code, timezone, default_locale FROM markets',
      ),
    ).toEqual([
      {
        ...created[0],
        name: 'Malaysia',
        status: 'ACTIVE',
        currency_code: 'MYR',
        timezone: 'Asia/Kuala_Lumpur',
        default_locale: 'en-MY',
      },
    ]);
    expect(
      await rows(
        `SELECT actor_type, result, market_id FROM audit_logs WHERE action = 'market.first_created'`,
      ),
    ).toEqual([
      { actor_type: 'SYSTEM', result: 'SUCCESS', market_id: created[0]!.id },
    ]);
    expect(await rows('SELECT id FROM merchant_categories')).toHaveLength(25);
  });

  it('lets the first Super Admin take access and set the sale limits', async () => {
    // The seed may run after the market as well as before it.
    await seedFoundation(database.db);
    const { adminUserId } = await createFirstSuperAdmin(database.db, {
      email: `${randomUUID()}@example.com`,
      displayName: 'First Admin',
      accountCountry: 'MY',
      password: `Synthetic-${randomUUID()}`,
    });
    const access = app.get(AccessAdministrationService);
    const [market] = (await access.listGrantableMarkets()).items;
    await access.grantMarketAccess(adminUserId, market!.id, {
      adminUserId,
      reason: 'First market',
    });
    expect(
      await app.get(RbacService).hasMarketAccess(adminUserId, market!.id),
    ).toBe(true);
    await app
      .get(MarketOwnerService)
      .updateMarket({ adminUserId, currentMarketId: market!.id }, market!.id, {
        minimumSaleAmount: '1',
        maximumSaleAmount: '500',
        reason: 'Synthetic limits',
        idempotencyKey: randomUUID(),
      });
    expect(
      await rows(
        'SELECT currency_code, currency_scale FROM market_transaction_settings',
      ),
    ).toEqual([{ currency_code: 'MYR', currency_scale: 2 }]);
  });

  it('refuses while any market exists, also an inactive one', async () => {
    await rows(`UPDATE markets SET status = 'INACTIVE'`);
    const result = await run(malaysiaArguments);
    expect(result.code).toBe(1);
    expect(result.output).toContain('A market already exists');
    expect(await rows('SELECT id FROM markets')).toHaveLength(1);
  }, 30_000);
});
