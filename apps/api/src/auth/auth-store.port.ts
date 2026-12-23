import type {
  AccountStatus,
  MemberEmailOtpRecord,
  OtpPurpose,
  OtpRecord,
  PasswordIdentity,
  RequestMetadata,
  SessionRecord,
} from './auth.types.js';

export interface NewSession {
  accountId: string;
  familyId: string;
  accessTokenHash: string;
  refreshTokenHash: string;
  accessExpiresAt: Date;
  refreshExpiresAt: Date;
  metadata: RequestMetadata;
  actorPurpose?: 'ACCOUNT' | 'ADMIN';
  adminUserId?: string;
  idleExpiresAt?: Date;
  absoluteExpiresAt?: Date;
  familyCreatedAt?: Date;
  familyMaxExpiresAt?: Date;
  mfaRecoveryUsed?: boolean;
}

export type RotateSessionResult =
  | {
      kind: 'ROTATED';
      sessionId: string;
      accountId: string;
      accessExpiresAt: Date;
      refreshExpiresAt: Date;
    }
  | {
      kind:
        | 'NOT_FOUND'
        | 'EXPIRED'
        | 'IDLE_EXPIRED'
        | 'ABSOLUTE_EXPIRED'
        | 'FAMILY_EXPIRED'
        | 'INACTIVE'
        | 'REUSED';
    };

export type RotateBrowserSessionResult =
  | { kind: 'ROTATED'; accountId: string }
  | { kind: 'NOT_FOUND' | 'EXPIRED' | 'INACTIVE' | 'REUSED' };

export interface NewOtp {
  id: string;
  accountId: string | null;
  destination: string;
  purpose: OtpPurpose;
  codeHash: string;
  maxAttempts: number;
  expiresAt: Date;
}

export interface AuthStorePort {
  findPasswordIdentity(email: string): Promise<PasswordIdentity | null>;
  setPasswordCredential(accountId: string, secretHash: string): Promise<void>;
  createSession(session: NewSession): Promise<string>;
  findAccessSession(accessTokenHash: string): Promise<SessionRecord | null>;
  touchAdminSession(sessionId: string, now: Date): Promise<void>;
  rotateSession(
    refreshTokenHash: string,
    replacement: NewSession,
    now: Date,
  ): Promise<RotateSessionResult>;
  /**
   * The sign-in that this token may still renew. Null for a token that is
   * unknown or expired, or whose sign-in has ended.
   */
  findRenewableFamily(
    refreshTokenHash: string,
    now: Date,
  ): Promise<string | null>;
  /**
   * Renews a member or merchant web sign-in. Tabs that present the same token
   * within the grace period each receive their own session of the family.
   */
  rotateBrowserSession(
    refreshTokenHash: string,
    replacement: NewSession,
    now: Date,
    graceSeconds: number,
  ): Promise<RotateBrowserSessionResult>;
  /** Ends every session of a non-Admin sign-in and returns its account. */
  revokeSessionFamily(
    token: { refreshTokenHash: string } | { accessTokenHash: string },
    reason: string,
    now: Date,
  ): Promise<string | null>;
  revokeSession(
    accessTokenHash: string,
    reason: string,
    now: Date,
  ): Promise<boolean>;
  revokeAdminSessions(
    adminUserId: string,
    reason: string,
    now: Date,
  ): Promise<number>;
  createOtp(otp: NewOtp): Promise<void>;
  findOtp(id: string): Promise<OtpRecord | null>;
  incrementOtpAttempts(id: string): Promise<number>;
  markOtpVerified(id: string, now: Date): Promise<boolean>;
  consumeOtp(id: string, now: Date): Promise<boolean>;
  resetPasswordWithOtp(
    otpId: string,
    accountId: string,
    secretHash: string,
    now: Date,
  ): Promise<boolean>;
  recordSecurityEvent(input: {
    accountId?: string;
    eventType: string;
    result: 'SUCCESS' | 'FAILURE' | 'DENIED';
    metadata: RequestMetadata;
    details?: Record<string, unknown>;
  }): Promise<void>;
  getAccountStatus(accountId: string): Promise<AccountStatus | null>;
  findMemberEmailOtp(id: string): Promise<MemberEmailOtpRecord | null>;
}
