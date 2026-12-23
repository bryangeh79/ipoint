import { Alert, Button, FormField, Input, Textarea } from '@ipoint/ui';
import {
  describeApiError,
  type MerchantTransactionMemberLookupDto,
} from '@ipoint/api-client';
import { ArrowLeft, Delete, ScanLine } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { merchantTransactionApi } from './api/client';
import { QrCamera } from './qr-camera';
import {
  ServiceProfileChoices,
  chosenProfile,
  useServiceProfiles,
} from './service-profiles';

const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'delete'];
const amountPattern = /^[0-9]+(?:\.[0-9]+)?$/;

export function MobileCheckout({
  context,
  profilesVersion,
  onPackageChange,
  error,
  onSubmit,
  onBack,
  onRescan,
}: {
  context: { branchId: string; marketId: string };
  profilesVersion: number;
  onPackageChange: () => void;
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
  const serviceProfiles = useServiceProfiles(context, profilesVersion);
  const { profiles, failed: profileFailed } = serviceProfiles;
  const [choice, setChoice] = useState('');
  const selected = chosenProfile(profiles, choice);
  const submitting = useRef(false);
  const [pending, setPending] = useState(false);
  const canNext =
    amount.length <= 50 &&
    amountPattern.test(amount) &&
    /[1-9]/.test(amount) &&
    (profileFailed || profiles?.length === 1 || Boolean(selected));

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
          <ServiceProfileChoices
            {...serviceProfiles}
            selected={selected}
            disabled={pending}
            onSelect={(id) => {
              setChoice(id);
              onPackageChange();
            }}
          />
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
