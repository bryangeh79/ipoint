import { randomBytes } from 'node:crypto';
import {
  accounts,
  adminUsers,
  credentials,
  roleAssignments,
  rolePermissions,
  roles,
  type Database,
} from '@ipoint/database';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { PasswordHasher } from '../auth/password-hasher.js';
import type { DatabaseService } from '../database/database.service.js';
import { AuditService } from '../platform-access/audit.service.js';

export const firstSuperAdminSchema = z
  .object({
    email: z.email().trim().toLowerCase(),
    displayName: z.string().trim().min(2).max(120),
    accountCountry: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{2}$/u, 'Use a two-letter country code.'),
    password: z.string().min(12).max(256),
  })
  .strict();

export type FirstSuperAdminInput = z.input<typeof firstSuperAdminSchema>;

/** A refusal that the operator can act on. The message holds no secret. */
export class FirstSuperAdminError extends Error {}

/**
 * Creates the first Super Admin of an installation. It refuses once anyone has
 * ever held the role, so it cannot be used to add or recover an administrator.
 */
export async function createFirstSuperAdmin(
  db: Database,
  rawInput: FirstSuperAdminInput,
): Promise<{ adminUserId: string }> {
  const input = firstSuperAdminSchema.parse(rawInput);
  const secretHash = await new PasswordHasher().hash(input.password);
  const audit = new AuditService({ db } as DatabaseService);

  return db.transaction(async (tx) => {
    // The lock makes simultaneous runs take turns, so only the first succeeds.
    const [role] = await tx
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.code, 'SUPER_ADMIN'), isNull(roles.archivedAt)))
      .for('update');
    const [permission] = role
      ? await tx
          .select({ id: rolePermissions.permissionId })
          .from(rolePermissions)
          .where(eq(rolePermissions.roleId, role.id))
          .limit(1)
      : [];
    if (!role || !permission)
      throw new FirstSuperAdminError(
        'The roles are missing. Run "pnpm db:migrate" and "pnpm db:seed" first.',
      );

    const [holder] = await tx
      .select({ id: roleAssignments.id })
      .from(roleAssignments)
      .where(eq(roleAssignments.roleId, role.id))
      .limit(1);
    if (holder)
      throw new FirstSuperAdminError(
        'A Super Admin already exists. Nothing was changed. Add more staff in the Admin app.',
      );

    const [account] = await tx
      .insert(accounts)
      .values({
        publicId: `ACCT_${randomBytes(8).toString('hex').toUpperCase()}`,
        email: input.email,
        accountCountry: input.accountCountry,
        status: 'ACTIVE',
      })
      .onConflictDoNothing({ target: accounts.email })
      .returning({ id: accounts.id });
    if (!account)
      throw new FirstSuperAdminError(
        'This email already has an account. Nothing was changed. Use another email.',
      );
    await tx.insert(credentials).values({
      accountId: account.id,
      type: 'PASSWORD',
      secretHash,
      hashAlgorithm: 'scrypt',
      hashVersion: 1,
    });
    const [admin] = await tx
      .insert(adminUsers)
      .values({
        accountId: account.id,
        displayName: input.displayName,
        status: 'ACTIVE',
      })
      .returning({ id: adminUsers.id });
    await tx
      .insert(roleAssignments)
      .values({ adminUserId: admin!.id, roleId: role.id });
    await audit.appendWithinTransaction(tx, {
      actor: { type: 'SYSTEM' },
      action: 'admin.super_admin.first_created',
      entity: { type: 'admin_user', id: admin!.id },
      after: {
        accountId: account.id,
        status: 'ACTIVE',
        roleCode: 'SUPER_ADMIN',
      },
      reason: 'First Super Admin created by the server command.',
      result: 'SUCCESS',
      summary: 'First Super Admin created on the server.',
    });
    return { adminUserId: admin!.id };
  });
}
