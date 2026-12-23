import { ApiError, type AdminStaffStatus } from '@ipoint/api-client';

/** What each role is for, in plain words. The permissions come from the server. */
const roles: Record<string, { name: string; use: string }> = {
  SUPER_ADMIN: {
    name: 'Super Admin',
    use: 'Manages staff, markets and settings. Cannot be combined with another role.',
  },
  OPERATIONS_ADMIN: {
    name: 'Operations Admin',
    use: 'Runs members, merchants, rewards, agents and redemption.',
  },
  FINANCE_OPERATOR: {
    name: 'Finance Operator',
    use: 'Prepares finance requests. Cannot be combined with Finance Approver.',
  },
  FINANCE_APPROVER: {
    name: 'Finance Approver',
    use: 'Approves finance requests. Cannot be combined with Finance Operator.',
  },
  KYC_REVIEWER: {
    name: 'KYC Reviewer',
    use: 'Reviews member and merchant identity documents.',
  },
  SUPPORT_READONLY_AUDITOR: {
    name: 'Support / Read-only Auditor',
    use: 'Can look but not change. Cannot be combined with another role.',
  },
};

export const roleName = (code: string) => roles[code]?.name ?? code;
export const roleUse = (code: string) => roles[code]?.use ?? '';

export const statusLabel: Record<AdminStaffStatus, string> = {
  ACTIVE: 'Active',
  SUSPENDED: 'Suspended',
  ARCHIVED: 'Removed for good',
};

export const statusTone = {
  ACTIVE: 'success',
  SUSPENDED: 'warning',
  ARCHIVED: 'neutral',
} as const;

/** The server accepts a reason of 8 to 500 characters. */
export const validReason = (reason: string) =>
  reason.trim().length >= 8 && reason.trim().length <= 500;

const errors: Record<string, string> = {
  LAST_SUPER_ADMIN:
    'This is the last active Super Admin. Give another person the role first.',
  ROLE_ASSIGNMENT_CONFLICT:
    'This role cannot be combined with a role the person already has. Remove that role first.',
  VERSION_CONFLICT:
    'Someone else changed this person in the meantime. The page now shows the latest state; check it and try again.',
  ADMIN_USER_ALREADY_EXISTS: 'This account is already on the staff list.',
  ADMIN_NOT_ELIGIBLE: 'Only an active account can be added as staff.',
  ADMIN_ACCOUNT_ARCHIVED:
    'This person was removed for good and cannot get access again.',
  ACCOUNT_NOT_FOUND:
    'No iPoint account uses this email. The person must register and verify their own account first.',
  MARKET_NOT_FOUND: 'This market is not active.',
  MFA_RESET_NOT_CONFIRMED:
    'The confirmation code is not valid for this person, has expired or was already used, or the person who made it is no longer signed in as a Super Admin. Ask for a new one. If a reset was sent before, check first whether the authenticator already shows as not set up.',
  MFA_FACTOR_DISABLED: 'You are not allowed to reset this authenticator.',
  PERMISSION_DENIED: 'Your role does not allow this change.',
};

export function describeAccessError(error: unknown): string {
  const code = error instanceof ApiError ? error.body.code : undefined;
  return `${errors[code ?? ''] ?? 'The server refused this change.'} Nothing was saved.`;
}
