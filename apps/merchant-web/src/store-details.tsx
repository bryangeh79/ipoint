import {
  ApiError,
  createIdempotencyKey,
  describeApiError,
  type MerchantStoreDetailsDto,
  type StoreCoordinates,
  type StoreDetailsDto,
  type StoreDetailsInput,
} from '@ipoint/api-client';
import {
  merchantBusinessModes,
  merchantIndustries,
  type MerchantBusinessMode,
  type MerchantIndustryCode,
} from '@ipoint/types';
import {
  Alert,
  Button,
  Card,
  FormField,
  Input,
  PageHeader,
  Select,
  Skeleton,
} from '@ipoint/ui';
import { MapPin } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { merchantStoreDetailsApi } from './api/client';

type Context = { branchId: string; marketId: string };

function useStoreDetails({ branchId, marketId }: Context) {
  const [data, setData] = useState<MerchantStoreDetailsDto>();
  const [error, setError] = useState<unknown>();
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((value) => value + 1), []);
  useEffect(() => {
    let active = true;
    merchantStoreDetailsApi
      .getStoreDetails(branchId, marketId)
      .then((value) => {
        if (!active) return;
        setData(value);
        setError(undefined);
      })
      .catch((caught: unknown) => {
        if (active) setError(caught);
      });
    return () => {
      active = false;
    };
  }, [branchId, marketId, version]);
  return { data, error, reload, setData };
}

/** The approved details that members cannot filter or search by yet. */
function missingDetails({
  category,
  business_mode,
  coordinates,
}: StoreDetailsDto) {
  return [
    category ? '' : 'category',
    business_mode ? '' : 'online or physical store',
    coordinates || business_mode === 'online' ? '' : 'map location',
  ].filter(Boolean);
}

/**
 * A hint inside the listing status. Missing details never stop a listing, so
 * the text must not say so. Failures stay silent: this is only a hint.
 */
export function StoreDetailsHint({
  context,
  onOpen,
}: {
  context: Context;
  onOpen: () => void;
}) {
  const { data } = useStoreDetails(context);
  if (!data) return null;
  const missing = missingDetails(data.approved);
  const status = data.latest_request?.status;
  let text: string;
  if (status === 'REJECTED')
    text =
      'iPoint did not approve your store details. Read the reason, correct them and send them again.';
  else if (missing.length === 0) return null;
  else if (status === 'PENDING')
    text =
      'Your store details are waiting for review. Once approved, members can also find your store by category, by type and nearby.';
  else
    text = `Add your store details so members can also find your store by category, by type and nearby. Missing: ${missing.join(', ')}. Your store can be listed without them.`;
  return (
    <div className="merchant-listing-hint">
      <span>{text}</span>
      <Button size="sm" variant="secondary" onClick={onOpen}>
        Open store details
      </Button>
    </div>
  );
}

export function StoreDetailsPage({ context }: { context: Context }) {
  const { data, error, reload, setData } = useStoreDetails(context);
  const [sent, setSent] = useState(false);
  const latest = data?.latest_request;
  const rejected = latest?.status === 'REJECTED' ? latest : undefined;
  return (
    <section className="merchant-store-details">
      <PageHeader
        title="Store details"
        description="Members use these details to find your store by category, by type and nearby. iPoint checks every change before members see it."
        actions={
          <Button variant="secondary" onClick={reload}>
            Refresh
          </Button>
        }
      />
      {error ? (
        <Alert tone="error" title="Store details could not be loaded">
          {describeApiError(error).detail}
        </Alert>
      ) : null}
      {!data ? (
        error ? null : (
          <div role="status" aria-label="Loading store details">
            <Skeleton height={180} />
          </div>
        )
      ) : (
        <>
          <Card>
            <h2>Approved details</h2>
            <p className="merchant-muted">
              These stay in use while a change waits for review.
            </p>
            <Details value={data.approved} />
          </Card>
          {latest?.status === 'PENDING' ? (
            <Card>
              <h2>Waiting for review</h2>
              <Alert
                tone="info"
                title={
                  sent
                    ? 'Sent for review'
                    : `Sent on ${day(latest.submitted_at)}`
                }
              >
                You can make another change after iPoint has reviewed this one.
              </Alert>
              <Details value={latest.details} />
            </Card>
          ) : (
            <Card>
              <h2>{rejected ? 'Correct and send again' : 'Change details'}</h2>
              {rejected ? (
                <Alert
                  tone="warning"
                  title={`Not approved${rejected.reviewed_at ? ` on ${day(rejected.reviewed_at)}` : ''}`}
                >
                  Reason: {rejected.review_note}
                </Alert>
              ) : null}
              <StoreDetailsForm
                key={latest?.id}
                context={context}
                initial={rejected?.details ?? data.approved}
                approved={rejected ? undefined : data.approved}
                onSent={(value) => {
                  setSent(true);
                  setData(value);
                }}
                onReload={reload}
              />
            </Card>
          )}
        </>
      )}
    </section>
  );
}

function day(value: string) {
  return new Date(value).toLocaleDateString(undefined, { dateStyle: 'medium' });
}

function Details({ value }: { value: StoreDetailsDto }) {
  const { category, business_mode: mode, coordinates } = value;
  const rows = [
    ['Category', category?.name],
    ['Store type', mode ? merchantBusinessModes[mode] : undefined],
    [
      'Map location',
      coordinates
        ? `${coordinates.latitude}, ${coordinates.longitude}`
        : mode === 'online'
          ? 'Not needed for an online store'
          : undefined,
    ],
  ];
  return (
    <dl className="merchant-application-activity">
      {rows.map(([label, text]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{text ?? 'Not given yet'}</dd>
        </div>
      ))}
    </dl>
  );
}

const decimal = /^[+-]?\d+(\.\d+)?$/u;
/** Both numbers as map apps copy them. A decimal comma does not match. */
const pair = /^\s*([+-]?\d+\.\d+)\s*,\s*([+-]?\d+\.\d+)\s*$/u;

function coordinateError(label: string, value: string, limit: number) {
  const text = value.trim();
  if (!text) return `Enter the ${label}.`;
  if (!decimal.test(text))
    return 'Use a number with a decimal point, for example 3.139.';
  if (Math.abs(Number(text)) > limit)
    return `The ${label} must be between -${limit} and ${limit}.`;
  return undefined;
}

function submitError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.body.code === 'MERCHANT_STORE_CATEGORY_UNAVAILABLE')
      return 'This category is not available in your market. Choose another one.';
    if (error.status === 0 || error.status >= 500)
      return 'We could not confirm that your details were sent. Try again. They are never sent twice.';
  }
  return describeApiError(error).detail;
}

function StoreDetailsForm({
  context,
  initial,
  approved,
  onSent,
  onReload,
}: {
  context: Context;
  initial: StoreDetailsDto;
  /** Set when sending the same details again would change nothing. */
  approved?: StoreDetailsDto;
  onSent: (value: MerchantStoreDetailsDto) => void;
  onReload: () => void;
}) {
  const id = useId();
  const [category, setCategory] = useState<string>(
    initial.category?.code ?? '',
  );
  const [mode, setMode] = useState<string>(initial.business_mode ?? '');
  const [latitude, setLatitude] = useState(
    initial.coordinates ? String(initial.coordinates.latitude) : '',
  );
  const [longitude, setLongitude] = useState(
    initial.coordinates ? String(initial.coordinates.longitude) : '',
  );
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  /** The key belongs to one content, so a retry is never a second request. */
  const attempt = useRef<{ content: string; key: string }>(undefined);

  const needsLocation = mode === 'in_store' || mode === 'both';
  const latitudeError = coordinateError('latitude', latitude, 90);
  const longitudeError = coordinateError('longitude', longitude, 180);

  const setLocation = ({ latitude: lat, longitude: lng }: StoreCoordinates) => {
    setLatitude(String(lat));
    setLongitude(String(lng));
  };
  const type = (value: string, setOwn: (value: string) => void) => {
    const both = pair.exec(value);
    if (both) {
      setLatitude(both[1]!);
      setLongitude(both[2]!);
    } else setOwn(value);
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setChecked(true);
    setError('');
    if (needsLocation && (latitudeError || longitudeError)) {
      document
        .getElementById(`${id}-${latitudeError ? 'latitude' : 'longitude'}`)
        ?.focus();
      return;
    }
    const input: StoreDetailsInput = {
      category: category as MerchantIndustryCode,
      business_mode: mode as MerchantBusinessMode,
      coordinates: needsLocation
        ? { latitude: Number(latitude), longitude: Number(longitude) }
        : null,
    };
    if (
      approved?.category?.code === input.category &&
      approved.business_mode === input.business_mode &&
      approved.coordinates?.latitude === input.coordinates?.latitude &&
      approved.coordinates?.longitude === input.coordinates?.longitude
    ) {
      setError('These details are already approved. Change something first.');
      return;
    }
    const content = JSON.stringify(input);
    if (attempt.current?.content !== content)
      attempt.current = { content, key: createIdempotencyKey() };
    setBusy(true);
    try {
      onSent(
        await merchantStoreDetailsApi.submitStoreDetails(
          context.branchId,
          context.marketId,
          input,
          attempt.current.key,
        ),
      );
    } catch (caught) {
      setError(submitError(caught));
      // Sent before, for example in another tab: show what is waiting.
      if (
        caught instanceof ApiError &&
        caught.body.code === 'MERCHANT_STORE_DETAILS_PENDING'
      )
        onReload();
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="merchant-store-details-form"
      onSubmit={(event) => void submit(event)}
    >
      <FormField label="Category" htmlFor={`${id}-category`}>
        <Select
          id={`${id}-category`}
          required
          value={category}
          onChange={(event) => setCategory(event.target.value)}
        >
          <option value="">Select category</option>
          {merchantIndustries.map(({ code, label }) => (
            <option key={code} value={code}>
              {label}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField label="Store type" htmlFor={`${id}-mode`}>
        <Select
          id={`${id}-mode`}
          required
          value={mode}
          onChange={(event) => setMode(event.target.value)}
        >
          <option value="">Select store type</option>
          {Object.entries(merchantBusinessModes).map(([code, label]) => (
            <option key={code} value={code}>
              {label}
            </option>
          ))}
        </Select>
      </FormField>
      {needsLocation ? (
        <fieldset>
          <legend>Map location</legend>
          <CurrentLocation
            entered={`${latitude} ${longitude}`}
            onLocation={setLocation}
          />
          <p className="merchant-muted">
            Or type the numbers. In a map app, find your store and copy its
            coordinates. You can paste both numbers at once.
          </p>
          <div className="merchant-form-grid">
            <FormField
              label="Latitude"
              htmlFor={`${id}-latitude`}
              hint="Example: 3.139"
              error={checked ? latitudeError : undefined}
            >
              <Input
                id={`${id}-latitude`}
                autoComplete="off"
                aria-invalid={checked && Boolean(latitudeError)}
                value={latitude}
                onChange={(event) => type(event.target.value, setLatitude)}
              />
            </FormField>
            <FormField
              label="Longitude"
              htmlFor={`${id}-longitude`}
              hint="Example: 101.6869"
              error={checked ? longitudeError : undefined}
            >
              <Input
                id={`${id}-longitude`}
                autoComplete="off"
                aria-invalid={checked && Boolean(longitudeError)}
                value={longitude}
                onChange={(event) => type(event.target.value, setLongitude)}
              />
            </FormField>
          </div>
        </fieldset>
      ) : null}
      {error ? <Alert tone="error">{error}</Alert> : null}
      <Button type="submit" disabled={busy}>
        {busy ? 'Sending…' : 'Send for review'}
      </Button>
    </form>
  );
}

const typeInstead = 'Type the coordinates below instead.';

/** Fills in where this device is. Refusing it never blocks the form. */
function CurrentLocation({
  entered,
  onLocation,
}: {
  /** The typed coordinates. Typing while the device is asked wins. */
  entered: string;
  onLocation: (value: StoreCoordinates) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{
    tone: 'success' | 'warning';
    text: string;
  }>();
  const current = useRef(entered);
  const mounted = useRef(true);
  useEffect(() => {
    current.current = entered;
  }, [entered]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const locate = () => {
    if (!window.isSecureContext || !navigator.geolocation) {
      setMessage({
        tone: 'warning',
        text: `This device or browser cannot share its location here. ${typeInstead}`,
      });
      return;
    }
    const before = current.current;
    setBusy(true);
    setMessage(undefined);
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (!mounted.current) return;
        setBusy(false);
        if (current.current !== before) return;
        // Six decimals are about 10 cm, more than any device can measure.
        onLocation({
          latitude: Number(coords.latitude.toFixed(6)),
          longitude: Number(coords.longitude.toFixed(6)),
        });
        const metres = Math.ceil(coords.accuracy);
        setMessage(
          metres > 100
            ? {
                tone: 'warning',
                text: `This location is not exact: it can be ${distance(metres)} off. Try again on a phone in your store, or correct the numbers.`,
              }
            : {
                tone: 'success',
                text: `Location filled in, exact to about ${distance(metres)}.`,
              },
        );
      },
      ({ code }) => {
        if (!mounted.current) return;
        setBusy(false);
        setMessage({
          tone: 'warning',
          text:
            code === 1
              ? `You did not allow access to your location. ${typeInstead} To use the button, allow location for this site in your browser settings.`
              : `Your location could not be found. Try again, or type the coordinates below.`,
        });
      },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 },
    );
  };

  return (
    <>
      <p>Use this button while you are at the store.</p>
      <Button
        type="button"
        variant="secondary"
        disabled={busy}
        onClick={locate}
      >
        <MapPin size={18} aria-hidden="true" />
        {busy ? 'Finding your location…' : 'Use my current location'}
      </Button>
      {message ? <Alert tone={message.tone}>{message.text}</Alert> : null}
    </>
  );
}

function distance(metres: number) {
  return metres < 1000 ? `${metres} m` : `${Math.ceil(metres / 1000)} km`;
}
