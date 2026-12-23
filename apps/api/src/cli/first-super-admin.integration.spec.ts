import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { migrate } from '@ipoint/database';
import { seedFoundation } from '@ipoint/database/seeds/foundation';
import supertest from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../app.module.js';
import { configureApplication } from '../app.setup.js';
import { totpCode } from '../auth/admin-mfa.crypto.js';
import { DatabaseService } from '../database/database.service.js';
import { TransactionCommissionOutboxWorker } from '../transaction/transaction-commission-outbox.worker.js';
import {
  createFirstSuperAdmin,
  type FirstSuperAdminInput,
} from './first-super-admin.js';

const databaseUrl = process.env['DATABASE_URL'];
const password = `Synthetic-${randomUUID()}`;

function decodeBase32(value: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...value]
    .map((letter) => alphabet.indexOf(letter).toString(2).padStart(5, '0'))
    .join('');
  return Buffer.from(
    (bits.match(/.{8}/gu) ?? []).map((byte) => parseInt(byte, 2)),
  );
}

/** Needs its own empty database: the command works once per installation. */
describe.skipIf(!databaseUrl)('First Super Admin command', () => {
  let app: INestApplication;
  let server: Server;
  let database: DatabaseService;

  const input = (
    overrides: Partial<FirstSuperAdminInput> = {},
  ): FirstSuperAdminInput => ({
    email: `${randomUUID()}@example.com`,
    displayName: 'First Admin',
    accountCountry: 'MY',
    password,
    ...overrides,
  });

  beforeAll(async () => {
    vi.stubEnv('REDIS_URL', 'redis://localhost:6379');
    vi.stubEnv('AUTH_OTP_PEPPER', 'first-super-admin-pepper-of-32-characters');
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('LOG_LEVEL', 'silent');
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(TransactionCommissionOutboxWorker)
      .useValue({})
      .compile();
    app = module.createNestApplication();
    configureApplication(app, {
      enableShutdownHooks: false,
      scanSwaggerRoutes: false,
    });
    await app.listen(0, '127.0.0.1');
    server = app.getHttpServer() as Server;
    database = app.get(DatabaseService);
    await migrate(database.pool);
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    vi.unstubAllEnvs();
  });

  async function count(table: string) {
    const result = await database.pool.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM ${table}`,
    );
    return result.rows[0]!.total;
  }

  function run(args: string[], stdin: string) {
    return new Promise<{ code: number | null; output: string }>(
      (resolve, reject) => {
        const child = spawn(
          process.execPath,
          [
            '--import',
            'tsx',
            fileURLToPath(
              new URL('./create-first-super-admin.ts', import.meta.url),
            ),
            ...args,
          ],
          {
            cwd: fileURLToPath(new URL('../..', import.meta.url)),
            env: { ...process.env, DATABASE_URL: databaseUrl },
          },
        );
        let output = '';
        child.stdout.on('data', (chunk) => (output += String(chunk)));
        child.stderr.on('data', (chunk) => (output += String(chunk)));
        child.on('error', reject);
        child.on('close', (code) => resolve({ code, output }));
        child.stdin.end(stdin);
      },
    );
  }

  it('asks for the seed when the roles are missing', async () => {
    await expect(createFirstSuperAdmin(database.db, input())).rejects.toThrow(
      'pnpm db:seed',
    );
    expect(await count('accounts')).toBe(0);
    await seedFoundation(database.db);
  });

  it('leaves an existing account and its password alone', async () => {
    const existing = input();
    await database.pool.query(
      `INSERT INTO accounts (public_id, email, account_country, status)
       VALUES ('acct_existing', $1, 'MY', 'ACTIVE')`,
      [existing.email],
    );
    await expect(createFirstSuperAdmin(database.db, existing)).rejects.toThrow(
      'already has an account',
    );
    expect(await count('admin_users')).toBe(0);
    expect(await count('credentials')).toBe(0);
  });

  it('refuses a weak password or a password given as an argument', async () => {
    const args = ['--email', 'a@example.com', '--name', 'Admin'];
    const weak = await run([...args, '--country', 'MY'], 'short\n');
    expect(weak).toMatchObject({ code: 1 });
    expect(weak.output).toContain('12 to 256 characters');
    const argument = await run(
      [...args, '--country', 'MY', '--password', password],
      '',
    );
    expect(argument).toMatchObject({ code: 1 });
    expect(argument.output).toContain('never accepted as an argument');
    expect(argument.output).not.toContain(password);
    expect(await count('admin_users')).toBe(0);
  }, 60_000);

  it('creates exactly one when several run at the same time', async () => {
    const attempts = Array.from({ length: 5 }, () => input());
    const results = await Promise.allSettled(
      attempts.map((attempt) => createFirstSuperAdmin(database.db, attempt)),
    );
    const created = results.findIndex(({ status }) => status === 'fulfilled');
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(
      1,
    );
    expect(await count('admin_users')).toBe(1);
    expect(await count('role_assignments')).toBe(1);
    expect(await count('credentials')).toBe(1);

    const audits = await database.pool.query<Record<string, unknown>>(
      `SELECT * FROM audit_logs WHERE action = 'admin.super_admin.first_created'`,
    );
    expect(audits.rows).toHaveLength(1);
    expect(audits.rows[0]).toMatchObject({
      actor_type: 'SYSTEM',
      entity_type: 'admin_user',
      result: 'SUCCESS',
    });
    expect(JSON.stringify(audits.rows)).not.toContain(password);

    // The normal first sign-in: password, authenticator, then the Admin area.
    const { email } = attempts[created]!;
    const post = (path: string, body: object) =>
      supertest(server).post(`/api/v1/auth/admin/${path}`).send(body);
    const blocked = await post('login', { email, password });
    expect(blocked.body).toMatchObject({
      error: { code: 'MFA_ENROLLMENT_REQUIRED' },
    });
    const enrollment = (await post('mfa/enrollment/start', { email, password }))
      .body as { enrollment_challenge_id: string; otpauth_uri: string };
    const secret = decodeBase32(
      new URL(enrollment.otpauth_uri).searchParams.get('secret')!,
    );
    const step = Math.floor(Date.now() / 30_000);
    const confirmed = await post('mfa/enrollment/confirm', {
      challenge_id: enrollment.enrollment_challenge_id,
      code: totpCode(secret, step),
    });
    expect(confirmed.body).toMatchObject({
      recovery_codes: expect.any(Array) as unknown,
    });
    const login = (await post('login', { email, password })).body as {
      mfa_challenge_id: string;
    };
    const session = (
      await post('mfa/challenge', {
        challenge_id: login.mfa_challenge_id,
        code: totpCode(secret, step + 1),
      }).expect(200)
    ).body as { accessToken: string };
    const users = await supertest(server)
      .get('/api/v1/admin/users')
      .set('authorization', `Bearer ${session.accessToken}`);
    expect(users.status).toBe(200);
  });

  it('refuses to run again, even after the role was taken away', async () => {
    const args = ['--email', 'b@example.com', '--name', 'Second'];
    const again = await run([...args, '--country', 'MY'], `${password}\n`);
    expect(again.code).toBe(1);
    expect(again.output).toContain('already exists');
    expect(again.output).not.toContain(password);
    await database.pool.query(`UPDATE role_assignments SET revoked_at = now()`);
    await expect(createFirstSuperAdmin(database.db, input())).rejects.toThrow(
      'already exists',
    );
    expect(await count('admin_users')).toBe(1);
  }, 60_000);

  it('creates the Super Admin from the command line without showing the password', async () => {
    await database.pool.query('DELETE FROM role_assignments');
    const email = `${randomUUID()}@example.com`;
    const result = await run(
      ['--email', email, '--name', 'Command Admin', '--country', 'my'],
      `${password}\n`,
    );
    expect(result.output).toContain('/admin/mfa/enroll');
    expect(result.output).not.toContain(password);
    expect(result.code).toBe(0);
    const admin = await database.pool.query(
      `SELECT 1 FROM admin_users au JOIN accounts a ON a.id = au.account_id
        WHERE a.email = $1 AND a.account_country = 'MY'`,
      [email],
    );
    expect(admin.rowCount).toBe(1);
  }, 60_000);
});
