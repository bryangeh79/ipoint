import type { AdminStaffDetailDto, AdminStaffDto } from '@ipoint/api-client';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  FormField,
  Input,
  Textarea,
} from '@ipoint/ui';
import { useState } from 'react';
import { describeAccessError, validReason } from './access-model.js';
import { adminAccessApi } from './admin-api.js';
import { useVerifiedAction, VerifiedActionStatus } from './verified-action.js';

/**
 * Two Super Admins reset a lost authenticator together (P7-S1 B.3). Codes stay
 * in memory only: they are never stored or put in the address.
 */
export function AuthenticatorReset({
  person,
  helpers,
  onReset,
}: {
  person: AdminStaffDetailDto;
  /** Other active Super Admins, without this person. */
  helpers: AdminStaffDto[];
  onReset: () => void;
}) {
  const name = person.display_name;
  return (
    <Card>
      <h2 className="admin-reward-section">Lost authenticator</h2>
      <p>
        Two Super Admins are needed: one confirms, the other resets. Afterwards{' '}
        {name} is signed out everywhere, the old recovery codes stop working and
        a new authenticator is set up at the next sign-in.
      </p>
      {helpers.length ? (
        <>
          <p>
            Who can help: {helpers.map((one) => one.display_name).join(', ')}
          </p>
          <div className="admin-merchant-detail-grid">
            <ConfirmReset person={person} />
            <ResetForm person={person} onReset={onReset} />
          </div>
        </>
      ) : (
        <Alert tone="warning" title="A second Super Admin is needed">
          There is no other active Super Admin who can confirm, so this
          authenticator cannot be reset. Give another person the role first.
        </Alert>
      )}
    </Card>
  );
}

function ConfirmReset({ person }: { person: AdminStaffDetailDto }) {
  const [code, setCode] = useState('');
  const action = useVerifiedAction(describeAccessError, () => undefined);
  const name = person.display_name;
  return (
    <section aria-label="Confirm for a colleague">
      <h3>Confirm for a colleague</h3>
      <p className="admin-reward-muted">
        Use this when another Super Admin does the reset. Check yourself that
        the request really comes from {name}.
      </p>
      <Button
        type="button"
        variant="secondary"
        disabled={action.pending !== null}
        onClick={() => {
          setCode('');
          action.start({
            check: {
              action_class: 'admin.mfa.reset.confirm',
              target: person.id,
            },
            summary: `Confirm that the authenticator of ${name} may be reset.`,
            success: 'Your confirmation code is ready.',
            run: (token) => {
              setCode(token);
              return Promise.resolve();
            },
          });
        }}
      >
        Get a confirmation code
      </Button>
      <VerifiedActionStatus action={action} title="Authenticator reset" />
      {code ? (
        <FormField
          label={`Confirmation code for ${name}`}
          hint="Works once, for this person only, for 10 minutes while you stay signed in. Give it to your colleague directly."
          htmlFor="made-confirmation"
        >
          <Input
            id="made-confirmation"
            readOnly
            autoComplete="off"
            value={code}
            onFocus={(event) => event.target.select()}
          />
        </FormField>
      ) : null}
    </section>
  );
}

const nothing = { reason: '', caseReference: '', confirmationCode: '' };

function ResetForm({
  person,
  onReset,
}: {
  person: AdminStaffDetailDto;
  onReset: () => void;
}) {
  const [input, setInput] = useState(nothing);
  const [checked, setChecked] = useState(false);
  const action = useVerifiedAction(describeAccessError, onReset);
  const busy = action.pending !== null;
  const name = person.display_name;
  const set = (part: Partial<typeof nothing>) =>
    setInput((before) => ({ ...before, ...part }));
  const sent = {
    reason: input.reason.trim(),
    caseReference: input.caseReference.trim(),
    confirmationCode: input.confirmationCode.trim(),
  };
  const ready =
    checked &&
    validReason(sent.reason) &&
    sent.caseReference.length >= 3 &&
    sent.confirmationCode.length >= 32;

  return (
    <section aria-label="Reset the authenticator">
      <h3>Reset the authenticator</h3>
      <form
        className="admin-reward-form"
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          if (!ready) return;
          action.start({
            check: { action_class: 'admin.mfa.reset', target: person.id },
            summary: `Reset the authenticator of ${name} and sign them out everywhere.`,
            success: `The authenticator of ${name} was reset.`,
            run: (token) =>
              adminAccessApi.resetAuthenticator(person.id, sent, token),
          });
        }}
      >
        <Checkbox
          label={`I checked that the request comes from ${name}`}
          checked={checked}
          disabled={busy}
          onChange={(event) => setChecked(event.target.checked)}
        />
        <FormField
          label="Reason for the reset"
          hint="At least 8 characters. Do not write codes or passwords here."
          htmlFor="reset-reason"
        >
          <Textarea
            id="reset-reason"
            maxLength={500}
            disabled={busy}
            value={input.reason}
            onChange={(event) => set({ reason: event.target.value })}
          />
        </FormField>
        <FormField label="Case number" htmlFor="reset-case">
          <Input
            id="reset-case"
            maxLength={128}
            disabled={busy}
            value={input.caseReference}
            onChange={(event) => set({ caseReference: event.target.value })}
          />
        </FormField>
        <FormField
          label="Confirmation code from the second Super Admin"
          htmlFor="reset-confirmation"
        >
          <Input
            id="reset-confirmation"
            maxLength={512}
            disabled={busy}
            value={input.confirmationCode}
            onChange={(event) => set({ confirmationCode: event.target.value })}
          />
        </FormField>
        <div>
          <Button type="submit" variant="danger" disabled={busy || !ready}>
            Reset authenticator
          </Button>
        </div>
      </form>
      <VerifiedActionStatus action={action} title="Authenticator reset" />
    </section>
  );
}
