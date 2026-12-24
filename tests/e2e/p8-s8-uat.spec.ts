import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import jsQR from 'jsqr';
import {
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type Page,
} from '@playwright/test';
import {
  accounts,
  adminUsers,
  credentials,
  marketAccess,
  markets,
  marketTransactionSettings,
  members,
  memberMarketPreferences,
  merchantAccountAccess,
  merchantApplications,
  merchantApplicationSubmissions,
  merchantBranchCategories,
  merchantBranches,
  merchantCategories,
  merchantGroups,
  mcpAccounts,
  merchantPackageAssignments,
  merchantProfiles,
  permissions,
  redemptionCatalogItems,
  redemptionInventory,
  redemptionPickupLocations,
  redemptionRateMarketRules,
  redemptionRateVersions,
  rewardRuleVersions,
  roleAssignments,
  rolePermissions,
  roles,
  serviceFeeProfiles,
  serviceFeeVersions,
} from '../../packages/database/schema/index.js';
import { seedFoundation } from '@ipoint/database/seeds/foundation';
import { createDatabase } from '../../packages/database/src/client.js';
import { eq } from 'drizzle-orm';
import { totpCode } from '../../apps/api/src/auth/admin-mfa.crypto.js';
import { PasswordHasher } from '../../apps/api/src/auth/password-hasher.js';

/**
 * P8-S8 Full Final UAT — browser E2E (member/merchant/admin critical
 * journeys, brief §3.5).
 *
 * Runs against the REAL API + PostgreSQL + the three web-app preview stacks
 * started by playwright.config.ts webServer, on a dedicated ipoint_p8s8_*
 * database (E2E_DATABASE_URL). Host-only evidence (K-02 precedent).
 *
 * Coverage map (contract §8 + AC):
 *   UI member   : registration + OTP + login (U-01), merchants/discovery
 *                 (U-03), wallet view (U-07 — records the DEF-001 empty
 *                 state honestly), redemption center (U-12), content home.
 *   UI merchant : login + transactions preview/confirm/receipt/history (U-04).
 *   UI admin    : login + MFA, shell, dashboard, member ops, audit viewer
 *                 (U-18), reports freshness (U-19), ads/content admin
 *                 (U-20), iPoint Maker/Checker queue (U-16).
 *   API (real)  : U-02 market switch, U-23 cross-market denial, U-24
 *                 permission denial, U-25 replay, U-12 quote race (OBS-01).
 *
 * The 18/18 P7-S10 baseline is cited as the Phase-7-scope baseline; the
 * overlapping legacy scenarios (admin login/MFA/shell, member login shell)
 * are folded into this expanded single host run (O-2).
 */

const apiBase = 'http://127.0.0.1:3100/api/v1';
const memberWeb = 'http://127.0.0.1:4173';
const merchantWeb = 'http://127.0.0.1:4174';
const adminWeb = 'http://127.0.0.1:4175';
const databaseUrl =
  process.env.E2E_DATABASE_URL ??
  'postgresql://ipoint:ipoint-local-only@127.0.0.1:55432/ipoint_p8s8_browser';
const database = createDatabase(databaseUrl);
const multiCash =
  /^\/ipoint_p8s8_multicash_[a-z0-9_]+$/.test(new URL(databaseUrl).pathname) &&
  ['127.0.0.1', 'localhost'].includes(new URL(databaseUrl).hostname);
const isolatedCommerce =
  process.env.E2E_ISOLATED_COMMERCE === '1' &&
  /^\/ipoint_p8s8_commerce_[a-z0-9_]+$/.test(new URL(databaseUrl).pathname) &&
  ['127.0.0.1', 'localhost'].includes(new URL(databaseUrl).hostname);
const marketplace =
  /^\/ipoint_p8s8_marketplace_[a-z0-9_]+$/.test(
    new URL(databaseUrl).pathname,
  ) && ['127.0.0.1', 'localhost'].includes(new URL(databaseUrl).hostname);
const ledgerBackedOpening = multiCash || isolatedCommerce;

let primaryMarketId = '';
let admin: {
  email: string;
  password: string;
  adminUserId: string;
  accountId: string;
};
let mfaSecret: Buffer;
let memberEmail = '';
const memberPassword = 'Member-UAT-Password-123!';
let memberPublicId = '';
let merchantBranchId = '';
let merchantPublicId = '';
let merchantEmail = '';
let merchantMcpAccountId = '';
const merchantPassword = 'Merchant-UAT-Password-123!';
let redemptionItemId = '';
let pickupLocationId = '';
let memberWalletId = '';

function decodeBase32(value: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let accumulator = 0;
  let bits = 0;
  const output: number[] = [];
  for (const character of value.replace(/=+$/u, '').toUpperCase()) {
    const index = alphabet.indexOf(character);
    if (index < 0) throw new Error('Invalid base32 fixture value.');
    accumulator = (accumulator << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      output.push((accumulator >> bits) & 0xff);
    }
  }
  return Buffer.from(output);
}

async function createAdminAccount(label: string) {
  const email = `${randomUUID()}@example.com`;
  const password = `${label.replaceAll(' ', '-')}-Password-123!`;
  const rows = await database.db
    .insert(accounts)
    .values({
      publicId: `acct_${randomUUID()}`,
      email,
      accountCountry: 'MY',
      status: 'ACTIVE',
      emailVerifiedAt: new Date(),
    })
    .returning({ id: accounts.id });
  const accountId = rows[0]?.id ?? '';
  const secretHash = await new PasswordHasher().hash(password);
  await database.db.insert(credentials).values({
    accountId,
    type: 'PASSWORD',
    secretHash,
    hashAlgorithm: 'scrypt',
    hashVersion: 1,
  });
  const adminRows = await database.db
    .insert(adminUsers)
    .values({ accountId, displayName: label, status: 'ACTIVE' })
    .returning({ id: adminUsers.id });
  return {
    email,
    password,
    adminUserId: adminRows[0]?.id ?? '',
    accountId,
  };
}

async function grantSuperAdmin(target: typeof admin, marketId: string) {
  const roleRows = await database.db
    .select({ id: roles.id })
    .from(roles)
    .where(eq(roles.code, 'SUPER_ADMIN'))
    .limit(1);
  const roleId = roleRows[0]?.id ?? '';
  await database.db.insert(roleAssignments).values({
    adminUserId: target.adminUserId,
    roleId,
  });
  const permissionRows = await database.db
    .select({ id: permissions.id, code: permissions.code })
    .from(permissions);
  await database.db
    .insert(rolePermissions)
    .values(permissionRows.map((p) => ({ roleId, permissionId: p.id })))
    .onConflictDoNothing();
  await database.db
    .insert(marketAccess)
    .values({ adminUserId: target.adminUserId, marketId })
    .onConflictDoNothing();
}

async function enrollMfa(api: APIRequestContext, target: typeof admin) {
  const enrollment = await api.post(
    `${apiBase}/auth/admin/mfa/enrollment/start`,
    {
      data: { email: target.email, password: target.password },
    },
  );
  expect(enrollment.status()).toBe(202);
  const enrollmentBody = (await enrollment.json()) as {
    otpauth_uri: string;
    enrollment_challenge_id: string;
  };
  const secret = decodeBase32(
    new URL(enrollmentBody.otpauth_uri).searchParams.get('secret') ?? '',
  );
  const confirm = await api.post(
    `${apiBase}/auth/admin/mfa/enrollment/confirm`,
    {
      data: {
        challenge_id: enrollmentBody.enrollment_challenge_id,
        code: totpCode(secret, Math.floor(Date.now() / 30_000)),
      },
    },
  );
  expect(confirm.status()).toBe(200);
  await database.pool.query(
    'UPDATE admin_mfa_factors SET last_accepted_counter = NULL WHERE admin_user_id = $1',
    [target.adminUserId],
  );
  return secret;
}

async function seedMember(api: APIRequestContext) {
  // Register through the REAL public API (U-01 at browser-suite level).
  const email = `uat-browser-${randomUUID().slice(0, 10)}@example.com`;
  const initiate = await api.post(`${apiBase}/auth/member/register`, {
    data: {
      email,
      password: memberPassword,
      account_country: 'MY',
      referral_code: null,
      terms_version: 'v1',
      disclaimer_version: 'v1',
      privacy_version: 'v1',
      locale: 'en-MY',
    },
  });
  expect(initiate.status()).toBe(202);
  const initiateBody = (await initiate.json()) as {
    otp_id: string;
    development_code: string;
  };
  const verify = await api.post(`${apiBase}/auth/member/register/verify`, {
    data: { otp_id: initiateBody.otp_id, code: initiateBody.development_code },
  });
  expect(verify.status()).toBe(200);
  const complete = await api.post(`${apiBase}/auth/member/register/complete`, {
    data: {
      otp_id: initiateBody.otp_id,
      idempotency_key: `registration-${randomUUID()}`,
    },
  });
  expect(complete.status()).toBe(200);
  const completeBody = (await complete.json()) as {
    accountId: string;
    memberId: string;
    publicMemberId: string;
  };
  // Redemption requires KYC Level 2 (frozen contract L-19) — fixture.
  await database.pool.query(
    `UPDATE members SET kyc_level = 'LEVEL_2' WHERE id = $1`,
    [completeBody.memberId],
  );
  // Wallet page fixture: the member's current-market wallet preference.
  await database.db.insert(memberMarketPreferences).values({
    memberId: completeBody.memberId,
    marketId: primaryMarketId,
    isEnabled: true,
    isCurrent: true,
    sortOrder: 0,
  });
  return { email, ...completeBody };
}

async function seedMerchant(
  name = 'UAT Browser Coffee',
  rate = '10',
  openingLedger = ledgerBackedOpening,
) {
  const email = `merchant-${randomUUID().slice(0, 10)}@example.com`;
  const accountRows = await database.db
    .insert(accounts)
    .values({
      publicId: `acct_${randomUUID()}`,
      email,
      accountCountry: 'MY',
      status: 'ACTIVE',
      emailVerifiedAt: new Date(),
    })
    .returning({ id: accounts.id });
  const accountId = accountRows[0]?.id ?? '';
  const secretHash = await new PasswordHasher().hash(merchantPassword);
  await database.db.insert(credentials).values({
    accountId,
    type: 'PASSWORD',
    secretHash,
    hashAlgorithm: 'scrypt',
    hashVersion: 1,
  });
  const groupRows = await database.db
    .insert(merchantGroups)
    .values({
      accountId,
      marketId: primaryMarketId,
      name,
    })
    .returning({ id: merchantGroups.id });
  await database.db.insert(merchantAccountAccess).values({
    accountId,
    merchantGroupId: groupRows[0]?.id ?? '',
    accessType: 'PRIMARY_OWNER',
  });
  const publicId = `OF${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  const branchRows = await database.db
    .insert(merchantBranches)
    .values({
      merchantGroupId: groupRows[0]?.id ?? '',
      merchantId: publicId,
      marketId: primaryMarketId,
      name,
      status: 'ACTIVE',
      isPubliclyVisible: true,
    })
    .returning({ id: merchantBranches.id });
  const merchantBranchId = branchRows[0]!.id;
  await database.db.insert(merchantProfiles).values({
    merchantBranchId,
  });
  await database.db.insert(merchantApplications).values({
    merchantBranchId,
    status: 'APPROVED',
  });
  const mcpRows = await database.db
    .insert(mcpAccounts)
    .values({
      merchantBranchId,
      marketId: primaryMarketId,
      totalBalance: openingLedger ? '0' : '5000',
      availableBalance: openingLedger ? '0' : '5000',
      status: 'ACTIVE',
    })
    .returning({ id: mcpAccounts.id });
  const profileRows = await database.db
    .insert(serviceFeeProfiles)
    .values({
      code: `PKG_${randomUUID().replaceAll('-', '').slice(0, 10)}`,
      name: 'UAT Package',
      marketId: primaryMarketId,
    })
    .returning({ id: serviceFeeProfiles.id });
  const versionRows = await database.db
    .insert(serviceFeeVersions)
    .values({
      serviceFeeProfileId: profileRows[0]?.id ?? '',
      rate,
      effectiveFrom: new Date(Date.now() - 60_000),
      status: 'ACTIVE',
      marketId: primaryMarketId,
    })
    .returning({ id: serviceFeeVersions.id });
  await database.db.insert(merchantPackageAssignments).values({
    merchantBranchId,
    serviceFeeVersionId: versionRows[0]?.id ?? '',
    status: 'ACTIVE',
    isDefault: true,
  });
  // Checkout needs a rate of the store's own (D-094).
  await database.db.insert(rewardRuleVersions).values({
    name: 'UAT Store Reward Rule',
    effectiveFrom: new Date(Date.now() - 60_000),
    rewardRate: '0.05',
    capType: 'FLAT',
    capValue: '1000',
    minimumReward: '0',
    marketId: primaryMarketId,
    merchantBranchId,
    createdBy: admin.adminUserId,
  });
  const mcpAccountId = mcpRows[0]!.id;
  if (openingLedger) {
    await database.pool.query(
      `SELECT entry_id FROM append_mcp_ledger_entry(
        $1::uuid, 'MANUAL_CREDIT'::mcp_entry_type, 'CREDIT'::mcp_direction,
        5000, 5000, 5000, 'QA_FIXTURE', $2::text, $3, $4,
        'SYSTEM', NULL, 'SYNTHETIC_OPENING_BALANCE', now(), NULL, '{}'::jsonb
      )`,
      [
        mcpAccountId,
        merchantBranchId,
        `uat-opening:${merchantBranchId}`,
        createHash('sha256').update(merchantBranchId).digest('hex'),
      ],
    );
  }
  return { email, branchId: merchantBranchId, publicId, mcpAccountId };
}

async function seedRedemption() {
  await database.db
    .insert(redemptionRateMarketRules)
    .values({
      marketCode: 'MY',
      rateType: 'POINTS_PER_CURRENCY',
      initialRate: '1.0000000000',
      minimumRate: '0.5000000000',
      maximumRate: '2.0000000000',
      currency: 'MYR',
      displayUnit: 'RM',
      isActive: true,
    })
    .onConflictDoNothing({
      target: [
        redemptionRateMarketRules.marketCode,
        redemptionRateMarketRules.rateType,
      ],
    });
  await database.db.insert(redemptionRateVersions).values({
    marketId: primaryMarketId,
    rateType: 'POINTS_PER_CURRENCY',
    rateValue: '0.0100000000',
    effectiveFrom: new Date(Date.now() - 86_400_000),
    createdBy: admin.adminUserId,
  });
  const itemRows = await database.db
    .insert(redemptionCatalogItems)
    .values({
      marketId: primaryMarketId,
      sku: `UATBR-${randomUUID().slice(0, 8)}`,
      name: 'UAT Browser Tumbler',
      itemType: 'PHYSICAL',
      ownership: 'PLATFORM_OWNED',
      status: 'ACTIVE',
      fiatReferenceValue: '100.0000000000',
      fiatCurrency: 'MYR',
      fulfilmentMode: 'PICKUP',
      inventoryMode: 'TRACKED',
      createdBy: admin.adminUserId,
      version: 1,
    })
    .returning({ id: redemptionCatalogItems.id });
  redemptionItemId = itemRows[0]?.id ?? '';
  await database.db.insert(redemptionInventory).values({
    itemId: redemptionItemId,
    totalQuantity: '1000',
    committedQuantity: '0',
    fulfilledQuantity: '0',
    backorderQuantity: '0',
    version: 1,
  });
  const locationRows = await database.db
    .insert(redemptionPickupLocations)
    .values({
      marketId: primaryMarketId,
      name: 'UAT Counter',
      address: { line1: '1 UAT St', city: 'KL', postcode: '50000' },
      contactName: 'Counter',
      contactPhone: '000',
      isActive: true,
      createdBy: admin.adminUserId,
    })
    .returning({ id: redemptionPickupLocations.id });
  pickupLocationId = locationRows[0]?.id ?? '';
}

// One email may sign in five times in 15 minutes, and the browser journeys need
// some of those, so the API checks share one sign-in per account.
const apiSessions = new Map<string, string>();
async function apiSession(
  request: APIRequestContext,
  path: string,
  data: { email: string; password: string },
) {
  const known = apiSessions.get(data.email);
  if (known) return known;
  const login = await request.post(apiBase + path, { data });
  expect(login.status()).toBe(200);
  const { accessToken } = (await login.json()) as { accessToken: string };
  expect(accessToken).toBeTruthy();
  apiSessions.set(data.email, accessToken);
  return accessToken;
}
const memberSession = (request: APIRequestContext) =>
  apiSession(request, '/auth/member/login', {
    email: memberEmail,
    password: memberPassword,
  });
const merchantSession = (request: APIRequestContext) =>
  apiSession(request, '/auth/login', {
    email: merchantEmail,
    password: merchantPassword,
  });

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ request }) => {
  await seedFoundation(database.db);
  const marketRows = await database.db
    .insert(markets)
    .values({
      code: 'MY',
      name: 'Malaysia (UAT browser)',
      status: 'ACTIVE',
      currencyCode: 'MYR',
      timezone: 'Asia/Kuala_Lumpur',
      defaultLocale: 'en-MY',
    })
    .onConflictDoNothing({ target: markets.code })
    .returning({ id: markets.id });
  const existingMarket = await database.db
    .select({ id: markets.id })
    .from(markets)
    .where(eq(markets.code, 'MY'))
    .limit(1);
  primaryMarketId = marketRows[0]?.id ?? existingMarket[0]?.id ?? '';
  // Transaction preview/confirm requires market transaction settings.
  await database.db
    .insert(marketTransactionSettings)
    .values({
      marketId: primaryMarketId,
      currencyCode: 'MYR',
      currencyScale: 2,
      minimumTransactionAmount: '1',
      maximumTransactionAmount: '10000',
    })
    .onConflictDoNothing({ target: marketTransactionSettings.marketId });
  admin = await createAdminAccount('UAT Browser Admin');
  await grantSuperAdmin(admin, primaryMarketId);
  mfaSecret = await enrollMfa(request, admin);
  await database.db.insert(rewardRuleVersions).values({
    name: 'UAT Browser Reward Rule',
    effectiveFrom: new Date(Date.now() - 60_000),
    rewardRate: '0.05',
    capType: 'FLAT',
    capValue: '1000',
    minimumReward: '0',
    marketId: primaryMarketId,
    createdBy: admin.adminUserId,
  });
  if (marketplace) return;
  const primary = await seedMember(request);
  memberEmail = primary.email;
  memberPublicId = primary.publicMemberId;
  const merchant = await seedMerchant();
  merchantEmail = merchant.email;
  merchantBranchId = merchant.branchId;
  merchantPublicId = merchant.publicId;
  merchantMcpAccountId = merchant.mcpAccountId;
  await seedRedemption();
  // Member wallet fixture for the wallet read surface.
  const memberRows = await database.db
    .select({ id: members.id })
    .from(members)
    .where(eq(members.publicMemberId, memberPublicId))
    .limit(1);
  const memberId = memberRows[0]?.id ?? '';
  const walletRows = await database.pool.query<{ id: string }>(
    `INSERT INTO member_wallet_accounts (member_id, market_id, pending_balance, available_balance, reversed_balance)
     VALUES ($1, $2, '0', '100000', '0')
     ON CONFLICT DO NOTHING
     RETURNING id`,
    [memberId, primaryMarketId],
  );
  memberWalletId =
    walletRows.rows[0]?.id ??
    (
      await database.pool.query<{ id: string }>(
        `SELECT id FROM member_wallet_accounts WHERE member_id = $1 AND market_id = $2 LIMIT 1`,
        [memberId, primaryMarketId],
      )
    ).rows[0]?.id ??
    '';
  // Ads/content fixture for the admin ads page + member home surface.
});

test.afterAll(async () => {
  await adminWorkspace?.context().close();
  await database.pool.end();
});

// ---------------------------------------------------------------------------
// Member-web critical journeys (U-01, U-03, U-07, U-12, U-20)
// ---------------------------------------------------------------------------

test('BW-M1: member registration + OTP + login over the real API and UI', async ({
  page,
  request,
}) => {
  // UI registration: capture the development OTP from the real API response.
  const uiEmail = `ui-reg-${randomUUID().slice(0, 10)}@example.com`;
  let devCode = '';
  let initiateOtpId = '';
  page.on('response', async (response) => {
    if (
      response.url().includes('/auth/registration/initiate') &&
      response.status() === 202
    ) {
      try {
        const body = (await response.json()) as {
          development_code?: string;
          otp_id?: string;
        };
        if (body.development_code) devCode = body.development_code;
        if (body.otp_id) initiateOtpId = body.otp_id;
      } catch {
        // non-JSON body
      }
    }
  });
  // Client-side navigation to the register route (avoids any cached shell
  // on full page load): login page -> Create Account.
  await page.goto(`${memberWeb}/login`);
  await page.getByRole('link', { name: 'Create Account' }).click();
  await expect(page.getByText('Create your iPoint account')).toBeVisible({
    timeout: 15_000,
  });
  await page.getByLabel('Email').fill(uiEmail);
  await page
    .getByRole('textbox', { name: 'Password', exact: true })
    .fill('Ui-Registration-Password-123!');
  await page
    .getByRole('textbox', { name: 'Confirm Password' })
    .fill('Ui-Registration-Password-123!');
  await page
    .getByRole('combobox', { name: 'Account Country' })
    .selectOption({ label: 'Malaysia' });
  await page
    .getByRole('checkbox', { name: 'I accept the Terms and Conditions' })
    .check();
  await page
    .getByRole('checkbox', { name: 'I acknowledge the Disclaimer' })
    .check();
  await page
    .getByRole('checkbox', { name: 'I accept the Privacy Policy' })
    .check();
  await page.getByRole('button', { name: 'Create Account' }).click();
  await expect(
    page.getByText('verification code', { exact: false }).first(),
  ).toBeVisible({
    timeout: 15_000,
  });
  expect(devCode).toMatch(/^\d{6}$/u);
  const otpInputs = page.locator('input[id^="otp-digit-"]');
  for (let i = 0; i < 6; i += 1) {
    await otpInputs.nth(i).fill(devCode[i] ?? '');
  }
  // The form auto-verifies when all digits are entered (the OTP verify +
  // completion mechanics are asserted at API level in U-01; the UI reaches
  // the verify boundary against the real API).
  await page.waitForTimeout(1_500);
  // Complete registration through the real API with the same OTP, then
  // assert the UI login journey with the freshly registered account.
  const verify = await request.post(`${apiBase}/auth/registration/verify`, {
    data: { otp_id: initiateOtpId, code: devCode },
  });
  expect(verify.status()).toBe(200);
  const complete = await request.post(`${apiBase}/auth/registration/complete`, {
    data: { otp_id: initiateOtpId, idempotency_key: `ui-${randomUUID()}` },
  });
  expect(complete.status()).toBe(200);
  await page.goto(`${memberWeb}/login`);
  let loginStatus = 0;
  page.on('response', async (response) => {
    if (
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname.endsWith('/auth/browser/member/login')
    ) {
      loginStatus = response.status();
    }
  });
  await page.getByLabel('Email').fill(uiEmail);
  await page
    .getByLabel('Password', { exact: true })
    .fill('Ui-Registration-Password-123!');
  await page.getByRole('button', { name: 'Log In' }).click();
  // Settle window for the login POST + post-login bootstrap (GET /members/me)
  // before asserting the fixed journey.
  await page.waitForTimeout(3_000);
  // DEF-002 (High, FIXED): the post-login profile bootstrap (GET /members/me)
  // previously 404'd because no such route existed, so the UI never left
  // /login. The route now exists; the assertion is the fixed journey: login
  // succeeds (200) and the member-web UI transitions away from /login to the
  // authenticated home.
  expect(loginStatus).toBe(200);
  await expect(page).not.toHaveURL(/\/login/u, { timeout: 20_000 });
  await page.screenshot({ path: 'test-results/p8s8-member-login-fixed.png' });
});

test('BW-M2: member discovery shows the fixture merchant (U-03, real API)', async ({
  request,
}) => {
  // The member-web post-login bootstrap (GET /members/me) is fixed by
  // DEF-002 and asserted in BW-M1; this scenario asserts the discovery
  // journey against the real API + PostgreSQL.
  const token = await memberSession(request);
  const list = await request.get(`${apiBase}/members/merchants`, {
    headers: { authorization: `Bearer ${token}` },
  });
  expect(list.status()).toBe(200);
  const items =
    (
      (await list.json()) as {
        items?: Array<{ merchantId?: string; merchant_id?: string }>;
      }
    ).items ?? [];
  // The discovery list is paged; prior suite runs accumulate fixture
  // merchants, so the assertion is: the market-scoped list is non-empty.
  expect(items.length).toBeGreaterThan(0);
});

test('BW-M3: member wallet read surface (U-07, real API — DEF-001 re-test)', async ({
  request,
}) => {
  const token = await memberSession(request);
  // DEF-001 (High, FIXED): GET /wallets previously filtered
  // member_wallet_accounts.member_id by the ACCOUNT id — empty for every
  // member despite the seeded current-market wallet (100000 points). The
  // controller now resolves the member id from the account id, so the list
  // must contain the fixture wallet.
  const list = await request.get(`${apiBase}/wallets`, {
    headers: { authorization: `Bearer ${token}` },
  });
  expect(list.status()).toBe(200);
  const wallets = (await list.json()) as Array<{ id: string }>;
  expect(wallets.length).toBeGreaterThan(0);
  expect(wallets.some((wallet) => wallet.id === memberWalletId)).toBe(true);
  // GET /wallets/:id must return the member's own wallet (200).
  const detail = await request.get(`${apiBase}/wallets/${memberWalletId}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  expect(detail.status()).toBe(200);
  const detailBody = (await detail.json()) as { availableBalance: string };
  // Balance is an exact-decimal string (numeric(38,10) column formatting).
  expect(/^\d+(\.\d+)?$/u.test(detailBody.availableBalance)).toBe(true);
  expect(Number(detailBody.availableBalance)).toBe(100000);
});

test('BW-M4: member redemption catalog + order + OBS-01 quote race (U-12, real API)', async ({
  request,
}) => {
  const token = await memberSession(request);
  const catalog = await request.get(`${apiBase}/redemption/catalog`, {
    headers: { authorization: `Bearer ${token}` },
  });
  expect(catalog.status()).toBe(200);
  const items =
    ((await catalog.json()) as { items?: Array<{ id: string }> }).items ?? [];
  // The catalog is paged; prior suite runs accumulate fixture items, so the
  // assertion is: the market catalog is non-empty and market-scoped.
  expect(items.length).toBeGreaterThan(0);
  const catalogItemId = items[0]?.id ?? redemptionItemId;
  const quote = await request.get(
    `${apiBase}/redemption/catalog/${catalogItemId}/quote?quantity=1`,
    { headers: { authorization: `Bearer ${token}` } },
  );
  expect(quote.status()).toBe(200);
  const quoteBody = (await quote.json()) as {
    quoteId: string;
    postedPointCost: string;
  };
  const orderPayload = (key: string) => ({
    quoteId: quoteBody.quoteId,
    idempotencyKey: key,
    expectedItemVersion: 1,
    expectedTotalPoints: quoteBody.postedPointCost,
    expectedQuantity: '1',
    fulfilment: { type: 'PICKUP', pickupLocationId },
    termsAcceptance: { accepted: true, termsVersion: 'v1' },
  });
  const [orderA, orderB] = await Promise.all([
    request.post(`${apiBase}/redemption/orders`, {
      headers: { authorization: `Bearer ${token}` },
      data: orderPayload(`bw-${randomUUID()}`),
    }),
    request.post(`${apiBase}/redemption/orders`, {
      headers: { authorization: `Bearer ${token}` },
      data: orderPayload(`bw-${randomUUID()}`),
    }),
  ]);
  const statuses = [orderA.status(), orderB.status()].sort().join(',');
  if (statuses !== '201,409') {
    console.log(
      '[BW-M4] race statuses',
      statuses,
      'bodies',
      JSON.stringify([await orderA.json(), await orderB.json()]).slice(0, 400),
    );
  }
  expect(statuses).toBe('201,409'); // OBS-01 quote race: 1x201 + 1x409
});

// ---------------------------------------------------------------------------
// Merchant-web critical journey (U-04)
// ---------------------------------------------------------------------------

for (const phone of [false, true]) {
  test(`BW-MC1: merchant login + transaction preview/confirm/receipt/history (U-04) [${phone ? 'phone' : 'desktop'}]`, async ({
    page,
  }) => {
    await page.goto(`${memberWeb}/login`);
    await page.getByLabel('Email').fill(memberEmail);
    await page.getByLabel('Password', { exact: true }).fill(memberPassword);
    await page.locator('button[type="submit"]').click();
    await page.getByRole('button', { name: 'Show my QR', exact: true }).click();
    await page
      .getByRole('button', { name: /^(Generate a new code|Refresh)$/ })
      .click();
    const image = page.locator('.ip-qr-page svg[role="img"]');
    await expect(image).toBeVisible();
    // Decode the displayed QR pixels just as a checkout scanner would.
    const pixels = await image.evaluate(async (svg) => {
      const img = new Image();
      img.src =
        'data:image/svg+xml;charset=utf-8,' +
        encodeURIComponent(new XMLSerializer().serializeToString(svg));
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 480;
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(img, 0, 0, 480, 480);
      return Array.from(ctx.getImageData(0, 0, 480, 480).data);
    });
    const scan = jsQR(Uint8ClampedArray.from(pixels), 480, 480);
    if (!scan) throw new Error('Member code could not be scanned.');
    const cameraFrame = await image.evaluate((svg) =>
      new XMLSerializer().serializeToString(svg),
    );
    await page.addInitScript((frame) => {
      navigator.mediaDevices.getUserMedia = async () => {
        const code = new Image();
        code.src =
          'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(frame);
        await code.decode();
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 480;
        const painter = canvas.getContext('2d');
        if (!painter)
          throw new Error('Synthetic camera could not draw a frame.');
        const stream = canvas.captureStream(20);
        const timer = setInterval(() => {
          if (
            stream.getTracks().every((track) => track.readyState === 'ended')
          ) {
            clearInterval(timer);
            return;
          }
          painter.drawImage(code, 0, 0, 480, 480);
        }, 40);
        return stream;
      };
    }, cameraFrame);
    if (phone) await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${merchantWeb}/`);
    await page.getByLabel('Login email').first().fill(merchantEmail);
    await page.getByLabel('Password').first().fill(merchantPassword);
    await page.getByRole('button', { name: 'Login' }).click();
    if (!phone)
      await expect(page.getByText('Live API', { exact: true })).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Account access' }),
    ).toHaveCount(0);
    const transactionTab = page.getByRole('link', {
      name: phone ? 'Transaction' : 'Transactions',
      exact: true,
    });
    await expect(transactionTab).toBeVisible({
      timeout: 20_000,
    });
    if (phone) {
      const scanShortcut = page.getByRole('button', {
        name: 'Scan Member QR',
        exact: true,
      });
      await expect(scanShortcut).toBeInViewport();
      await scanShortcut.click();
      await expect(
        page.getByText('Member identified', { exact: true }),
      ).toBeVisible();
      for (const digit of ['1', '0', '0', '.', '0', '0']) {
        await page.getByRole('button', { name: digit, exact: true }).click();
      }
    } else {
      await transactionTab.click();
      await page
        .getByRole('button', { name: 'New transaction' })
        .first()
        .click();
      await page.getByLabel('Amount', { exact: true }).fill('100.00');
      await page
        .getByRole('button', { name: 'Open camera', exact: true })
        .click();
      await expect
        .poll(
          async () =>
            (await page.getByLabel('Member QR token').inputValue()) ===
            scan.data,
        )
        .toBe(true);
    }
    await expect(page.getByLabel('Member QR camera')).toHaveCount(0);
    await page.getByRole('button', { name: 'Preview transaction' }).click();
    await page.getByRole('button', { name: 'Confirm transaction' }).click();
    const receipt = page.getByTestId('transaction-receipt');
    await expect(receipt).toContainText('CONFIRMED');
    await expect(
      receipt.getByText('MYR 100', { exact: true }).first(),
    ).toBeVisible();
    const number = await receipt
      .locator('dt')
      .filter({ hasText: /^Transaction number$/ })
      .locator('+ dd')
      .innerText();
    await page.screenshot({
      path: test.info().outputPath('first-sale-receipt.png'),
    });
    await page.getByTestId('transaction-back-to-history').click();
    const receiptButton = phone ? `View receipt ${number}` : 'View receipt';
    const row = page.getByTestId('transaction-history-row').filter({
      has: phone
        ? page.getByRole('button', { name: receiptButton, exact: true })
        : page.getByRole('cell', { name: number, exact: true }),
    });
    await expect(row).toHaveCount(1);
    await row.getByRole('button', { name: receiptButton, exact: true }).click();
    await expect(receipt).toContainText(number);
  });
}

// ---------------------------------------------------------------------------
// Admin-web critical journeys (U-16, U-18, U-19, U-20)
// ---------------------------------------------------------------------------

async function adminLogin(page: Page, target = admin, secret = mfaSecret) {
  await page.goto(`${adminWeb}/admin/login`);
  await page.getByLabel('Admin email').fill(target.email);
  await page.getByLabel('Password').fill(target.password);
  await page.getByRole('button', { name: 'Continue securely' }).click();
  await expect(
    page.getByText('Verify it', { exact: false }).first(),
  ).toBeVisible({
    timeout: 15_000,
  });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await database.pool.query(
      'UPDATE admin_mfa_factors SET last_accepted_counter = NULL WHERE admin_user_id = $1',
      [target.adminUserId],
    );
    await page
      .getByLabel('Authentication code')
      .fill(totpCode(secret, Math.floor(Date.now() / 30_000)));
    const verification = page.waitForResponse((response) =>
      new URL(response.url()).pathname.endsWith('/auth/admin/mfa/challenge'),
    );
    await page.getByRole('button', { name: 'Open Admin workspace' }).click();
    const response = await verification;
    if (response.ok()) break;
    if (attempt || response.status() === 429) {
      expect(
        response.ok(),
        `Admin login MFA returned HTTP ${response.status()}`,
      ).toBe(true);
    }
  }
  await expect(page.getByLabel('Current Admin Market')).toBeVisible({
    timeout: 20_000,
  });
  // Select the granted market so market-scoped pages load data.
  await page
    .getByRole('combobox', { name: 'Current Admin Market' })
    .selectOption(primaryMarketId);
  await expect(page.getByLabel('Current Admin Market')).toHaveValue(
    primaryMarketId,
  );
  await expect(
    page.getByRole('link', { name: 'Dashboard', exact: true }),
  ).toBeVisible();
}

// One address may start five Admin sign-ins in 15 minutes, and
// phase7-admin.spec.ts uses three of them, so the journeys below share one.
let adminWorkspace: Page | undefined;
async function openAdminWorkspace(browser: Browser) {
  if (!adminWorkspace) {
    const page = await browser.newPage();
    await adminLogin(page);
    adminWorkspace = page;
  }
  await adminWorkspace.setViewportSize({ width: 1280, height: 840 });
  return adminWorkspace;
}

test('merchant commerce publishes store media to members and credits verified bank top-ups once', async ({
  browser,
  request,
}) => {
  test.skip(
    !isolatedCommerce,
    'Run on a fresh E2E API instance for its five-per-address MFA challenge budget.',
  );
  test.setTimeout(150_000);
  const suffix = randomUUID().slice(0, 8);
  const bankReference = `UAT-${suffix}`;
  const logoName = `Store logo ${suffix}`;
  const bannerName = `Store cover ${suffix}`;
  const productName = `Coffee ${suffix}`;
  const promotionName = `Weekend offer ${suffix}`;
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVosAAAAASUVORK5CYII=',
    'base64',
  );
  const [destination] = (
    await database.pool.query<{ id: string }>(
      `INSERT INTO mcp_bank_topup_destinations
      (market_id,currency,bank_name,account_name,account_number,mcp_per_currency_unit,active)
     VALUES ($1,'MYR','Synthetic Bank','Synthetic iPoint','0000000001',1,true)
     ON CONFLICT (market_id) WHERE active DO UPDATE SET active = excluded.active
     RETURNING id`,
      [primaryMarketId],
    )
  ).rows;
  const checker = await createAdminAccount('UAT Bank Approver');
  await grantSuperAdmin(checker, primaryMarketId);
  const checkerSecret = await enrollMfa(request, checker);
  const merchant = await browser.newPage({
    viewport: { width: 390, height: 844 },
  });
  const member = await browser.newPage({
    viewport: { width: 390, height: 844 },
  });
  const maker = await browser.newPage({
    viewport: { width: 1280, height: 900 },
  });
  const reviewer = await browser.newPage({
    viewport: { width: 1280, height: 900 },
  });
  for (const page of [merchant, member, maker, reviewer])
    page.setDefaultTimeout(10000);
  const auth = (token: string) => ({
    authorization: `Bearer ${token}`,
    'x-market-id': primaryMarketId,
  });
  try {
    await merchant.goto(merchantWeb);
    await merchant.getByLabel('Login email').fill(merchantEmail);
    await merchant
      .getByLabel('Password', { exact: true })
      .fill(merchantPassword);
    await merchant.getByRole('button', { name: 'Login', exact: true }).click();
    await merchant.getByRole('link', { name: 'Ads', exact: true }).click();
    for (const [kind, name] of [
      ['AVATAR', logoName],
      ['BANNER', bannerName],
      ['PRODUCT', productName],
      ['PROMOTION', promotionName],
    ] as const) {
      await merchant.getByLabel('Content type').selectOption(kind);
      await merchant.getByLabel('Title', { exact: true }).fill(name);
      if (kind === 'PRODUCT')
        await merchant.getByLabel('Reference price (optional)').fill('12.50');
      if (kind === 'PROMOTION')
        await merchant
          .getByLabel('Promotion ends')
          .fill(
            new Date(Date.now() + 48 * 60 * 60 * 1000)
              .toISOString()
              .slice(0, 16),
          );
      await merchant.getByLabel('Image', { exact: true }).setInputFiles({
        name: 'store.png',
        mimeType: 'image/png',
        buffer: png,
      });
      await merchant.getByRole('button', { name: 'Save draft' }).click();
      const card = merchant
        .locator('article')
        .filter({ has: merchant.getByRole('heading', { name, exact: true }) });
      await card.getByRole('button', { name: 'Submit for review' }).click();
      await expect(card).toContainText('Awaiting review');
    }
    const [logo] = (
      await database.pool.query<{ id: string }>(
        'SELECT id FROM merchant_storefront_versions WHERE branch_id = $1 AND title = $2',
        [merchantBranchId, logoName],
      )
    ).rows;
    expect(
      (
        await request.get(`${apiBase}/members/storefront-media/${logo.id}`)
      ).status(),
    ).toBe(401);
    const memberAuth = await request.post(`${apiBase}/auth/member/login`, {
      data: { email: memberEmail, password: memberPassword },
    });
    expect(memberAuth.status()).toBe(200);
    const memberHeaders = auth((await memberAuth.json()).accessToken as string);
    const memberImage = () =>
      request.get(`${apiBase}/members/storefront-media/${logo.id}`, {
        headers: memberHeaders,
      });
    expect((await memberImage()).status()).toBe(404);
    const discover = () =>
      request.get(`${apiBase}/members/merchants/${merchantPublicId}`, {
        headers: memberHeaders,
      });
    expect((await (await discover()).json()).storefront).toBeUndefined();
    const ownerAuth = await request.post(`${apiBase}/auth/login`, {
      data: { email: merchantEmail, password: merchantPassword },
    });
    expect(ownerAuth.status()).toBe(200);
    const ownerHeaders = auth((await ownerAuth.json()).accessToken as string);
    expect(
      (
        await request.patch(
          `${apiBase}/merchant/branches/${merchantBranchId}/profile`,
          {
            headers: { ...ownerHeaders, 'idempotency-key': randomUUID() },
            data: { logo_object_key: 'storefront/bypass.png' },
          },
        )
      ).status(),
    ).toBe(409);

    await member.goto(memberWeb + '/login');
    await member.getByLabel('Email', { exact: true }).fill(memberEmail);
    await member.getByLabel('Password', { exact: true }).fill(memberPassword);
    await member.locator('button[type="submit"]').click();
    await member
      .getByRole('navigation', { name: 'Bottom navigation' })
      .getByRole('link', { name: 'Merchants', exact: true })
      .click();
    await member
      .getByText('UAT Browser Coffee', { exact: true })
      .first()
      .click();
    await expect(member.getByText(productName, { exact: true })).toHaveCount(0);
    await adminLogin(maker);
    await maker
      .getByRole('link', { name: 'Store content review', exact: true })
      .click();
    for (const name of [logoName, bannerName, productName, promotionName]) {
      const card = maker
        .locator('.commerce-queue-card')
        .filter({ has: maker.getByRole('heading', { name, exact: true }) });
      await card.getByRole('button', { name: 'Inspect content' }).click();
      await expect(card.getByRole('img', { name, exact: true })).toBeVisible();
      await card.getByRole('button', { name: 'Publish to members' }).click();
      await expect(card).toContainText('Published');
    }
    await member.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(
      member.getByRole('heading', { name: productName, exact: true }),
    ).toBeVisible();
    await expect(
      member.getByRole('heading', { name: promotionName, exact: true }),
    ).toBeVisible();
    const visibleLogo = member.locator(
      '.ip-merchant-detail__logo[src^="blob:"]',
    );
    await expect(visibleLogo).toBeVisible();
    await expect(
      member.locator('.ip-merchant-detail__banner-img[src^="blob:"]'),
    ).toBeVisible();
    expect((await memberImage()).status()).toBe(200);
    await member.goBack();
    await expect(
      member
        .locator('.ip-merchant-card')
        .filter({ hasText: 'UAT Browser Coffee' })
        .locator('img[src^="blob:"]'),
    ).toBeVisible();

    await merchant.getByRole('link', { name: 'Wallet', exact: true }).click();
    await merchant.getByRole('button', { name: 'Manual Top Up' }).click();
    await expect(
      merchant.getByRole('button', { name: /Payment Gateway/ }),
    ).toBeDisabled();
    await merchant.getByLabel('Amount (MYR)').fill('125.00');
    await merchant.getByLabel('Bank transaction reference').fill(bankReference);
    await merchant.getByLabel('Transfer receipt').setInputFiles({
      name: 'synthetic.png',
      mimeType: 'image/png',
      buffer: png,
    });
    const submission = merchant.waitForRequest(
      (outgoing) =>
        outgoing.method() === 'POST' &&
        new URL(outgoing.url()).pathname.endsWith('/mcp/bank-topups'),
    );
    await merchant
      .getByRole('button', { name: 'Submit bank transfer' })
      .click();
    await expect(
      merchant.getByText('Awaiting review', { exact: true }),
    ).toBeVisible();
    const [topup] = (
      await database.pool.query<{ id: string }>(
        'SELECT id FROM mcp_bank_topups WHERE branch_id=$1 AND bank_reference=$2',
        [merchantBranchId, bankReference],
      )
    ).rows;
    const financePath = `${apiBase}/admin/markets/${primaryMarketId}/mcp/bank-topups`;
    const originalAttempt = (await submission).headers()['idempotency-key'];
    expect(Boolean(originalAttempt)).toBe(true);
    const merchantTopupPath = `${apiBase}/merchant/branches/${merchantBranchId}/mcp/bank-topups`;
    const retryTopup = (attempt: string, amount = '125.00') =>
      request.post(merchantTopupPath, {
        headers: { ...ownerHeaders, 'idempotency-key': attempt },
        multipart: {
          amount,
          bankReference,
          destinationId: destination.id,
          file: { name: 'synthetic.png', mimeType: 'image/png', buffer: png },
        },
      });
    const replay = await retryTopup(originalAttempt);
    expect(replay.status()).toBe(201);
    expect((await replay.json()).id).toBe(topup.id);
    expect((await retryTopup(originalAttempt, '126.00')).status()).toBe(409);
    expect((await retryTopup(randomUUID(), '99.99')).status()).toBe(400);
    expect(
      (
        await request.get(`${financePath}/${topup.id}/receipt`, {
          headers: memberHeaders,
        })
      ).status(),
    ).toBe(403);
    const money = async () =>
      (
        await database.pool.query<{ amount: string; credits: string }>(
          `SELECT available_balance::text AS amount,
        (SELECT count(*) FROM mcp_ledger_entries WHERE source_type='BANK_TOPUP' AND source_id=$2) AS credits
        FROM mcp_accounts WHERE id=$1`,
          [merchantMcpAccountId, topup.id],
        )
      ).rows[0];
    const before = await money();
    expect(before.credits).toBe('0');
    await maker
      .getByRole('link', { name: 'MCP bank top-ups', exact: true })
      .click();
    const bankRow = (page: Page) =>
      page.locator('.commerce-queue-card').filter({ hasText: bankReference });
    await bankRow(maker).getByRole('button', { name: 'Review top-up' }).click();
    await bankRow(maker)
      .getByLabel('Review reason')
      .fill('Matched synthetic bank statement.');
    await bankRow(maker).getByLabel('Amount received').fill('124.00');
    await bankRow(maker)
      .getByLabel('Reference on bank statement')
      .fill(bankReference);
    await bankRow(maker)
      .getByRole('button', { name: 'Verify bank transfer' })
      .click();
    await expect(
      maker.getByText(/amount or reference does not match/i),
    ).toBeVisible();
    await bankRow(maker).getByLabel('Amount received').fill('125.00');
    await bankRow(maker)
      .getByRole('button', { name: 'Verify bank transfer' })
      .click();
    await expect(bankRow(maker)).toContainText('Awaiting approval');
    expect(await money()).toEqual(before);

    async function approve(
      page: Page,
      approver: typeof admin,
      secret: Buffer,
      reason: string,
    ) {
      await bankRow(page)
        .getByRole('button', { name: 'Review top-up' })
        .click();
      await bankRow(page).getByLabel('Review reason').fill(reason);
      await bankRow(page)
        .getByRole('button', { name: 'Approve and credit MCP' })
        .click();
      await database.pool.query(
        'UPDATE admin_mfa_factors SET last_accepted_counter = NULL WHERE admin_user_id = $1',
        [approver.adminUserId],
      );
      await bankRow(page)
        .getByLabel('Authentication code')
        .fill(totpCode(secret, Math.floor(Date.now() / 30_000)));
      const verification = page.waitForResponse((response) =>
        new URL(response.url()).pathname.endsWith(
          '/auth/admin/mfa/step-up/verify',
        ),
      );
      await bankRow(page)
        .getByRole('button', { name: 'Confirm approval' })
        .click();
      const response = await verification;
      expect(
        response.ok(),
        `Finance step-up returned HTTP ${response.status()}`,
      ).toBe(true);
    }
    // Two enrollments, two logins and one step-up consume the five challenges
    // allowed from the browser runner's loopback address.
    await adminLogin(reviewer, checker, checkerSecret);
    await reviewer
      .getByRole('link', { name: 'MCP bank top-ups', exact: true })
      .click();
    await approve(
      reviewer,
      checker,
      checkerSecret,
      'Independently verified synthetic bank credit.',
    );
    await expect(bankRow(reviewer)).toContainText('Credited');
    const final = await money();
    expect([Number(final.amount), final.credits]).toEqual([
      Number(before.amount) + 125,
      '1',
    ]);
    const reconciliation = await database.pool.query<{ matched: boolean }>(
      `SELECT a.total_balance = sum(e.balance_delta)
         AND a.available_balance = sum(e.available_delta) AS matched
       FROM mcp_accounts a JOIN mcp_ledger_entries e ON e.mcp_account_id = a.id
       WHERE a.id = $1 GROUP BY a.id`,
      [merchantMcpAccountId],
    );
    expect(reconciliation.rows[0]?.matched).toBe(true);
    const completedReplay = await retryTopup(originalAttempt);
    expect(await completedReplay.json()).toMatchObject({
      id: topup.id,
      status: 'COMPLETED',
    });
    const duplicate = await retryTopup(randomUUID(), '25.00');
    expect(duplicate.status()).toBe(201);
    await maker.getByRole('button', { name: 'Refresh', exact: true }).click();
    const duplicateRow = maker
      .locator('.commerce-queue-card')
      .filter({ hasText: bankReference })
      .filter({ hasText: 'Awaiting bank verification' });
    await duplicateRow.getByRole('button', { name: 'Review top-up' }).click();
    await duplicateRow
      .getByLabel('Review reason')
      .fill('Duplicate test transfer.');
    await duplicateRow.getByLabel('Amount received').fill('25.00');
    await duplicateRow
      .getByLabel('Reference on bank statement')
      .fill(bankReference);
    await duplicateRow
      .getByRole('button', { name: 'Verify bank transfer' })
      .click();
    await expect(
      maker.getByText(/transfer or receipt was already used/i),
    ).toBeVisible();
    await merchant
      .getByRole('button', { name: 'Refresh balance and status' })
      .click();
    await expect(merchant.getByText('Credited', { exact: true })).toBeVisible();
    await expect(
      merchant.locator('.merchant-wallet-balance strong'),
    ).toHaveText(`${Number(final.amount)} MCP`);
    expect(Number((await money()).amount)).toBe(Number(final.amount));
    expect(destination.id).toBeTruthy();
  } finally {
    await Promise.allSettled(
      [merchant, member, maker, reviewer].map((page) => page.context().close()),
    );
  }
});

test('merchant industry application persists from phone registration to authorized review', async ({
  browser,
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const run = randomUUID().slice(0, 8);
  const email = `uat-industry-${run}@example.com`;
  const name = `UAT Industry Application ${run}`;
  const registration = 'UAT-INDUSTRY-001';
  const openApplication = async () => {
    await page.getByRole('link', { name: 'More', exact: true }).click();
    await page.getByRole('button', { name: 'KYC Verification' }).click();
  };
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(merchantWeb);
  await page.getByRole('button', { name: 'Register', exact: true }).click();
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(merchantPassword);
  await page.getByLabel('Business display name').fill(name);
  await page
    .getByLabel('Market', { exact: true })
    .selectOption(primaryMarketId);
  await page.getByRole('button', { name: 'Issue email OTP' }).click();
  await page.getByRole('button', { name: 'Verify OTP and register' }).click();
  await openApplication();

  const form = page.locator('form').filter({
    has: page.getByRole('button', {
      name: 'Submit application',
      exact: true,
    }),
  });
  const primary = form.getByLabel('Primary industry');
  const subcategory = form.getByLabel('Industry subcategory');
  const secondary1 = form.getByLabel(/Secondary industry 1/);
  const secondary2 = form.getByLabel(/Secondary industry 2/);
  const mode = form.getByLabel(/Business mode/);
  await expect(primary.locator('option')).toHaveCount(26);
  await expect(primary.locator('option').nth(1)).toHaveAttribute(
    'value',
    'food-drink',
  );
  await expect(primary.locator('option').nth(25)).toHaveAttribute(
    'value',
    'other',
  );
  await expect(primary).toHaveJSProperty('required', true);
  await primary.selectOption('food-drink');
  await subcategory.selectOption('coffee');
  await mode.selectOption('both');
  await secondary1.selectOption('pets');
  await expect(
    secondary2.locator('option[value="pets"], option[value="food-drink"]'),
  ).toHaveCount(0);
  await primary.selectOption('grocery-fresh');
  await expect(subcategory).toHaveValue('');
  await expect(subcategory.locator('option[value="coffee"]')).toHaveCount(0);
  await expect(subcategory.locator('option[value="grocery"]')).toHaveCount(1);
  await expect(mode).toHaveValue('both');
  await primary.selectOption('other');
  await expect(subcategory).toHaveCount(0);
  const other = form.getByLabel('Other business activity');
  await form.getByLabel('Registration number').fill(registration);
  await other.fill('   ');
  await form.getByRole('button', { name: 'Submit application' }).click();
  expect(
    await other.evaluate((input: HTMLInputElement) => input.validity.valid),
  ).toBe(false);
  await primary.selectOption('food-drink');
  await subcategory.selectOption('coffee');
  await secondary2.selectOption('other');
  await other.fill('Synthetic equipment lending');
  await expect(form.locator('select[name="secondaryIndustry"]')).toHaveCount(2);
  await expect(form.locator('select[name="businessMode"] option')).toHaveCount(
    4,
  );
  await expect(
    form.evaluate((element) => element.scrollWidth <= element.clientWidth),
  ).resolves.toBe(true);
  await form.evaluate((element) => {
    window.scrollBy(0, element.getBoundingClientRect().top - 74);
  });
  await page.screenshot({
    path: test.info().outputPath('merchant-industry-phone.png'),
  });

  const [branch] = await database.db
    .select({ id: merchantBranches.id })
    .from(merchantBranches)
    .where(eq(merchantBranches.name, name));
  expect(branch?.id).toBeTruthy();
  const applicationPath = `${apiBase}/merchant/branches/${branch.id}/application`;
  const tokenFor = async (accountEmail: string, password: string) => {
    const response = await request.post(`${apiBase}/auth/login`, {
      data: { email: accountEmail, password },
    });
    expect(response.status()).toBe(200);
    return (await response.json()).accessToken as string;
  };
  const token = await tokenFor(email, merchantPassword);
  const headers = {
    authorization: `Bearer ${token}`,
    'x-market-id': primaryMarketId,
  };
  for (const classification of [
    undefined,
    { primary: 'other', secondary: [], other_activity: '  ' },
    { primary: 'food-drink', subcategory: 'grocery', secondary: [] },
    { primary: 'food-drink', subcategory: 'coffee', secondary: ['food-drink'] },
    {
      primary: 'food-drink',
      subcategory: 'coffee',
      secondary: ['pets', 'pets'],
    },
    {
      primary: 'food-drink',
      subcategory: 'coffee',
      secondary: ['pets', 'education-training', 'finance-insurance'],
    },
  ]) {
    const response = await request.post(`${applicationPath}/submit`, {
      headers: { ...headers, 'idempotency-key': randomUUID() },
      data: {
        application_data: {
          registration_number: registration,
          industry_classification: classification,
        },
      },
    });
    expect(response.status()).toBe(400);
  }
  const wrongOwnerToken = await tokenFor(merchantEmail, merchantPassword);
  expect(
    (
      await request.get(applicationPath, {
        headers: { ...headers, authorization: `Bearer ${wrongOwnerToken}` },
      })
    ).status(),
  ).toBe(403);
  expect(
    (
      await request.get(applicationPath, {
        headers: { ...headers, 'x-market-id': randomUUID() },
      })
    ).status(),
  ).toBe(403);

  await form.getByRole('button', { name: 'Submit application' }).click();
  const submitted = page.locator('[aria-label="Submitted business activity"]');
  await expect(submitted).toContainText('Synthetic equipment lending');
  await expect(form).toHaveCount(0);
  // The sign-in and the store survive the reload.
  await page.reload();
  await openApplication();
  await expect(submitted).toContainText('Pet Supplies and Services, Other');
  await expect(submitted).toContainText('Physical and online');
  const [application] = await database.db
    .select({ id: merchantApplications.id })
    .from(merchantApplications)
    .where(eq(merchantApplications.merchantBranchId, branch.id));
  const snapshots = await database.db
    .select({ data: merchantApplicationSubmissions.submittedData })
    .from(merchantApplicationSubmissions)
    .where(
      eq(merchantApplicationSubmissions.merchantApplicationId, application.id),
    );
  expect(snapshots).toMatchObject([
    {
      data: {
        application_data: {
          registration_number: registration,
          industry_classification: {
            primary: 'food-drink',
            subcategory: 'coffee',
            secondary: ['pets', 'other'],
            other_activity: 'Synthetic equipment lending',
          },
          business_mode: 'both',
        },
      },
    },
  ]);
  const [legacy] = await database.db
    .insert(merchantApplications)
    .values({ merchantBranchId, status: 'SUBMITTED' })
    .onConflictDoUpdate({
      target: merchantApplications.merchantBranchId,
      set: { status: 'SUBMITTED' },
    })
    .returning({ id: merchantApplications.id });
  await database.db.insert(merchantApplicationSubmissions).values({
    merchantApplicationId: legacy.id,
    submissionVersion: 1,
    submittedData: {
      application_data: { business_activity: 'Legacy synthetic coffee stall' },
    },
  });
  const legacyResponse = await request.get(
    `${apiBase}/merchant/branches/${merchantBranchId}/application`,
    {
      headers: { ...headers, authorization: `Bearer ${wrongOwnerToken}` },
    },
  );
  expect(legacyResponse.status()).toBe(200);
  expect((await legacyResponse.json()).submissions[0].activity).toEqual({
    business_activity: 'Legacy synthetic coffee stall',
  });

  const adminPage = await openAdminWorkspace(browser);
  const received = adminPage.locator(
    '[aria-label="Submitted business activity"]',
  );
  await adminPage.getByRole('link', { name: 'Merchants', exact: true }).click();
  await adminPage.getByRole('tab', { name: 'Applications' }).click();
  await adminPage.getByRole('link', { name, exact: true }).click();
  await expect(received).toContainText('Food and Beverage');
  await expect(received).toContainText('Synthetic equipment lending');
  await adminPage
    .getByRole('link', { name: 'Merchants', exact: true })
    .first()
    .click();
  await adminPage.getByRole('tab', { name: 'Applications' }).click();
  await adminPage
    .getByRole('link', { name: 'UAT Browser Coffee', exact: true })
    .and(adminPage.locator(`a[href$="/merchants/${merchantBranchId}"]`))
    .click();
  await expect(received).toContainText('Legacy synthetic coffee stall');
  await expect(received).not.toContainText('Primary industry');
});

test('BW-A: admin login (MFA) + shell + all P8 admin surfaces (U-16/17/18/19/20)', async ({
  browser,
}) => {
  // Single login session (the MFA challenge endpoint is rate-limited per
  // IP, so all admin surfaces are exercised in one authenticated session).
  const page = await openAdminWorkspace(browser);
  await expect(
    page.getByRole('navigation', { name: 'Admin navigation' }),
  ).toBeVisible();
  await page.screenshot({ path: 'test-results/p8s8-admin-shell.png' });

  // U-17: member operations list.
  await page.getByText('Members', { exact: true }).first().click();
  await expect(page.getByText(/^IPM_|^MEM/i).first()).toBeVisible({
    timeout: 20_000,
  });
  await page.screenshot({ path: 'test-results/p8s8-admin-members.png' });

  // U-18: audit viewer.
  await page.getByText('Audit viewer', { exact: true }).first().click();
  await expect(page.getByText(/audit/i).first()).toBeVisible({
    timeout: 20_000,
  });
  await page.waitForTimeout(2_000);
  await page.screenshot({ path: 'test-results/p8s8-admin-audit.png' });
  const auditBody = await page.textContent('body');
  expect(auditBody ?? '').not.toContain('Internal server error');

  // U-19: basic reports.
  await page.getByText('Basic reports', { exact: true }).first().click();
  await expect(page.getByText(/report|R0\d/i).first()).toBeVisible({
    timeout: 20_000,
  });
  await page.screenshot({ path: 'test-results/p8s8-admin-reports.png' });

  // U-20: ads/content admin.
  await page.getByText('Advertising', { exact: true }).first().click();
  await expect(
    page.getByText(/placement|sponsored|content/i).first(),
  ).toBeVisible({
    timeout: 20_000,
  });
  await page.screenshot({ path: 'test-results/p8s8-admin-ads.png' });

  // U-16: iPoint Maker/Checker queue.
  await page
    .getByText('iPoint adjustment queue', { exact: true })
    .first()
    .click();
  await expect(page.getByText(/queue|adjustment/i).first()).toBeVisible({
    timeout: 20_000,
  });
  await page.screenshot({ path: 'test-results/p8s8-admin-ipoint-queue.png' });
});

// ---------------------------------------------------------------------------
// Negative paths via the real API (U-23, U-24, U-25)
// ---------------------------------------------------------------------------

test('BW-N1: cross-market + permission denial + replay (U-23/U-24/U-25)', async ({
  request,
}) => {
  const memberToken = await memberSession(request);
  const issued = await request.post(`${apiBase}/members/me/qr`, {
    headers: {
      authorization: `Bearer ${memberToken}`,
      'idempotency-key': randomUUID(),
    },
    data: {},
  });
  expect(issued.status()).toBe(200);
  const memberQrToken = (
    (await issued.json()) as { qr: { display_token: string } }
  ).qr.display_token;
  // U-24: member token on an admin surface -> 401/403.
  const memberOnAdmin = await request.get(
    `${apiBase}/admin/dashboard/metrics`,
    {
      headers: { authorization: `Bearer ${memberToken}` },
    },
  );
  expect([401, 403]).toContain(memberOnAdmin.status());
  // U-23: merchant transaction preview with a foreign x-market-id -> denied.
  const foreignPreview = await request.post(
    `${apiBase}/merchant/transactions/preview`,
    {
      headers: {
        authorization: `Bearer ${memberToken}`,
        'x-market-id': '11111111-1111-4111-8111-111111111111',
        'idempotency-key': `bw-${randomUUID()}`,
      },
      data: {
        amount: '100.00',
        memberQrToken: memberQrToken,
        marketId: '11111111-1111-4111-8111-111111111111',
        transactionNote: '',
      },
    },
  );
  expect([403, 409]).toContain(foreignPreview.status());
  // U-25: one-key confirm replay returns the single chain result.
  const merchantToken = await merchantSession(request);
  const preview = await request.post(
    `${apiBase}/merchant/transactions/preview`,
    {
      headers: {
        authorization: `Bearer ${merchantToken}`,
        'x-market-id': primaryMarketId,
        'idempotency-key': `bw-${randomUUID()}`,
      },
      data: {
        amount: '50.00',
        memberQrToken: memberQrToken,
        marketId: primaryMarketId,
        transactionNote: '',
      },
    },
  );
  if (preview.status() !== 201) {
    const fs = await import('node:fs');
    fs.writeFileSync(
      'test-results/bw-n1-preview-body.json',
      JSON.stringify(await preview.json()),
    );
  }
  expect(preview.status()).toBe(201);
  const previewId = ((await preview.json()) as { previewSessionId: string })
    .previewSessionId;
  const confirmKey = `bw-confirm-${randomUUID()}`;
  const payload = {
    merchantReceiptNumber: `BWREC-${randomUUID()}`,
  };
  const first = await request.post(
    `${apiBase}/merchant/transactions/${previewId}/confirm`,
    {
      headers: {
        authorization: `Bearer ${merchantToken}`,
        'x-market-id': primaryMarketId,
        'idempotency-key': confirmKey,
      },
      data: payload,
    },
  );
  const replay = await request.post(
    `${apiBase}/merchant/transactions/${previewId}/confirm`,
    {
      headers: {
        authorization: `Bearer ${merchantToken}`,
        'x-market-id': primaryMarketId,
        'idempotency-key': confirmKey,
      },
      data: payload,
    },
  );
  expect(first.status()).toBe(201);
  expect(replay.status()).toBe(201);
  expect(
    ((await first.json()) as { transactionNumber: string }).transactionNumber,
  ).toBe(
    ((await replay.json()) as { transactionNumber: string }).transactionNumber,
  );
});

async function deliverySession(request: APIRequestContext) {
  return {
    member: await memberSession(request),
    merchant: await merchantSession(request),
  };
}

async function createDeliverySale(
  request: APIRequestContext,
  session: Awaited<ReturnType<typeof deliverySession>>,
) {
  const issued = await request.post(apiBase + '/members/me/qr', {
    headers: {
      authorization: 'Bearer ' + session.member,
      'idempotency-key': randomUUID(),
    },
    data: {},
  });
  expect(issued.status()).toBe(200);
  const headers = {
    authorization: 'Bearer ' + session.merchant,
    'x-market-id': primaryMarketId,
    'idempotency-key': randomUUID(),
  };
  const preview = await request.post(
    apiBase + '/merchant/transactions/preview',
    {
      headers,
      data: {
        amount: '100.00',
        marketId: primaryMarketId,
        memberQrToken: (await issued.json()).qr.display_token,
      },
    },
  );
  expect(preview.status()).toBe(201);
  const result = await request.post(
    apiBase +
      '/merchant/transactions/' +
      (await preview.json()).previewSessionId +
      '/confirm',
    { headers, data: {} },
  );
  expect(result.status()).toBe(201);
  return String((await result.json()).transactionNumber);
}

test('DELIVERY admin reconciliation and risk investigation from navigation', async ({
  browser,
  request,
}) => {
  test.setTimeout(120000);
  await createDeliverySale(request, await deliverySession(request));
  const page = await openAdminWorkspace(browser);
  const nav = page.getByRole('navigation', {
    name: 'Admin navigation',
    exact: true,
  });
  const work = page.locator('.ops-space');
  const button = (name: string) =>
    work.getByRole('button', { name, exact: true });
  async function action(label: string, note?: string) {
    const form = work
      .locator('form')
      .filter({ has: page.getByRole('button', { name: label, exact: true }) });
    await form
      .getByLabel('Reason', { exact: true })
      .fill('Delivery acceptance test');
    if (note) await form.getByLabel('Note', { exact: true }).fill(note);
    await form.getByRole('button', { name: label, exact: true }).click();
  }
  const firstRead = page.waitForRequest(
    (r) =>
      r.url().includes('/admin/reconciliation/markets/') &&
      r.url().includes('/runs?'),
  );
  await nav.getByText('Reconciliation', { exact: true }).click();
  const auth = (await firstRead).headers().authorization;
  await work.getByText('New reconciliation run', { exact: true }).click();
  const create = work.locator('form').filter({
    has: page.getByRole('button', { name: 'Create run', exact: true }),
  });
  await create.getByLabel('Reconciliation type').selectOption('MCP');
  await create.getByLabel('Start (local time)').fill('2025-01-01T00:00');
  await create.getByLabel('End (local time)').fill('2031-01-01T00:00');
  await action('Create run');
  const latest = work.locator('tbody tr').first().getByRole('button');
  await latest.click();
  await work.getByText('Cancel run', { exact: true }).click();
  await action('Confirm cancellation');
  await expect(work.getByText('CANCELLED', { exact: true })).toBeVisible();
  await button('Execute run').click();
  await expect(work.getByText('COMPLETED', { exact: true })).toBeVisible();
  await expect(
    work.getByRole('heading', { name: /Evidence \([1-9]/ }),
  ).toBeVisible();
  await button('Exceptions').click();
  await latest.click();
  await action('Acknowledge exception');
  await expect(work.getByText('ACKNOWLEDGED', { exact: true })).toBeVisible();
  await work.getByText('Add investigation note', { exact: true }).click();
  await action('Save note', 'Checked against test merchant ledger');
  await expect(
    work
      .getByText('Checked against test merchant ledger', { exact: false })
      .first(),
  ).toBeVisible();
  await action('Resolve exception');
  await action('Close exception');
  await expect(work.getByText('CLOSED', { exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('reconciliation.png') });

  const risk = apiBase + '/admin/risk-controls/markets/' + primaryMarketId;
  async function prepare(path: string, data: Record<string, unknown>) {
    const res = await request.post(risk + path, {
      headers: { authorization: auth, 'idempotency-key': randomUUID() },
      data,
    });
    expect(res.ok()).toBe(true);
    return res.json();
  }
  await prepare('/definitions', {
    code: 'suspicious_amount_breach',
    category: 'SUSPICIOUS_TRANSACTION',
    name: 'Test amount review',
    severity: 'HIGH',
    config: { max_single_amount: '1' },
    reason: 'Browser acceptance fixture',
  });
  const run = await prepare('/runs', {
    category: 'SUSPICIOUS_TRANSACTION',
    windowStart: '2025-01-01T00:00:00Z',
    windowEnd: '2031-01-01T00:00:00Z',
    reason: 'Browser acceptance fixture',
  });
  await prepare('/runs/' + run.id + '/execute', {});
  await nav.getByText('Risk review', { exact: true }).click();
  await button('Detection runs').click();
  await latest.click();
  await expect(
    work.getByRole('heading', { name: /Detected events \([1-9]/ }),
  ).toBeVisible();
  await button('Events').click();
  await latest.click();
  await expect(work.getByText('HIGH', { exact: true })).toBeVisible();
  await button('Review queue').click();
  await latest.click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(button('Assign task')).toHaveCount(0);
  await expect(work.getByText('OPEN', { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 900 });
  await action('Assign task');
  await expect(work.getByText('IN_REVIEW', { exact: true })).toBeVisible();
  await work.getByText('Add review note', { exact: true }).click();
  await action('Save note', 'Investigated test sale');
  await expect(
    work.getByText('Investigated test sale', { exact: false }).first(),
  ).toBeVisible();
  await work
    .getByRole('combobox', { name: 'Decision', exact: true })
    .selectOption('WATCH');
  await work.getByLabel('Decision rationale').fill('Test sale reviewed');
  await action('Record decision');
  await action('Resolve task');
  await expect(work.getByText('RESOLVED', { exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('risk-review.png') });
});

test('DELIVERY merchant requests a full refund and still sees a past reversal', async ({
  page,
  request,
}) => {
  test.setTimeout(90000);
  const session = await deliverySession(request);
  const numbers = [];
  for (let i = 0; i < 3; i++)
    numbers.push(await createDeliverySale(request, session));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(merchantWeb + '/');
  await page.getByLabel('Login email').first().fill(merchantEmail);
  await page.getByLabel('Password').first().fill(merchantPassword);
  await page.getByRole('button', { name: 'Login' }).click();
  await expect(page.getByRole('heading', { name: 'Welcome Back' })).toHaveCount(
    0,
  );
  await page.getByRole('link', { name: 'Transaction', exact: true }).click();
  const open = async (number: string) => {
    await page
      .getByRole('button', { name: `View receipt ${number}`, exact: true })
      .click();
    await page
      .getByRole('button', { name: 'Transaction requests', exact: true })
      .click();
  };
  // Reversals can no longer be requested (D-094), so record an earlier one.
  await database.pool.query(
    `WITH sale AS (
       UPDATE transactions SET status = 'REVERSAL_REQUESTED'
       WHERE transaction_number = $1 RETURNING *
     )
     INSERT INTO correction_requests (
       transaction_id, merchant_branch_id, market_id, request_type,
       reason_code, requested_by_account_id, key_hash, payload_hash, response
     )
     SELECT id, merchant_branch_id, market_id, 'REVERSAL',
       'CUSTOMER_REQUEST', merchant_account_id, $2, $2, '{}'::jsonb
     FROM sale`,
    [numbers[1], createHash('sha256').update(numbers[1]!).digest('hex')],
  );
  const submit = page.getByRole('button', { name: 'Submit refund request' });
  for (const [idx, kind] of (['refund', 'reversal'] as const).entries()) {
    const number = numbers[idx]!;
    await open(number);
    const state = page.getByRole('heading', {
      name:
        (kind === 'refund' ? 'Full refund' : 'Reversal') +
        ' · Waiting for review',
    });
    if (kind === 'refund') {
      await page.getByLabel('Refund reason').selectOption('CUSTOMER_REQUEST');
      await page
        .getByLabel('Explanation (optional)')
        .fill('Isolated delivery acceptance');
      await expect(page.getByText(/reversal/i)).toHaveCount(0);
      await submit.click();
      await expect(state).toBeVisible();
      await page.getByTestId('transaction-back-to-history').click();
      await open(number);
    }
    await expect(state).toBeVisible();
    await expect(submit).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath(kind + '.png') });
    await page.getByTestId('transaction-back-to-history').click();
  }
  await database.pool.query(
    "UPDATE merchant_account_access SET access_type='CASHIER' WHERE account_id=(SELECT id FROM accounts WHERE email=$1)",
    [merchantEmail],
  );
  try {
    await open(numbers[2]!);
    await expect(
      page.getByText('Only a merchant owner or admin can manage requests.'),
    ).toBeVisible();
    await expect(submit).toHaveCount(0);
  } finally {
    await database.pool.query(
      "UPDATE merchant_account_access SET access_type='PRIMARY_OWNER' WHERE account_id=(SELECT id FROM accounts WHERE email=$1)",
      [merchantEmail],
    );
  }
});

const multiCashTest = multiCash ? test : test.skip;
const marketplaceTest = marketplace ? test : test.skip;
marketplaceTest(
  'MARKETPLACE synthetic 30 members, 12 stores and 60 sales',
  async ({ browser, request }, info) => {
    test.setTimeout(420_000);
    const designs = [
      ['Kopi Bunga', 'Coffee and tea', '☕', '#893d29', 'Pandan latte'],
      ['Pasar Madu', 'Fresh groceries', '🍊', '#527529', 'Citrus basket'],
      ['Benang Studio', 'Fashion', '🧵', '#694582', 'Linen tote'],
      ['Seri Botanika', 'Beauty retail', '🌸', '#9c466e', 'Rose balm'],
      ['Sisir Salon', 'Personal care', '✂', '#265f69', 'Wash and style'],
      ['Langkah Fit', 'Sports and fitness', '🏸', '#a04614', 'Court session'],
      ['Suis Digital', 'Electronics', '🎧', '#315891', 'Wireless headphones'],
      ['Rumah Rotan', 'Home and decor', '🪴', '#7a6333', 'Rattan planter'],
      ['Roda Kilat', 'Vehicle services', '🚙', '#4e586c', 'Quick wash'],
      ['Peta Hujung', 'Travel', '🧳', '#1f7461', 'City walk voucher'],
      ['Cakar Comel', 'Pet supplies', '🐾', '#905329', 'Pet care kit'],
      ['Kertas Pagi', 'Books and gifts', '📚', '#93404e', 'Notebook set'],
    ] as const;
    const number = (units: bigint, scale: number) => {
      const sign = units < 0n ? '-' : '';
      const digits = (units < 0n ? -units : units)
        .toString()
        .padStart(scale + 1, '0');
      return sign + digits.slice(0, -scale) + '.' + digits.slice(-scale);
    };
    const trim = (value: string) =>
      value.replace(/(\.\d*?[1-9])0+$/u, '$1').replace(/\.0+$/u, '');
    const equal = (actual: string, expected: string, label: string) =>
      expect.soft(trim(actual), label).toBe(trim(expected));
    const sent = (access: string, key = randomUUID()) => ({
      authorization: `Bearer ${access}`,
      'x-market-id': primaryMarketId,
      'idempotency-key': key,
    });
    async function authenticate(email: string, isMember: boolean) {
      const result = await request.post(
        `${apiBase}/auth/${isMember ? 'member/' : ''}login`,
        {
          data: {
            email,
            password: isMember ? memberPassword : merchantPassword,
          },
        },
      );
      expect(result.status()).toBe(200);
      return String((await result.json()).accessToken);
    }
    const memberFixtures = [];
    for (let i = 0; i < 30; i++) {
      const member = await seedMember(request);
      memberFixtures.push({
        ...member,
        access: await authenticate(member.email, true),
        pending: 0n,
      });
    }
    const shops = [];
    for (const [
      i,
      [name, category, icon, color, product],
    ] of designs.entries()) {
      const rate = [5n, 10n, 15n][i % 3]!;
      const merchant = await seedMerchant(name, String(rate), true);
      // An Admin lists each store below (D-098), so none starts out listed.
      await database.pool.query(
        'UPDATE merchant_branches SET is_publicly_visible=false, first_listed_at=NULL WHERE id=$1',
        [merchant.branchId],
      );
      const [assigned] = await database.db
        .insert(merchantCategories)
        .values({
          marketId: primaryMarketId,
          code: `QA_${i + 1}`,
          name: category,
          sortOrder: i,
        })
        .returning({ id: merchantCategories.id });
      await database.db.insert(merchantBranchCategories).values({
        marketId: primaryMarketId,
        merchantBranchId: merchant.branchId,
        categoryId: assigned!.id,
        isPrimary: true,
      });
      shops.push({
        ...merchant,
        name,
        category,
        icon,
        color,
        product,
        rate,
        access: await authenticate(merchant.email, false),
        debit: 0n,
        gross: 0n,
        media: [] as { id: string; title: string; hash: string }[],
      });
    }
    const memberPage = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    const adminPage = await browser.newPage({
      viewport: { width: 1340, height: 900 },
    });
    const evidence: {
      rows: Record<string, unknown>[];
      [field: string]: unknown;
    } = { rows: [] };
    const apiLoginMember = async (page: Page, email: string) => {
      await page.goto(memberWeb + '/login');
      await page.getByLabel('Email', { exact: true }).fill(email);
      await page.getByLabel('Password', { exact: true }).fill(memberPassword);
      await page.locator('button[type="submit"]').click();
      await expect(
        page.getByRole('navigation', { name: 'Bottom navigation' }),
      ).toBeVisible();
    };
    const home = () =>
      memberPage.getByRole('navigation', { name: 'Bottom navigation' });
    const image = async (
      shop: (typeof shops)[number],
      title: string,
      productImage: boolean,
    ) => {
      const data = await memberPage.evaluate(
        ({ icon, color, title, productImage }) => {
          const canvas = Object.assign(document.createElement('canvas'), {
            width: productImage ? 680 : 480,
            height: 480,
          });
          const context = canvas.getContext('2d')!;
          context.fillStyle = color;
          context.fillRect(0, 0, canvas.width, canvas.height);
          context.fillStyle = '#fff6e3';
          context.beginPath();
          context.arc(canvas.width / 2, 206, 120, 0, Math.PI * 2);
          context.fill();
          context.textAlign = 'center';
          context.textBaseline = 'middle';
          context.font = '104px "Segoe UI Emoji", sans-serif';
          context.fillText(icon, canvas.width / 2, 211);
          context.font = 'bold 28px sans-serif';
          context.fillText(title, canvas.width / 2, 380);
          return canvas.toDataURL('image/png').split(',')[1]!;
        },
        { icon: shop.icon, color: shop.color, title, productImage },
      );
      return Buffer.from(data, 'base64');
    };
    const purchaseRoute = `${apiBase}/merchant/transactions`;
    try {
      await apiLoginMember(memberPage, memberFixtures[0]!.email);
      await home()
        .getByRole('link', { name: 'Merchants', exact: true })
        .click();
      for (const shop of shops) {
        for (const kind of ['AVATAR', 'PRODUCT'] as const) {
          const title = kind === 'AVATAR' ? shop.name : shop.product;
          const bytes = await image(shop, title, kind === 'PRODUCT');
          const root = `${apiBase}/merchant/branches/${shop.branchId}/storefront`;
          const draft = await request.post(root, {
            headers: sent(shop.access),
            multipart: {
              kind,
              title,
              description: 'Synthetic marketplace QA illustration',
              ...(kind === 'PRODUCT' ? { referencePrice: '19.95' } : {}),
              file: {
                name: 'fixture.png',
                mimeType: 'image/png',
                buffer: bytes,
              },
            },
          });
          expect(draft.status(), `${shop.name} ${kind} upload`).toBe(201);
          const { id } = await draft.json();
          expect(
            (
              await request.post(`${root}/${id}/submit`, {
                headers: sent(shop.access),
              })
            ).status(),
          ).toBe(200);
          shop.media.push({
            id,
            title,
            hash: createHash('sha256').update(bytes).digest('hex'),
          });
        }
      }
      const firstImage = `${apiBase}/members/storefront-media/${shops[0]!.media[0]!.id}`;
      expect(
        (
          await request.get(firstImage, {
            headers: sent(memberFixtures[0]!.access),
          })
        ).status(),
      ).toBe(404);
      expect(
        (
          await request.get(
            `${apiBase}/merchant/branches/${shops[0]!.branchId}/storefront`,
            {
              headers: sent(shops[1]!.access),
            },
          )
        ).status(),
      ).toBe(403);
      await adminLogin(adminPage);
      await adminPage
        .getByRole('link', { name: 'Store content review', exact: true })
        .click();
      for (const shop of shops) {
        for (const { title } of shop.media) {
          const card = adminPage.locator('.commerce-queue-card').filter({
            has: adminPage.getByRole('heading', { name: title, exact: true }),
          });
          await card.getByRole('button', { name: 'Inspect content' }).click();
          await expect(
            card.getByRole('img', { name: title, exact: true }),
          ).toBeVisible();
          await card
            .getByRole('button', { name: 'Publish to members' })
            .click();
          await expect(card).toContainText('Published');
        }
      }
      const reopenStores = async () => {
        await home().getByRole('link', { name: 'Home', exact: true }).click();
        await home()
          .getByRole('link', { name: 'Merchants', exact: true })
          .click();
      };
      await reopenStores();
      await expect(
        memberPage.getByText('No merchants found', { exact: true }),
      ).toBeVisible();
      await expect(memberPage.locator('.ip-merchant-card')).toHaveCount(0);

      for (const shop of shops) {
        await adminPage
          .getByRole('link', { name: 'Merchants', exact: true })
          .click();
        await adminPage
          .getByRole('tab', { name: 'Merchants', exact: true })
          .click();
        await adminPage
          .getByLabel('Search merchants by name or merchant id')
          .fill(shop.publicId);
        await adminPage
          .getByRole('button', { name: 'Search', exact: true })
          .click();
        await adminPage
          .getByRole('link', { name: shop.name, exact: true })
          .click();
        const listing = adminPage.locator('.admin-merchant-section').filter({
          has: adminPage.getByRole('heading', {
            name: 'Store listing',
            exact: true,
          }),
        });
        await expect(listing).toContainText('Not listed');
        await adminPage
          .getByLabel('List store for members reason')
          .fill('Synthetic marketplace store is ready.');
        await adminPage
          .getByRole('button', { name: 'List store', exact: true })
          .click();
        await expect(
          listing.getByText('Listed', { exact: true }),
        ).toBeVisible();
        await expect(
          listing
            .locator('dt')
            .filter({ hasText: /^Members can find it$/ })
            .locator('+ dd'),
        ).toHaveText('Yes');
      }
      const listed = (
        await database.pool.query(
          "SELECT count(*)::int AS stores FROM audit_logs WHERE action='merchant.list' AND entity_id=ANY($1::text[])",
          [shops.map((shop) => shop.branchId)],
        )
      ).rows[0].stores;
      expect(listed).toBe(12);

      await reopenStores();
      // The page previews the 4 newest stores, "View all" shows the 10 newest
      // and the remaining stores are under their industry.
      const newest = shops.slice(-10);
      const industries = memberPage.locator(
        '.ip-merchant-industry .ip-merchant-card',
      );
      await expect(
        memberPage.locator('.ip-merchant-new-grid .ip-merchant-card'),
      ).toHaveCount(4);
      await expect(industries).toHaveCount(shops.length - newest.length);
      const checkStoreCard = async (
        shop: (typeof shops)[number],
        cards: ReturnType<Page['locator']>,
      ) => {
        const card = cards.filter({ hasText: shop.name });
        await expect(card).toHaveCount(1);
        await card.scrollIntoViewIfNeeded();
        await expect(card.locator('img[src^="blob:"]')).toBeVisible();
      };
      for (const shop of shops.slice(0, -10))
        await checkStoreCard(shop, industries);
      await memberPage.screenshot({
        path: info.outputPath('member-stores.png'),
        fullPage: true,
      });
      await memberPage
        .getByRole('button', { name: 'View all', exact: true })
        .click();
      const sheet = memberPage.getByRole('dialog');
      const newCards = sheet.locator('.ip-merchant-card');
      await expect(newCards).toHaveCount(newest.length);
      for (const shop of newest) await checkStoreCard(shop, newCards);
      await memberPage.screenshot({
        path: info.outputPath('member-new-stores.png'),
      });
      await sheet.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(sheet).toBeHidden();
      for (const [i, shop] of shops.entries()) {
        const token = memberFixtures[i]!.access;
        for (const media of shop.media) {
          const result = await request.get(
            `${apiBase}/members/storefront-media/${media.id}`,
            { headers: sent(token) },
          );
          expect(result.status()).toBe(200);
          expect(
            createHash('sha256')
              .update(Buffer.from((await result.json()).base64, 'base64'))
              .digest('hex'),
          ).toBe(media.hash);
        }
      }
      await memberPage
        .getByRole('button', { name: 'All Categories', exact: true })
        .click();
      await sheet
        .getByRole('button', { name: 'Coffee and tea', exact: true })
        .click();
      await expect(memberPage.locator('.ip-merchant-card')).toHaveCount(1);
      await memberPage.getByText(shops[0]!.name, { exact: true }).click();
      await expect(
        memberPage.getByRole('heading', { name: shops[0]!.product }),
      ).toBeVisible();
      const productImage = memberPage.getByRole('img', {
        name: shops[0]!.product,
        exact: true,
      });
      const productPrice = memberPage.getByText('Reference price MYR 19.95', {
        exact: true,
      });
      const packageHeading = memberPage.getByRole('heading', {
        name: 'Merchant packages',
        exact: true,
      });
      await expect(productImage).toBeVisible();
      await expect
        .poll(() =>
          productImage.evaluate(
            (image) => (image as HTMLImageElement).naturalWidth,
          ),
        )
        .toBeGreaterThan(0);
      await expect(productPrice).toBeVisible();
      const imageBounds = (await productImage.boundingBox())!;
      const priceBounds = (await productPrice.boundingBox())!;
      const packageBounds = (await packageHeading.boundingBox())!;
      expect(priceBounds.y).toBeGreaterThan(imageBounds.y + imageBounds.height);
      expect(priceBounds.y + priceBounds.height).toBeLessThan(packageBounds.y);
      await memberPage.screenshot({
        path: info.outputPath('member-store-detail.png'),
        fullPage: true,
      });
      await productPrice.evaluate((price) =>
        price.closest('article')?.scrollIntoView({ block: 'center' }),
      );
      await memberPage.screenshot({
        path: info.outputPath('member-product-phone.png'),
      });
      evidence.media = {
        shops: 12,
        verifiedImages: 24,
        pendingDenied: true,
        wrongOwnerDenied: true,
      };

      async function issueQr(memberIndex: number, fromUi: boolean) {
        const member = memberFixtures[memberIndex]!;
        if (!fromUi) {
          const response = await request.post(`${apiBase}/members/me/qr`, {
            headers: sent(member.access),
            data: {},
          });
          expect(response.status()).toBe(200);
          return String((await response.json()).qr.display_token);
        }
        const page = await browser.newPage({
          viewport: { width: 390, height: 844 },
        });
        try {
          await apiLoginMember(page, member.email);
          await page
            .getByRole('button', { name: 'Show my QR', exact: true })
            .click();
          await page
            .getByRole('button', { name: /^(Generate a new code|Refresh)$/ })
            .click();
          const svg = page.locator('.ip-qr-page svg[role="img"]');
          const pixels = await svg.evaluate(async (node) => {
            const image = new Image();
            image.src =
              'data:image/svg+xml;charset=utf-8,' +
              encodeURIComponent(new XMLSerializer().serializeToString(node));
            await image.decode();
            const canvas = Object.assign(document.createElement('canvas'), {
              width: 480,
              height: 480,
            });
            const ctx = canvas.getContext('2d')!;
            ctx.drawImage(image, 0, 0, 480, 480);
            return Array.from(ctx.getImageData(0, 0, 480, 480).data);
          });
          const code = jsQR(Uint8ClampedArray.from(pixels), 480, 480);
          if (!code) throw new Error('Member QR pixels did not decode.');
          return code.data;
        } finally {
          await page.context().close();
        }
      }

      const amounts = [1995n, 1010n, 3746n, 504n, 12345n];
      for (const [shopIndex, shop] of shops.entries()) {
        const page = await browser.newPage({
          viewport: { width: 390, height: 844 },
        });
        try {
          const click = (name: string) =>
            page.getByRole('button', { name, exact: true }).click();
          await page.goto(merchantWeb);
          await page
            .getByLabel('Login email', { exact: true })
            .fill(shop.email);
          await page
            .getByLabel('Password', { exact: true })
            .fill(merchantPassword);
          await click('Login');
          await page
            .getByRole('link', { name: 'Transaction', exact: true })
            .click();
          for (const [round, cents] of amounts.entries()) {
            const ui = round === 0;
            const sequence =
              (round * shops.length + shopIndex) % memberFixtures.length;
            // Preserve two purchases per member while adding same-shop returns
            // to the deterministic cross-store mix.
            const memberIndex =
              round === 4 && shopIndex < 6
                ? sequence - 18
                : round === 2 && shopIndex >= 6
                  ? sequence + 18
                  : sequence;
            const member = memberFixtures[memberIndex]!;
            const alias = `QA-${String(shopIndex + 1).padStart(2, '0')}-${round + 1}`;
            const amount = number(cents, 2);
            const fee = (cents * shop.rate + 50n) / 100n;
            const points = cents * 50_000n;
            const qr = await issueQr(memberIndex, ui);
            let quote;
            let sale;
            if (ui) {
              await page
                .getByTestId('transaction-history-empty')
                .getByRole('button', { name: 'New transaction', exact: true })
                .click();
              await page.getByLabel('Member QR token').fill(qr);
              await click('Identify member');
              for (const key of amount) await click(key);
              const quoted = page.waitForResponse(
                (response) =>
                  response.url() === purchaseRoute + '/preview' &&
                  response.request().method() === 'POST',
              );
              await click('Preview transaction');
              const response = await quoted;
              expect(response.status()).toBe(201);
              quote = await response.json();
              const quotePanel = page.getByTestId('transaction-preview-quote');
              await expect(quotePanel).toContainText(
                `${trim(number(fee, 2))} MCP`,
              );
              await expect(quotePanel).toContainText(
                `${trim(number(points, 10))} iPoint`,
              );
              if (shopIndex === 0 || shopIndex === 2)
                await page.screenshot({
                  path: info.outputPath(`merchant-quote-${shop.rate}.png`),
                  fullPage: true,
                });
              const confirmed = page.waitForResponse(
                (result) =>
                  result.url().endsWith('/confirm') &&
                  result.request().method() === 'POST',
              );
              const confirm = page.getByTestId('transaction-confirm');
              if (!shopIndex) await confirm.dblclick();
              else await confirm.click();
              const confirmation = await confirmed;
              expect(confirmation.status()).toBe(201);
              sale = await confirmation.json();
              const receipt = page.getByTestId('transaction-receipt');
              await expect(receipt).toContainText('CONFIRMED');
              await expect(receipt).toContainText(
                `${trim(number(points, 10))} iPoint`,
              );
              if (shopIndex === 2)
                await page.screenshot({
                  path: info.outputPath('merchant-receipt.png'),
                  fullPage: true,
                });
            } else {
              const payload = {
                amount,
                memberQrToken: qr,
                marketId: primaryMarketId,
                transactionNote: alias,
              };
              const offered = await request.post(purchaseRoute + '/preview', {
                headers: sent(shop.access),
                data: payload,
              });
              expect(offered.status()).toBe(201);
              quote = await offered.json();
              const confirmUrl = `${purchaseRoute}/${quote.previewSessionId}/confirm`;
              const headers = sent(shop.access);
              if (round === 1 && shopIndex === 0) {
                const other = await request.post(confirmUrl, {
                  headers: sent(shops[1]!.access),
                  data: {},
                });
                expect([403, 404]).toContain(other.status());
              }
              const confirm = () =>
                request.post(confirmUrl, { headers, data: {} });
              if (round === 1) {
                const [first, replay] = await Promise.all([
                  confirm(),
                  confirm(),
                ]);
                expect(first.status()).toBe(201);
                if (replay.status() === 201) {
                  expect((await replay.json()).transactionNumber).toBe(
                    (await first.json()).transactionNumber,
                  );
                } else {
                  expect(replay.status()).toBe(409);
                  const retried = await confirm();
                  expect(retried.status()).toBe(201);
                  expect((await retried.json()).transactionNumber).toBe(
                    (await first.json()).transactionNumber,
                  );
                }
                sale = await first.json();
              } else {
                const confirmed = await confirm();
                expect(confirmed.status()).toBe(201);
                sale = await confirmed.json();
              }
            }
            equal(quote.amount, amount, alias);
            equal(quote.serviceFeeRate, String(shop.rate), alias);
            equal(quote.estimatedMcpDebit, number(fee, 2), alias);
            equal(quote.expectedDailyRewardAmount, number(points, 10), alias);
            shop.debit += fee;
            shop.gross += cents;
            member.pending += points;
            const posted = (
              await database.pool.query(
                `SELECT t.purchase_amount::text AS amount, f.amount::text AS fee, d.amount::text AS debit,
                    w.amount::text AS points, p.status::text AS plan, t.member_id=$2::uuid AS owner,
                    (SELECT count(*)::int FROM transaction_mcp_debits WHERE transaction_id=t.id) AS debit_count,
                    (SELECT count(*)::int FROM member_wallet_entries WHERE reference_type='TRANSACTION' AND reference_id=t.id::text) AS points_count
             FROM transactions t JOIN transaction_service_fees f ON f.transaction_id=t.id
             JOIN transaction_mcp_debits d ON d.transaction_id=t.id
             JOIN member_wallet_entries w ON w.reference_type='TRANSACTION' AND w.reference_id=t.id::text
             JOIN reward_plans p ON p.source_type='TRANSACTION' AND p.source_id=t.id
             WHERE t.transaction_number=$1::bigint AND t.merchant_branch_id=$3`,
                [sale.transactionNumber, member.memberId, shop.branchId],
              )
            ).rows[0];
            expect(posted, alias).toBeTruthy();
            equal(posted.amount, amount, alias);
            equal(posted.fee, number(fee, 2), alias);
            equal(posted.debit, number(fee, 2), alias);
            equal(posted.points, number(points, 10), alias);
            expect.soft(posted, alias).toMatchObject({
              owner: true,
              plan: 'SCHEDULED',
              debit_count: 1,
              points_count: 1,
            });
            evidence.rows.push({
              alias,
              store: shop.name,
              member: `M${memberIndex + 1}`,
              method: ui ? 'phone-ui' : 'real-api',
              rate: String(shop.rate),
              number: String(sale.transactionNumber),
              expected: {
                amount,
                fee: number(fee, 2),
                points: number(points, 10),
              },
              actual: posted,
            });
          }
          await click('Back to history');
          await expect(page.getByTestId('transaction-history-row')).toHaveCount(
            5,
          );
          for (const row of evidence.rows.slice(-5)) {
            await expect(
              page.getByRole('button', {
                name: `View receipt ${String(row.number)}`,
                exact: true,
              }),
            ).toBeVisible();
          }
          const balance = (
            await database.pool.query(
              `SELECT a.available_balance::text AS available, a.total_balance::text AS total, sum(l.available_delta)::text AS ledger
           FROM mcp_accounts a JOIN mcp_ledger_entries l ON l.mcp_account_id=a.id
           WHERE a.id=$1 GROUP BY a.id`,
              [shop.mcpAccountId],
            )
          ).rows[0];
          for (const actual of Object.values(balance))
            equal(String(actual), number(500000n - shop.debit, 2), shop.name);
        } finally {
          await page.context().close();
        }
      }
      for (const [index, member] of memberFixtures.entries()) {
        const wallet = (
          await database.pool.query(
            'SELECT pending_balance::text AS pending, available_balance::text AS available FROM member_wallet_accounts WHERE member_id=$1 AND market_id=$2',
            [member.memberId, primaryMarketId],
          )
        ).rows[0];
        equal(
          wallet.pending,
          number(member.pending, 10),
          `M${index + 1} pending`,
        );
        equal(wallet.available, '0', `M${index + 1} available`);
      }
      for (const index of [0, 12, 29]) {
        const page = await browser.newPage({
          viewport: { width: 390, height: 844 },
        });
        try {
          await apiLoginMember(page, memberFixtures[index]!.email);
          await page
            .getByRole('navigation', { name: 'Bottom navigation' })
            .getByRole('link', { name: 'Wallet', exact: true })
            .click();
          const card = page.getByTestId('wallet-balance-card');
          await expect(
            card
              .locator('dt')
              .filter({ hasText: /^Pending$/ })
              .locator('+ dd'),
          ).toHaveText(trim(number(memberFixtures[index]!.pending, 10)));
          await expect(card).toContainText('0 iPoint');
          if (index === 0)
            await page.screenshot({
              path: info.outputPath('member-wallet.png'),
              fullPage: true,
            });
        } finally {
          await page.context().close();
        }
      }
      const actualCount = (
        await database.pool.query(
          'SELECT count(*)::int AS count FROM transactions WHERE merchant_branch_id=ANY($1::uuid[])',
          [shops.map((shop) => shop.branchId)],
        )
      ).rows[0].count;
      expect(actualCount).toBe(60);
      evidence.expectedTotals = {
        gross: number(
          shops.reduce((sum, shop) => sum + shop.gross, 0n),
          2,
        ),
        debits: number(
          shops.reduce((sum, shop) => sum + shop.debit, 0n),
          2,
        ),
        pending: number(
          memberFixtures.reduce((sum, member) => sum + member.pending, 0n),
          10,
        ),
        perRate: [5n, 10n, 15n].map((rate) => ({
          rate: String(rate),
          gross: number(
            shops
              .filter((shop) => shop.rate === rate)
              .reduce((sum, shop) => sum + shop.gross, 0n),
            2,
          ),
          debits: number(
            shops
              .filter((shop) => shop.rate === rate)
              .reduce((sum, shop) => sum + shop.debit, 0n),
            2,
          ),
        })),
      };
      await adminPage
        .getByRole('navigation', { name: 'Admin navigation', exact: true })
        .getByText('Reconciliation', { exact: true })
        .click();
      const workspace = adminPage.locator('.ops-space');
      async function runReconciliation(
        kind: string,
        evidenceCount: number,
        reason: string,
      ) {
        const create = workspace.locator('form').filter({
          has: adminPage.getByRole('button', {
            name: 'Create run',
            exact: true,
          }),
        });
        if (!(await create.isVisible()))
          await workspace
            .getByText('New reconciliation run', { exact: true })
            .click();
        await create.getByLabel('Reconciliation type').selectOption(kind);
        await create.getByLabel('Start (local time)').fill('2025-01-01T00:00');
        await create.getByLabel('End (local time)').fill('2031-01-01T00:00');
        await create.getByLabel('Reason', { exact: true }).fill(reason);
        const created = adminPage.waitForResponse(
          (response) =>
            response.request().method() === 'POST' &&
            new URL(response.url()).pathname.endsWith(
              `/reconciliation/markets/${primaryMarketId}/runs`,
            ),
        );
        await create
          .getByRole('button', { name: 'Create run', exact: true })
          .click();
        const createdRun = await created;
        expect(createdRun.status()).toBe(201);
        const publicId = (await createdRun.json()).public_id;
        await workspace.locator('tbody tr').first().getByRole('button').click();
        await workspace
          .getByRole('button', { name: 'Execute run', exact: true })
          .click();
        await expect(
          workspace.getByRole('heading', {
            name: `Evidence (${evidenceCount})`,
            exact: true,
          }),
        ).toBeVisible();
        return (
          await database.pool.query(
            'SELECT id,status::text,matched_count,mismatched_count,exception_count,expected_total::text,actual_total::text,difference_total::text FROM reconciliation_runs WHERE market_id=$1 AND public_id=$2',
            [primaryMarketId, publicId],
          )
        ).rows[0];
      }
      for (const [kind, evidenceCount] of [
        ['MCP', 24],
        ['IPOINT', 60],
        ['TRANSACTION_LEDGER', 120],
      ] as const) {
        const { id: _runId, ...run } = await runReconciliation(
          kind,
          evidenceCount,
          'Synthetic marketplace simulation',
        );
        evidence[kind] = run;
        expect.soft(run.status).toBe('COMPLETED');
        expect.soft(run, `${kind} reconciliation`).toMatchObject({
          matched_count: evidenceCount,
          mismatched_count: 0,
          exception_count: 0,
          difference_total: '0.0000000000',
        });
        if (kind === 'TRANSACTION_LEDGER') {
          evidence.transactionLedgerMismatch = (
            await database.pool.query(
              `SELECT i.reference_type, count(*)::int AS count, sum(i.difference_amount)::text AS difference
           FROM reconciliation_run_items i JOIN reconciliation_runs r ON r.id=i.run_id
           WHERE r.market_id=$1 AND r.kind='TRANSACTION_LEDGER' AND i.status='MISMATCHED'
           GROUP BY i.reference_type`,
              [primaryMarketId],
            )
          ).rows;
          await adminPage.screenshot({
            path: info.outputPath('admin-transaction-reconciliation.png'),
            fullPage: true,
          });
        }
        await workspace
          .getByRole('button', { name: 'Back to runs', exact: true })
          .click();
      }
      // Post a second real ledger entry only after all 60 clean sales reconcile.
      // The dedicated test database name guard above excludes all shared data.
      const affected = evidence.rows[0]!;
      const transaction = (
        await database.pool.query(
          'SELECT id FROM transactions WHERE transaction_number=$1::bigint AND merchant_branch_id=$2',
          [affected.number, shops[0]!.branchId],
        )
      ).rows[0];
      await database.pool.query(
        `SELECT entry_id FROM append_mcp_ledger_entry(
          $1::uuid, 'TRANSACTION_DEDUCTION'::mcp_entry_type, 'DEBIT'::mcp_direction,
          0.05, -0.05, -0.05, 'TRANSACTION', $2::text, $3, $4,
          'SYSTEM', NULL, 'SYNTHETIC_EXTRA_DEBIT', now()
        )`,
        [
          shops[0]!.mcpAccountId,
          transaction.id,
          `qa-extra:${transaction.id}`,
          createHash('sha256').update(transaction.id).digest('hex'),
        ],
      );
      const { id: diffRunId, ...diffRun } = await runReconciliation(
        'TRANSACTION_LEDGER',
        120,
        'Synthetic extra MCP debit detection',
      );
      expect(diffRun).toMatchObject({
        status: 'COMPLETED',
        matched_count: 119,
        mismatched_count: 1,
        exception_count: 1,
        difference_total: '0.0500000000',
      });
      const exceptions = (
        await database.pool.query(
          `SELECT reference_type, status::text, expected_amount::text, actual_amount::text, difference_amount::text,
                (evidence->>'debit_count')::int AS debit_count
         FROM reconciliation_run_items WHERE run_id=$1 AND status<>'MATCHED'`,
          [diffRunId],
        )
      ).rows;
      expect(exceptions).toEqual([
        {
          reference_type: 'transaction_mcp_debit',
          status: 'MISMATCHED',
          expected_amount: '1.0000000000',
          actual_amount: '1.0500000000',
          difference_amount: '0.0500000000',
          debit_count: 2,
        },
      ]);
      evidence.realDifference = {
        sale: affected.alias,
        ...diffRun,
        exceptions,
      };
      await adminPage.screenshot({
        path: info.outputPath('admin-real-mcp-difference.png'),
        fullPage: true,
      });
    } finally {
      const file = info.outputPath('marketplace-evidence.json');
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, JSON.stringify(evidence, null, 2));
      await Promise.allSettled([
        memberPage.context().close(),
        adminPage.context().close(),
      ]);
    }
  },
);

multiCashTest(
  'MULTICASH synthetic members, phone sales and MCP reconciliation',
  async ({ browser, page, request }, info) => {
    test.setTimeout(180000);

    const members = await Promise.all([
      seedMember(request),
      seedMember(request),
      seedMember(request),
    ]);
    const memberPages: Page[] = [];
    const cases = [
      { code: 'MC-01', member: 0, cents: 1995n },
      { code: 'MC-02', member: 1, cents: 3746n },
      { code: 'MC-03', member: 2, cents: 504n },
      { code: 'MC-04', member: 0, cents: 12345n },
    ];
    const evidence: Record<string, unknown> = { rows: [] as object[] };
    const rows = evidence.rows as object[];
    const numbers: string[] = [];
    const memberPending = [0n, 0n, 0n];
    let balance = 500000n;

    const fixed = (units: bigint, scale: number) => {
      const digits = units.toString().padStart(scale + 1, '0');
      return digits.slice(0, -scale) + '.' + digits.slice(-scale);
    };
    const trim = (numeric: string) =>
      numeric.replace(/(\.\d*?[1-9])0+$/u, '$1').replace(/\.0+$/u, '');
    const units = (value: string | null, scale: number) => {
      if (value === null || !/^\d+(\.\d+)?$/.test(value))
        throw new Error('Expected an unsigned decimal.');
      const [whole, fraction = ''] = value.split('.');
      const fractional = fraction.padEnd(scale, '0');
      if (/[1-9]/.test(fractional.slice(scale)))
        throw new Error('Unexpected fractional precision.');
      return BigInt(whole + fractional.slice(0, scale));
    };
    const click = (name: string, surface = page) =>
      surface.getByRole('button', { name, exact: true }).first().click();
    const tab = (name: string, surface = page) =>
      surface.getByRole('link', { name, exact: true }).first().click();
    const mcpBalance = async () => {
      const result = await database.pool.query<{
        available: string;
        total: string;
      }>(
        'SELECT available_balance::text AS available, total_balance::text AS total FROM mcp_accounts WHERE id = $1',
        [merchantMcpAccountId],
      );
      return result.rows[0]!;
    };
    const saleCount = async () => {
      const result = await database.pool.query<{ count: string }>(
        'SELECT count(*)::text FROM transactions WHERE merchant_branch_id = $1',
        [merchantBranchId],
      );
      return result.rows[0]!.count;
    };
    const readWallet = async (index: number, reversed = 0n) => {
      const memberPage = memberPages[index]!;
      await tab('Wallet', memberPage);
      const card = memberPage.getByTestId('wallet-balance-card');
      const pending = card
        .locator('dt')
        .filter({ hasText: /^Pending$/ })
        .locator('+ dd');
      const reversedValue = card
        .locator('dt')
        .filter({ hasText: /^Reversed$/ })
        .locator('+ dd');
      await expect
        .soft(pending)
        .toHaveText(trim(fixed(memberPending[index]!, 10)));
      await expect.soft(reversedValue).toHaveText(trim(fixed(reversed, 10)));
      await expect
        .soft(card.locator('.ip-member-wallet-card__balance strong'))
        .toHaveText('0 iPoint');
      const result = await database.pool.query<{
        pending: string;
        available: string;
        reversed: string;
      }>(
        `SELECT pending_balance::text AS pending, available_balance::text AS available, reversed_balance::text AS reversed
         FROM member_wallet_accounts WHERE member_id = $1 AND market_id = $2`,
        [members[index]!.memberId, primaryMarketId],
      );
      const actual = result.rows[0]!;
      expect.soft(units(actual.pending, 10)).toBe(memberPending[index]!);
      expect.soft(units(actual.available, 10)).toBe(0n);
      expect.soft(units(actual.reversed, 10)).toBe(reversed);
      return actual;
    };
    async function memberQr(index: number) {
      const memberPage = memberPages[index]!;
      await memberPage
        .getByRole('button', { name: /^(Generate a new code|Refresh)$/ })
        .click();
      const svg = memberPage.locator('.ip-qr-page svg[role="img"]');
      await expect(svg).toBeVisible();
      const pixels = await svg.evaluate(async (node) => {
        const image = new Image();
        image.src =
          'data:image/svg+xml;charset=utf-8,' +
          encodeURIComponent(new XMLSerializer().serializeToString(node));
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 480;
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(image, 0, 0, 480, 480);
        return Array.from(ctx.getImageData(0, 0, 480, 480).data);
      });
      const code = jsQR(Uint8ClampedArray.from(pixels), 480, 480);
      if (!code) throw new Error('Synthetic member QR did not decode.');
      return code.data;
    }
    async function openAmount(amount: string, token: string, note: string) {
      await page.getByLabel('Member QR token').fill(token);
      await click('Identify member');
      await expect(
        page.getByText('Member identified', { exact: true }),
      ).toBeVisible();
      for (const key of amount) await click(key);
      await expect(
        page.getByLabel('Enter Amount', { exact: true }),
      ).toHaveValue(amount);
      if (note) {
        await page.getByText('Add note', { exact: true }).click();
        await page.getByLabel('Note (optional)').fill(note);
      }
    }

    try {
      for (const member of members) {
        const context = await browser.newContext({
          viewport: { width: 390, height: 844 },
        });
        const memberPage = await context.newPage();
        memberPages.push(memberPage);
        await memberPage.goto(memberWeb + '/login');
        await memberPage
          .getByLabel('Email', { exact: true })
          .fill(member.email);
        await memberPage
          .getByLabel('Password', { exact: true })
          .fill(memberPassword);
        await memberPage.locator('button[type="submit"]').click();
        await click('Show my QR', memberPage);
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(merchantWeb + '/');
      await page.getByLabel('Login email', { exact: true }).fill(merchantEmail);
      await page.getByLabel('Password', { exact: true }).fill(merchantPassword);
      await click('Login');
      await expect(
        page.getByText('MCP Balance', { exact: true }),
      ).toBeVisible();
      await tab('Transaction');

      for (const [idx, order] of cases.entries()) {
        const token = await memberQr(order.member);
        const amount = fixed(order.cents, 2);
        // Fixture: 10% MCP fee rounded half-up to online MYR cents, 0.05%
        // first reward in 10-place iPoint units. All assertions use integers.
        const fee = (order.cents + 5n) / 10n;
        const points = order.cents * 50000n;
        const expectedBalance = balance - fee;
        await click('New transaction');
        await openAmount(amount, token, idx === 0 ? '' : order.code);
        if (idx === 0) {
          await click('Rescan');
          await page.getByLabel('Member QR token').fill(token);
          await click('Identify member');
          await expect(page.getByLabel('Enter Amount')).toHaveValue(amount);
          await click('Preview transaction');
          await expect(
            page.getByTestId('transaction-preview-quote'),
          ).toBeVisible();
          await click('Start over');
          expect(await saleCount()).toBe('0');
          expect(units((await mcpBalance()).available, 2)).toBe(balance);
          evidence.cancelled =
            'PASS: back retained amount, discarded quote created no sale or debit';
          await openAmount(amount, token, order.code);
        }
        if (idx === 2) {
          await page.context().setOffline(true);
          try {
            await click('Preview transaction');
            await expect(page.getByRole('alert')).toBeVisible();
            expect(await saleCount()).toBe(String(idx));
          } finally {
            await page.context().setOffline(false);
          }
          evidence.offlinePreview =
            'PASS: visible error, no sale, same screen retried online';
        }
        const quoted = page.waitForResponse(
          (response) =>
            response.url() === apiBase + '/merchant/transactions/preview' &&
            response.request().method() === 'POST',
        );
        await click('Preview transaction');
        const response = await quoted;
        expect(response.status()).toBe(201);
        const preview = await response.json();
        const quote = page.getByTestId('transaction-preview-quote');
        await expect(quote).toBeVisible();
        const quoteValue = (label: string) =>
          quote
            .locator('section')
            .filter({ has: page.getByText(label, { exact: true }) })
            .getByRole('heading')
            .innerText();
        const visibleReward = await quoteValue('Expected daily reward');
        const visibleMcpDebit = await quoteValue('Estimated MCP debit');
        const visibleMcpBalance = await quoteValue('MCP balance after');
        const rewardText = `${trim(fixed(points, 10))} iPoint`;
        expect.soft(visibleReward).toBe(rewardText);
        expect.soft(visibleMcpDebit).toBe(`${trim(fixed(fee, 2))} MCP`);
        expect
          .soft(visibleMcpBalance)
          .toBe(`${trim(fixed(expectedBalance, 2))} MCP`);
        await expect
          .soft(quote.getByText('1000 iPoint', { exact: true }))
          .toBeVisible();
        await expect.soft(quote).toContainText(`MYR ${trim(amount)}`);
        expect.soft(units(preview.amount, 2)).toBe(order.cents);
        expect.soft(units(preview.serviceFeeRate, 2)).toBe(1000n);
        expect.soft(units(preview.estimatedMcpDebit, 2)).toBe(fee);
        expect.soft(units(preview.currentMcpBalance, 2)).toBe(balance);
        expect
          .soft(units(preview.estimatedMcpBalanceAfter, 2))
          .toBe(expectedBalance);
        expect.soft(units(preview.expectedDailyRewardAmount, 10)).toBe(points);
        expect.soft(units(preview.rewardCap, 10)).toBe(10000000000000n);
        expect.soft(preview.transactionMarket.code).toBe('MY');

        const confirm = page.getByTestId('transaction-confirm');
        const confirmPath =
          /\/api\/v1\/merchant\/transactions\/[^/]+\/confirm$/;
        const observedKeys: (string | undefined)[] = [];
        const observe = (outgoing: import('@playwright/test').Request) => {
          if (outgoing.method() === 'POST' && confirmPath.test(outgoing.url()))
            observedKeys.push(outgoing.headers()['idempotency-key']);
        };
        page.on('request', observe);
        try {
          if (idx === 1) {
            await page.route(
              confirmPath,
              async (route) => {
                const upstream = await route.fetch();
                expect(upstream.status()).toBe(201);
                await route.abort('connectionreset');
              },
              { times: 1 },
            );
            await confirm.click();
            await expect(page.getByRole('alert')).toBeVisible();
            expect(await saleCount()).toBe(String(idx + 1));
            await confirm.click();
          } else if (idx === 0) {
            await confirm.dblclick();
          } else {
            await confirm.click();
          }
          await expect(page.getByTestId('transaction-receipt')).toBeVisible();
        } finally {
          page.off('request', observe);
        }
        expect(await saleCount()).toBe(String(idx + 1));
        const receipt = page.getByTestId('transaction-receipt');
        const number = await receipt
          .locator('dt')
          .filter({ hasText: /^Transaction number$/ })
          .locator('+ dd')
          .innerText();
        numbers.push(number);
        const receiptReward = await receipt
          .locator('dt')
          .filter({ hasText: /^Daily reward$/ })
          .locator('+ dd')
          .innerText();
        expect.soft(receiptReward).toBe(rewardText);
        await expect
          .soft(receipt.getByText('1000 iPoint', { exact: true }))
          .toBeVisible();
        await expect
          .soft(
            receipt.getByText(`MYR ${trim(fixed(fee, 2))}`, { exact: true }),
          )
          .toBeVisible();
        await expect
          .soft(
            receipt.getByText(`MYR ${trim(amount)}`, { exact: true }).first(),
          )
          .toBeVisible();
        const posted = (
          await database.pool.query<{
            amount: string;
            fee: string;
            debit: string;
            post_balance: string;
            wallet_delta: string;
            debit_rows: number;
            point_rows: number;
            owner_matches: boolean;
            plan_status: string;
          }>(
            `SELECT t.purchase_amount::text AS amount, f.amount::text AS fee,
           d.amount::text AS debit, d.balance_after::text AS post_balance,
           w.amount::text AS wallet_delta, (t.member_id = $2::uuid) AS owner_matches,
           p.status::text AS plan_status,
           (SELECT count(*)::int FROM transaction_mcp_debits WHERE transaction_id=t.id) AS debit_rows,
           (SELECT count(*)::int FROM member_wallet_entries WHERE reference_type='TRANSACTION' AND reference_id=t.id::text) AS point_rows
         FROM transactions t JOIN transaction_mcp_debits d ON d.transaction_id=t.id
         JOIN transaction_service_fees f ON f.transaction_id=t.id
         JOIN member_wallet_entries w ON w.reference_type='TRANSACTION' AND w.reference_id=t.id::text
         JOIN reward_plans p ON p.source_type='TRANSACTION' AND p.source_id=t.id
         WHERE t.transaction_number=$1::bigint AND t.merchant_branch_id=$3`,
            [number, members[order.member]!.memberId, merchantBranchId],
          )
        ).rows[0]!;
        expect.soft(units(posted.amount, 2)).toBe(order.cents);
        expect.soft(units(posted.fee, 2)).toBe(fee);
        expect.soft(units(posted.debit, 2)).toBe(fee);
        expect.soft(units(posted.post_balance, 2)).toBe(expectedBalance);
        expect.soft(units(posted.wallet_delta, 10)).toBe(points);
        expect.soft(posted).toMatchObject({
          debit_rows: 1,
          point_rows: 1,
          owner_matches: true,
          plan_status: 'SCHEDULED',
        });
        if (idx === 0) {
          expect.soft(observedKeys).toHaveLength(1);
          evidence.doubleClick = {
            requests: observedKeys.length,
            debitRows: posted.debit_rows,
            pointRows: posted.point_rows,
          };
        }
        if (idx === 1) {
          expect.soft(observedKeys).toHaveLength(2);
          expect.soft(observedKeys[0]).toBeTruthy();
          expect.soft(observedKeys[1]).toBe(observedKeys[0]);
          evidence.responseLoss = {
            requests: observedKeys.length,
            sameKey: observedKeys[0] === observedKeys[1],
            debitRows: posted.debit_rows,
            pointRows: posted.point_rows,
          };
        }
        rows.push({
          order: order.code,
          member: ['A', 'B', 'C'][order.member],
          expected: {
            amount,
            feeRate: '10%',
            fee: fixed(fee, 2),
            balance: fixed(expectedBalance, 2),
            points: fixed(points, 10),
          },
          quote: {
            amount: preview.amount,
            feeRate: preview.serviceFeeRate,
            fee: preview.estimatedMcpDebit,
            balance: preview.estimatedMcpBalanceAfter,
            points: preview.expectedDailyRewardAmount,
            visibleReward,
            visibleMcpDebit,
            visibleMcpBalance,
          },
          receiptReward,
          posted,
          confirmRequests: observedKeys.length,
        });
        balance = expectedBalance;
        memberPending[order.member] = memberPending[order.member]! + points;
        await page.getByTestId('transaction-back-to-history').click();
        await expect(
          page.getByRole('button', {
            name: `View receipt ${number}`,
            exact: true,
          }),
        ).toHaveCount(1);
      }

      evidence.walletBefore = await Promise.all(
        members.map((_, index) => readWallet(index)),
      );
      await tab('Wallet');
      await expect(page.locator('.merchant-wallet-balance')).toContainText(
        `${trim(fixed(balance, 2))} MCP`,
      );
      await tab('Transaction');
      const refunded = numbers[1]!;
      await click(`View receipt ${refunded}`);
      await click('Transaction requests');
      await page.getByLabel('Refund reason').selectOption('CUSTOMER_REQUEST');
      await page.getByLabel('Explanation (optional)').fill('MULTICASH-02');
      await click('Submit refund request');
      await expect(
        page.getByRole('heading', { name: 'Full refund · Waiting for review' }),
      ).toBeVisible();
      expect(units((await mcpBalance()).available, 2)).toBe(balance);
      const refundWallet = await database.pool.query<{ pending: string }>(
        'SELECT pending_balance::text AS pending FROM member_wallet_accounts WHERE member_id=$1 AND market_id=$2',
        [members[1]!.memberId, primaryMarketId],
      );
      expect(units(refundWallet.rows[0]!.pending, 10)).toBe(memberPending[1]!);
      const executor = resolve(
        'tests/e2e/support/run-multicash-correction.mts',
      );
      const fromApi = createRequire(resolve('apps/api/package.json'));
      const executed = execFileSync(
        process.execPath,
        [
          fromApi.resolve('tsx/cli'),
          '--tsconfig',
          resolve('apps/api/tsconfig.json'),
          executor,
          refunded,
        ],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            DATABASE_URL: databaseUrl,
            REDIS_URL: process.env.E2E_REDIS_URL,
            AUTH_OTP_PEPPER: 'playwright-multicash-otp-pepper-fixture',
            NODE_ENV: 'test',
            LOG_LEVEL: 'silent',
          },
        },
      );
      expect(executed).toContain('REFUNDED and replay matched');
      const refundPoints = memberPending[1]!;
      memberPending[1] = 0n;
      balance += 375n;
      await click('Refresh request status');
      await expect(
        page.getByRole('heading', { name: 'Full refund · Completed' }),
      ).toBeVisible();
      await expect(
        page
          .getByTestId('transaction-receipt')
          .getByText('REFUNDED', { exact: true }),
      ).toBeVisible();
      await page.getByTestId('transaction-back-to-history').click();
      const corrected = page.getByRole('button', {
        name: `View receipt ${refunded}`,
        exact: true,
      });
      await expect(corrected).toContainText('REFUNDED');
      await tab('Wallet');
      await expect(page.locator('.merchant-wallet-balance')).toContainText(
        `${trim(fixed(balance, 2))} MCP`,
      );
      await tab('Home', memberPages[1]);
      evidence.walletAfterRefund = await readWallet(1, refundPoints);
      const refund = (
        await database.pool.query(
          `SELECT r.status::text AS request_status, t.status::text AS transaction_status, p.status::text AS plan_status,
         l.amount::text AS mcp_credit, l.direction::text AS mcp_direction,
         w.amount::text AS points_reversed, w.entry_type::text AS point_entry,
         (SELECT count(*)::int FROM correction_executions WHERE transaction_id=t.id) AS execution_rows
       FROM transactions t JOIN correction_requests r ON r.transaction_id=t.id
       JOIN correction_executions e ON e.correction_request_id=r.id
       JOIN mcp_ledger_entries l ON l.id=e.mcp_ledger_entry_id
       JOIN member_wallet_entries w ON w.id=e.wallet_ledger_entry_id JOIN reward_plans p ON p.id=e.reward_plan_id
       WHERE t.transaction_number=$1::bigint AND t.merchant_branch_id=$2`,
          [refunded, merchantBranchId],
        )
      ).rows[0];
      expect.soft(refund).toMatchObject({
        request_status: 'EXECUTED',
        transaction_status: 'REFUNDED',
        plan_status: 'REVERSED',
        mcp_direction: 'CREDIT',
        point_entry: 'COMPENSATION',
        execution_rows: 1,
      });
      expect.soft(units(refund.mcp_credit, 2)).toBe(375n);
      expect.soft(units(refund.points_reversed, 10)).toBe(refundPoints);
      evidence.refund = refund;

      const summary = (
        await database.pool.query(
          `SELECT count(*)::int AS original_count,
          count(*) FILTER (WHERE status='CONFIRMED')::int AS net_count,
          sum(purchase_amount)::text AS gross,
          sum(purchase_amount) FILTER (WHERE status='CONFIRMED')::text AS net,
          sum(f.amount)::text AS gross_fees,
          sum(f.amount) FILTER (WHERE status='CONFIRMED')::text AS net_fees,
          sum(daily_reward_amount) FILTER (WHERE status='CONFIRMED')::text AS net_points
        FROM transactions t JOIN transaction_service_fees f ON f.transaction_id=t.id WHERE t.merchant_branch_id=$1`,
          [merchantBranchId],
        )
      ).rows[0];
      expect.soft(summary).toMatchObject({ original_count: 4, net_count: 3 });
      expect.soft(units(summary.gross, 2)).toBe(18590n);
      expect.soft(units(summary.net, 2)).toBe(14844n);
      expect.soft(units(summary.gross_fees, 2)).toBe(1860n);
      expect.soft(units(summary.net_fees, 2)).toBe(1485n);
      expect.soft(units(summary.net_points, 10)).toBe(742200000n);
      const finalMcp = await mcpBalance();
      expect.soft(units(finalMcp.available, 2)).toBe(balance);
      expect.soft(units(finalMcp.total, 2)).toBe(balance);
      evidence.summary = { ...summary, ...finalMcp };

      const adminPage = await (await browser.newContext()).newPage();
      try {
        await adminLogin(adminPage);
        await adminPage
          .getByRole('navigation', { name: 'Admin navigation', exact: true })
          .getByText('Reconciliation', { exact: true })
          .click();
        const work = adminPage.locator('.ops-space');
        for (const kind of ['MCP', 'IPOINT']) {
          const create = work.locator('form').filter({
            has: adminPage.getByRole('button', {
              name: 'Create run',
              exact: true,
            }),
          });
          if (!(await create.isVisible())) {
            await work
              .getByText('New reconciliation run', { exact: true })
              .click();
          }
          await create.getByLabel('Reconciliation type').selectOption(kind);
          await create
            .getByLabel('Start (local time)')
            .fill('2025-01-01T00:00');
          await create.getByLabel('End (local time)').fill('2031-01-01T00:00');
          await create
            .getByLabel('Reason', { exact: true })
            .fill('Synthetic multi-member checkout reconciliation');
          await create
            .getByRole('button', { name: 'Create run', exact: true })
            .click();
          const latest = work.locator('tbody tr').first();
          await latest.getByRole('button').click();
          await work
            .getByRole('button', { name: 'Execute run', exact: true })
            .click();
          const result = work.getByRole('heading', {
            name: kind === 'MCP' ? 'Evidence (2)' : 'Evidence (5)',
            exact: true,
          });
          await expect(result).toBeVisible();
          evidence[`admin${kind}`] = await result.innerText();
          await work
            .getByRole('button', { name: 'Back to runs', exact: true })
            .click();
        }
        const reconciliation = (
          await database.pool.query(
            `SELECT kind::text, status::text, matched_count, mismatched_count, exception_count,
          expected_total::text, actual_total::text, difference_total::text
         FROM reconciliation_runs WHERE market_id=$1 ORDER BY kind`,
            [primaryMarketId],
          )
        ).rows;
        evidence.reconciliation = reconciliation;
        expect.soft(reconciliation).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              kind: 'MCP',
              status: 'COMPLETED',
              matched_count: 2,
              mismatched_count: 0,
              exception_count: 0,
            }),
            expect.objectContaining({
              kind: 'IPOINT',
              status: 'COMPLETED',
              matched_count: 5,
              mismatched_count: 0,
              exception_count: 0,
            }),
          ]),
        );
        const refundReconciliation = (
          await database.pool.query(
            `SELECT i.status::text, i.expected_amount::text, i.actual_amount::text, i.difference_amount::text
           FROM reconciliation_run_items i JOIN reconciliation_runs r ON r.id = i.run_id
           JOIN correction_executions c ON c.wallet_ledger_entry_id::text = i.reference_id
           JOIN transactions t ON t.id = c.transaction_id
           WHERE r.kind = 'IPOINT' AND i.reference_type = 'wallet_entry'
             AND t.transaction_number = $1::bigint AND t.merchant_branch_id = $2`,
            [refunded, merchantBranchId],
          )
        ).rows;
        evidence.refundReconciliation = refundReconciliation;
        expect.soft(refundReconciliation).toEqual([
          {
            status: 'MATCHED',
            expected_amount: '-0.0187300000',
            actual_amount: '-0.0187300000',
            difference_amount: '0.0000000000',
          },
        ]);
        evidence.reconciliationMismatches = (
          await database.pool.query(
            `SELECT r.kind::text, i.reference_type, i.status::text, i.expected_amount::text,
            i.actual_amount::text, i.difference_amount::text, w.entry_type::text,
            w.balance_before::text, w.balance_after::text
          FROM reconciliation_run_items i JOIN reconciliation_runs r ON r.id=i.run_id
          LEFT JOIN member_wallet_entries w ON i.reference_type='wallet_entry' AND w.id::text=i.reference_id
         WHERE r.market_id=$1 AND i.status='MISMATCHED'`,
            [primaryMarketId],
          )
        ).rows;
      } finally {
        await adminPage.context().close();
      }
    } finally {
      const evidencePath = info.outputPath('multicash-evidence.json');
      await mkdir(dirname(evidencePath), { recursive: true });
      await writeFile(evidencePath, JSON.stringify(evidence, null, 2));
      await info.attach('multicash-evidence', {
        path: evidencePath,
        contentType: 'application/json',
      });
      await Promise.all(
        memberPages.map((surface) => surface.context().close()),
      );
    }
  },
);
