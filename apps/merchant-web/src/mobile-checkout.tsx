import { Alert, Button, FormField, Input, Textarea } from '@ipoint/ui';
import {
  describeApiError,
  type MerchantTransactionMemberLookupDto,
} from '@ipoint/api-client';
import { ArrowLeft, Delete, ScanLine } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, merchantTransactionApi } from './api/client';
import { trimAmount } from './amount';
import { QrCamera } from './qr-camera';

interface ServiceProfile {
  assignment_id: string;
  status: string;
  version_status: string | null;
  special_percentage_id: string | null;
  name: string | null;
  version_rate: string | null;
  special_rate: string | null;
}

const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'delete'];
const amountPattern = /^[0-9]+(?:\.[0-9]+)?$/;

export function MobileCheckout({
  context,
  error,
  onSubmit,
  onBack,
  onRescan,
}: {
  context: { branchId: string; marketId: string };
  error: ReactNode;
  onSubmit: (data: FormData) => Promise<void>;
  onBack: () => void;
  onRescan: () => void;
}) {
  const [amount, setAmount] = useState('');
  const [scanning, setScanning] = useState(true);
  const [amountFirst, setAmountFirst] = useState(false);
  const [token, setToken] = useState('');
  const [camera, setCamera] = useState(true);
  const [member, setMember] = useState<MerchantTransactionMemberLookupDto>();
  const [lookupError, setLookupError] = useState<unknown>();
  const lookingUp = useRef(false);
  const [lookupPending, setLookupPending] = useState(false);
  const [profiles, setProfiles] = useState<ServiceProfile[]>();
  const [profileFailed, setProfileFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [selected, setSelected] = useState('');
  const submitting = useRef(false);
  const [pending, setPending] = useState(false);
  const canNext =
    amount.length <= 50 &&
    amountPattern.test(amount) &&
    /[1-9]/.test(amount) &&
    (profileFailed ||
      (profiles !== undefined && (profiles.length < 2 || Boolean(selected))));

  useEffect(() => {
    let active = true;
    api
      .request<{ items: ServiceProfile[] }>(
        `/merchant/branches/${context.branchId}/packages`,
        { marketId: context.marketId },
      )
      .then(({ items }) => {
        if (active)
          setProfiles(
            items.filter(
              (item) =>
                item.status === 'ACTIVE' &&
                (item.version_status === 'ACTIVE' ||
                  item.special_percentage_id),
            ),
          );
      })
      .catch(() => {
        if (active) setProfileFailed(true);
      });
    return () => {
      active = false;
    };
  }, [context.branchId, context.marketId, retry]);

  const updateAmount = (value: string) => {
    if (value.length <= 50 && /^[0-9]*\.?[0-9]*$/.test(value)) setAmount(value);
  };

  const back = () => {
    if (scanning && amountFirst) {
      useAmountFirst();
    } else if (!scanning && member) {
      scanAgain();
    } else {
      onBack();
    }
  };

  const useAmountFirst = () => {
    setAmountFirst(true);
    setCamera(false);
    setToken('');
    setLookupError(undefined);
    setScanning(false);
  };

  const scanAgain = () => {
    onRescan();
    setMember(undefined);
    setToken('');
    setLookupError(undefined);
    setCamera(true);
    setScanning(true);
  };

  const identify = async (rawToken: string) => {
    const scannedToken = rawToken.trim();
    if (!scannedToken || lookingUp.current) return;
    lookingUp.current = true;
    setLookupPending(true);
    setLookupError(undefined);
    setCamera(false);
    setToken(scannedToken);
    try {
      const identified = await merchantTransactionApi.lookupMember(
        { branchId: context.branchId, memberQrToken: scannedToken },
        context.marketId,
      );
      setMember(identified);
      setScanning(false);
    } catch (caught) {
      setLookupError(caught);
    } finally {
      lookingUp.current = false;
      setLookupPending(false);
    }
  };

  return (
    <section
      className={`merchant-checkout${scanning ? ' merchant-checkout--scan' : ''}`}
    >
      <header className="merchant-checkout-heading">
        <button
          className="merchant-back"
          type="button"
          aria-label={
            scanning && amountFirst
              ? 'Back to amount'
              : !scanning && member
                ? 'Back to scanning'
                : 'Back to history'
          }
          onClick={back}
          disabled={pending || lookupPending}
        >
          <ArrowLeft size={22} />
        </button>
        <h1>{scanning ? 'Scan Member QR' : 'New Transaction'}</h1>
      </header>
      {scanning ? (
        <>
          <div className="merchant-scan-stage">
            <div className="merchant-scan-frame">
              {camera ? (
                <QrCamera
                  onRead={(value) => {
                    void identify(value);
                  }}
                />
              ) : (
                <ScanLine size={56} strokeWidth={1.25} aria-hidden="true" />
              )}
            </div>
            <p>Align the member’s QR code within the frame</p>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setCamera(!camera)}
              disabled={lookupPending}
            >
              {camera ? 'Stop camera' : 'Open camera'}
            </Button>
          </div>
          {lookupError ? (
            <Alert tone="error">{describeApiError(lookupError).detail}</Alert>
          ) : null}
          <form
            className="merchant-qr-form"
            onSubmit={(event) => {
              event.preventDefault();
              void identify(token);
            }}
          >
            <FormField label="Member QR token" htmlFor="merchant-qr-token">
              <Input
                id="merchant-qr-token"
                name="memberQrToken"
                value={token}
                onChange={(event) => setToken(event.target.value)}
                placeholder="Scan with a reader or paste the token"
                autoComplete="off"
                maxLength={2048}
                required
                disabled={lookupPending}
              />
            </FormField>
            <Button type="submit" disabled={!token.trim() || lookupPending}>
              {lookupPending ? 'Checking member…' : 'Identify member'}
            </Button>
            {!amountFirst ? (
              <Button
                type="button"
                variant="secondary"
                onClick={useAmountFirst}
                disabled={lookupPending}
              >
                Enter amount first
              </Button>
            ) : null}
          </form>
        </>
      ) : (
        <form
          className="merchant-amount-form"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!canNext || submitting.current) return;
            if (!member) {
              scanAgain();
              return;
            }
            const data = new FormData(event.currentTarget);
            data.set('amount', amount);
            data.set('memberQrToken', token);
            if (selected) data.set('packageId', selected);
            submitting.current = true;
            setPending(true);
            try {
              await onSubmit(data);
            } finally {
              submitting.current = false;
              setPending(false);
            }
          }}
        >
          {member ? (
            <div className="merchant-identified-member">
              <div>
                <p>Member identified</p>
                {member.displayName ? (
                  <strong>{member.displayName}</strong>
                ) : null}
                <span>{member.protectedMemberReference}</span>
              </div>
              <Button
                type="button"
                variant="secondary"
                onClick={scanAgain}
                disabled={pending}
              >
                Rescan
              </Button>
            </div>
          ) : null}
          {error}
          {profiles === undefined && !profileFailed ? (
            <p role="status">Loading service fee profiles…</p>
          ) : null}
          {profileFailed ? (
            <Alert tone="info">
              Service fee profiles unavailable. The server will check the
              applicable profile when you preview.{' '}
              <button
                type="button"
                className="merchant-text-action"
                onClick={() => {
                  setProfileFailed(false);
                  setRetry((value) => value + 1);
                }}
              >
                Retry profiles
              </button>
            </Alert>
          ) : null}
          {profiles?.length === 1 ? (
            <p className="merchant-selected-profile">
              {profileLabel(profiles[0]!)}
            </p>
          ) : null}
          {profiles && profiles.length > 1 ? (
            <fieldset className="merchant-profile-choices">
              <legend>Select Service Fee Profile</legend>
              {profiles.map((item) => (
                <label key={item.assignment_id}>
                  <input
                    type="radio"
                    name="profile"
                    value={item.assignment_id}
                    checked={selected === item.assignment_id}
                    onChange={() => setSelected(item.assignment_id)}
                  />
                  {profileLabel(item)}
                </label>
              ))}
            </fieldset>
          ) : null}
          <FormField label="Enter Amount" htmlFor="merchant-sale-amount">
            <Input
              id="merchant-sale-amount"
              className="merchant-sale-amount"
              inputMode="none"
              autoComplete="off"
              value={amount}
              placeholder="0.00"
              onChange={(event) => updateAmount(event.target.value)}
            />
          </FormField>
          <div className="merchant-number-pad" aria-label="Amount keypad">
            {keys.map((key) => (
              <button
                type="button"
                key={key}
                aria-label={key === 'delete' ? 'Delete last digit' : undefined}
                onClick={() =>
                  updateAmount(
                    key === 'delete'
                      ? amount.slice(0, -1)
                      : key === '.' && !amount
                        ? '0.'
                        : amount + key,
                  )
                }
              >
                {key === 'delete' ? (
                  <Delete size={21} aria-hidden="true" />
                ) : (
                  key
                )}
              </button>
            ))}
          </div>
          <Button type="submit" disabled={!canNext || pending}>
            {pending
              ? 'Working…'
              : member
                ? 'Preview transaction'
                : 'Scan Member QR'}
          </Button>
          {member ? (
            <details className="merchant-checkout-note">
              <summary>Add note</summary>
              <FormField
                label="Note (optional)"
                htmlFor="merchant-checkout-note"
              >
                <Textarea
                  id="merchant-checkout-note"
                  name="note"
                  rows={2}
                  maxLength={200}
                />
              </FormField>
            </details>
          ) : null}
        </form>
      )}
    </section>
  );
}

function profileLabel(profile: ServiceProfile) {
  const rate = profile.version_rate ?? profile.special_rate;
  return `${profile.name ?? 'Special service fee'}${rate ? ` (${trimAmount(rate)}%)` : ''}`;
}
