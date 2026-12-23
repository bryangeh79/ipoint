import type { AdminAccessChange } from '@ipoint/api-client';
import { Alert, Button, Card, FormField, Textarea } from '@ipoint/ui';
import { useState } from 'react';
import { describeAccessError, validReason } from './access-model.js';
import { useAdminSession } from './admin-session.js';
import {
  canPerformSensitiveAdminWrite,
  useAdminWriteEnvironment,
} from './pwa-policy.js';
import {
  useVerifiedAction,
  VerifiedActionStatus,
  type VerifiedAction,
} from './verified-action.js';

interface AccessChangeRequest {
  permission: string;
  target: string;
  summary: string;
  success: string;
  run: (change: AdminAccessChange) => Promise<unknown>;
}

/** Asks for a reason, then for an authenticator code, then makes the change. */
export function useAccessChange(onDone: () => void) {
  const action = useVerifiedAction(describeAccessError, onDone);
  const [draft, setDraft] = useState<AccessChangeRequest | null>(null);
  return {
    action,
    draft,
    busy: draft !== null || action.pending !== null,
    ask(request: AccessChangeRequest) {
      action.cancel();
      setDraft(request);
    },
    drop: () => setDraft(null),
    send(reason: string) {
      if (!draft) return;
      const { permission, target, summary, success, run } = draft;
      setDraft(null);
      action.start({
        check: { action_class: permission, target },
        summary,
        success,
        run: (stepUpToken, idempotencyKey) =>
          run({ reason: reason.trim(), stepUpToken, idempotencyKey }),
      });
    },
  } satisfies Record<string, unknown> & { action: VerifiedAction };
}

export function AccessChangePanel({
  change,
}: {
  change: ReturnType<typeof useAccessChange>;
}) {
  const [reason, setReason] = useState('');
  return (
    <>
      {change.draft ? (
        <Card>
          <form
            aria-label="Reason for the change"
            onSubmit={(event) => {
              event.preventDefault();
              change.send(reason);
              setReason('');
            }}
          >
            <h2 className="admin-reward-section">Reason for the change</h2>
            <p>{change.draft.summary}</p>
            <FormField
              label="Reason"
              hint="At least 8 characters. It is kept in the audit record."
              htmlFor="access-reason"
            >
              <Textarea
                id="access-reason"
                autoFocus
                maxLength={500}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            </FormField>
            <Button type="submit" disabled={!validReason(reason)}>
              Continue
            </Button>{' '}
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                change.drop();
                setReason('');
              }}
            >
              Cancel
            </Button>
          </form>
        </Card>
      ) : null}
      <VerifiedActionStatus action={change.action} title="Staff access" />
    </>
  );
}

/** Whether this person may use a permission here; phones are view only. */
export function useAccessRights() {
  const { bootstrap } = useAdminSession();
  const desktop = canPerformSensitiveAdminWrite(useAdminWriteEnvironment());
  return {
    ownId: bootstrap?.actor.id,
    desktop,
    can: (permission: string) =>
      desktop && Boolean(bootstrap?.effectivePermissions.includes(permission)),
  };
}

export function ViewOnlyNotice({ desktop }: { desktop: boolean }) {
  return desktop ? null : (
    <Alert tone="info" title="View only">
      Changes to staff access need the Admin website on a computer.
    </Alert>
  );
}
