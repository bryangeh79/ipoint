import { ApiError } from '@ipoint/api-client';

/**
 * The sign-in was renewed after the identity check began. The check belongs to
 * the earlier session, so only a new one can succeed.
 */
export function stepUpMustRestart(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.body.code === 'MFA_CHALLENGE_SESSION_CHANGED'
  );
}

/** Plain words for a failed identity check, or null for any other error. */
export function describeStepUpError(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  switch (error.body.code) {
    case 'MFA_CHALLENGE_SESSION_CHANGED':
      return 'Your sign-in was renewed during this check. Start the verification again. Nothing was changed.';
    case 'MFA_CHALLENGE_FAILED':
      return 'The verification code was not accepted. Nothing was changed.';
    case 'AUTH_RATE_LIMITED':
      return 'Verification limit reached. Wait before trying again. Nothing was changed.';
    default:
      return null;
  }
}
