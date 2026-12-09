import { Alert, Button, FormField, Input, Textarea } from '@ipoint/ui';
import { ArrowLeft, Delete, ScanLine } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from './api/client';
import { trimAmount } from './amount';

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
}: {
  context: { branchId: string; marketId: string };
  error: ReactNode;
  onSubmit: (data: FormData) => Promise<void>;
  onBack: () => void;
}) {
  const [amount, setAmount] = useState('');
  const [scanning, setScanning] = useState(false);
  const [token, setToken] = useState('');
  const [camera, setCamera] = useState(false);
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
    if (scanning) {
      setCamera(false);
      setToken('');
      setScanning(false);
    } else {
      onBack();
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
          aria-label={scanning ? 'Back to amount' : 'Back to history'}
          onClick={back}
          disabled={pending}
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
                    setToken(value);
                    setCamera(false);
                  }}
                />
              ) : (
                <ScanLine size={56} strokeWidth={1.25} aria-hidden="true" />
              )}
            </div>
            <p>
              {token
                ? 'Member code received'
                : 'Align QR code within the frame'}
            </p>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setCamera(!camera)}
              disabled={pending}
            >
              {camera ? 'Stop camera' : 'Open camera'}
            </Button>
          </div>
          {error}
          <form
            className="merchant-qr-form"
            onSubmit={async (event) => {
              event.preventDefault();
              if (submitting.current || !token.trim()) return;
              const data = new FormData(event.currentTarget);
              data.set('amount', amount);
              if (selected) data.set('packageId', selected);
              setCamera(false);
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
              />
            </FormField>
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
            <Button type="submit" disabled={pending}>
              {pending ? 'Working…' : 'Preview transaction'}
            </Button>
          </form>
        </>
      ) : (
        <form
          className="merchant-amount-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (canNext) setScanning(true);
          }}
        >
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
          <Button type="submit" disabled={!canNext}>
            Scan Member QR
          </Button>
        </form>
      )}
    </section>
  );
}

function profileLabel(profile: ServiceProfile) {
  const rate = profile.version_rate ?? profile.special_rate;
  return `${profile.name ?? 'Special service fee'}${rate ? ` (${trimAmount(rate)}%)` : ''}`;
}

function QrCamera({ onRead }: { onRead: (value: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const latestRead = useRef(onRead);
  latestRead.current = onRead;
  const [failure, setFailure] = useState(false);

  useEffect(() => {
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active = true;
    async function start() {
      if (!navigator.mediaDevices?.getUserMedia)
        throw new Error('Camera unavailable');
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      if (!active || !video.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      const player = video.current;
      player.srcObject = stream;
      await player.play();
      const { default: decode } = await import('jsqr');
      if (!active) return;
      const canvas = document.createElement('canvas');
      const painter = canvas.getContext('2d', { willReadFrequently: true });
      if (!painter) throw new Error('QR reader unavailable');
      function detect() {
        if (!active || !painter) return;
        if (player.videoWidth > 0 && player.readyState >= 2) {
          const scale = Math.min(
            1,
            640 / Math.max(player.videoWidth, player.videoHeight),
          );
          const width = Math.round(player.videoWidth * scale);
          const height = Math.round(player.videoHeight * scale);
          if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
          }
          painter.drawImage(player, 0, 0, width, height);
          const image = painter.getImageData(0, 0, width, height);
          const result = decode(image.data, width, height);
          if (result?.data && result.data.length <= 2048) {
            latestRead.current(result.data);
            return;
          }
        }
        timer = setTimeout(detect, 140);
      }
      detect();
    }
    void start().catch(() => {
      stream?.getTracks().forEach((track) => track.stop());
      if (active) setFailure(true);
    });
    return () => {
      active = false;
      clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  return failure ? (
    <p role="status">
      Camera unavailable. Use a scanner or paste the member QR token.
    </p>
  ) : (
    <video ref={video} muted playsInline aria-label="Member QR camera" />
  );
}
