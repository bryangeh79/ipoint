import {
  ApiError,
  createIdempotencyKey,
  describeApiError,
} from '@ipoint/api-client';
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
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { api } from './api/client';

type Context = { branchId: string; marketId: string };
interface Period {
  opens: string;
  closes: string;
}
type Mode = '' | 'closed' | 'all-day' | 'hours';
interface DayDraft {
  /** Empty until the owner decides, so nothing is taken as closed. */
  mode: Mode;
  periods: Period[];
  /** Saved content of this day that the page cannot show in its fields. */
  unreadable?: string;
}

const days = [
  ['monday', 'Monday'],
  ['tuesday', 'Tuesday'],
  ['wednesday', 'Wednesday'],
  ['thursday', 'Thursday'],
  ['friday', 'Friday'],
  ['saturday', 'Saturday'],
  ['sunday', 'Sunday'],
] as const;
type Day = (typeof days)[number][0];
type Week = Record<Day, DayDraft>;
type Problems = Partial<Record<Day, string>>;
const dayName = Object.fromEntries(days) as Record<Day, string>;
const isDay = (value: string): value is Day => value in dayName;

const time = /^([01]\d|2[0-3]):[0-5]\d$/u;
const midnight = '00:00';
const maxPeriods = 2;
const newPeriod: Period = { opens: '', closes: '' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPeriod(value: unknown): value is Period {
  return (
    isRecord(value) &&
    Object.keys(value).length === 2 &&
    typeof value.opens === 'string' &&
    typeof value.closes === 'string' &&
    time.test(value.opens) &&
    time.test(value.closes)
  );
}

/** Saved content as the merchant can read it, whatever it is. */
function describe(value: unknown): string {
  return Array.isArray(value) && value.length > 0 && value.every(isPeriod)
    ? value.map(({ opens, closes }) => `${opens}–${closes}`).join(', ')
    : JSON.stringify(value);
}

function readDay(value: unknown): DayDraft {
  const undecided: DayDraft = { mode: '', periods: [] };
  if (value === undefined) return undecided;
  if (Array.isArray(value) && value.every(isPeriod)) {
    const [first] = value;
    if (!first) return { mode: 'closed', periods: [] };
    if (
      value.length === 1 &&
      first.opens === midnight &&
      first.closes === midnight
    )
      return { mode: 'all-day', periods: [] };
    if (
      value.length <= maxPeriods &&
      value.every(({ opens, closes }) => opens !== closes)
    )
      return { mode: 'hours', periods: value };
  }
  return { ...undecided, unreadable: describe(value) };
}

function readWeek(saved: unknown): { week: Week; unreadable?: string } {
  const source = isRecord(saved) ? saved : {};
  const others = isRecord(saved)
    ? Object.fromEntries(Object.entries(saved).filter(([key]) => !isDay(key)))
    : (saved ?? {});
  return {
    week: Object.fromEntries(
      days.map(([day]) => [day, readDay(source[day])]),
    ) as Week,
    unreadable:
      isRecord(others) && Object.keys(others).length === 0
        ? undefined
        : JSON.stringify(others),
  };
}

function toHours(week: Week): Record<Day, Period[]> {
  return Object.fromEntries(
    days.map(([day]) => {
      const { mode, periods } = week[day];
      if (mode === 'all-day')
        return [day, [{ opens: midnight, closes: midnight }]];
      return [day, mode === 'hours' ? periods : []];
    }),
  ) as Record<Day, Period[]>;
}

const minutes = (value: string) =>
  Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
/** Minutes from the start of the day; the end can lie in the next day. */
const range = ({ opens, closes }: Period) => {
  const start = minutes(opens);
  const end = minutes(closes);
  return { start, end: end > start ? end : end + 1440 };
};

/** The rules of the server (D-101), in words for the owner. */
function findProblems(week: Week): Problems {
  const problems: Problems = {};
  for (const [day] of days) {
    const { mode, periods } = week[day];
    if (!mode) problems[day] = 'Choose closed, open all day or set times.';
    if (mode !== 'hours') continue;
    if (periods.some(({ opens, closes }) => !opens || !closes))
      problems[day] = 'Enter an opening and a closing time.';
    else if (periods.some(({ opens, closes }) => opens === closes))
      problems[day] =
        'Opening and closing time are the same. If the store never closes on this day, choose Open all day.';
    else {
      const [first, second] = periods.map(range);
      if (
        first &&
        second &&
        first.start < second.end &&
        second.start < first.end
      )
        problems[day] = 'The two periods overlap. Correct one of them.';
    }
  }
  const hours = toHours(week);
  days.forEach(([day], index) => {
    const [next, nextName] = days[(index + 1) % days.length]!;
    if (problems[day] || problems[next]) return;
    const end = Math.max(
      0,
      ...hours[day].map((item) => range(item).end - 1440),
    );
    if (hours[next].some(({ opens }) => minutes(opens) < end))
      problems[day] =
        `These hours run past midnight into the hours of ${nextName}. Close earlier, or let ${nextName} start later.`;
  });
  return problems;
}

/** The days the server refused, from paths such as business_hours.friday.0. */
function refusedDays(error: unknown): Problems {
  const problems: Problems = {};
  if (!(error instanceof ApiError)) return problems;
  const details: unknown = error.body.details;
  if (!Array.isArray(details)) return problems;
  for (const detail of details as unknown[]) {
    if (!isRecord(detail) || typeof detail.path !== 'string') continue;
    const day = detail.path.split('.')[1] ?? '';
    if (isDay(day))
      problems[day] ??= `iPoint refused these hours: ${String(detail.message)}`;
  }
  return problems;
}

/** True when no day has any hours yet, a day off included. */
function withoutHours(saved: unknown): boolean {
  return (
    saved === null ||
    saved === undefined ||
    (isRecord(saved) && Object.keys(saved).length === 0)
  );
}

/** A reminder on the first page. Hours never affect the listing (D-101). */
export function OpeningHoursHint({
  saved,
  onOpen,
}: {
  saved: unknown;
  onOpen: () => void;
}) {
  if (!withoutHours(saved)) return null;
  return (
    <Card className="merchant-hours-hint">
      <h2>Add your opening hours</h2>
      <p>
        You have not entered opening hours, so members cannot see when your
        store is open.
      </p>
      <Button size="sm" variant="secondary" onClick={onOpen}>
        Open opening hours
      </Button>
    </Card>
  );
}

export function OpeningHoursPage({ context }: { context: Context }) {
  const { branchId, marketId } = context;
  const [profile, setProfile] = useState<{ business_hours: unknown }>();
  const [error, setError] = useState<unknown>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setError(undefined);
    api
      .request<{ business_hours: unknown }>(
        `/merchant/branches/${branchId}/profile`,
        { marketId },
      )
      .then((value) => {
        if (active) setProfile(value);
      })
      .catch((caught: unknown) => {
        if (active) setError(caught);
      });
    return () => {
      active = false;
    };
  }, [branchId, marketId, attempt]);
  return (
    <section className="merchant-hours">
      <PageHeader
        title="Opening hours"
        description="Members see these hours on your store page as soon as you save them. All times are in the time zone of your store’s market."
      />
      {error ? (
        <Alert tone="error" title="Opening hours could not be loaded">
          {describeApiError(error).detail}{' '}
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setAttempt((value) => value + 1)}
          >
            Try again
          </Button>
        </Alert>
      ) : !profile ? (
        <div role="status" aria-label="Loading opening hours">
          <Skeleton height={180} />
        </div>
      ) : (
        <OpeningHoursForm context={context} saved={profile.business_hours} />
      )}
    </section>
  );
}

function OpeningHoursForm({
  context,
  saved,
}: {
  context: Context;
  saved: unknown;
}) {
  const id = useId();
  const [initial] = useState(() => readWeek(saved));
  const [week, setWeek] = useState(initial.week);
  const [unreadable, setUnreadable] = useState(initial.unreadable);
  const [empty, setEmpty] = useState(() => withoutHours(saved));
  const [checked, setChecked] = useState(false);
  const [refused, setRefused] = useState<Problems>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{
    tone: 'success' | 'info' | 'error';
    text: string;
  }>();
  /** The key belongs to one content, so a retry is never a second change. */
  const attempt = useRef<{ content: string; key: string }>(undefined);

  const own = findProblems(week);
  const problems: Problems = checked ? { ...refused, ...own } : refused;

  const change = (changes: Partial<Week>) => {
    setWeek((current) => ({ ...current, ...changes }));
    setRefused({});
    setMessage(undefined);
  };

  // Fields cannot take the focus until the save has ended.
  useEffect(() => {
    const first = days.find(([day]) => refused[day]);
    if (first && !busy) document.getElementById(`${id}-${first[0]}`)?.focus();
  }, [refused, busy, id]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setChecked(true);
    setMessage(undefined);
    if (Object.keys(own).length > 0) {
      setMessage({
        tone: 'error',
        text: 'Not saved yet. Check the days marked below.',
      });
      const first = days.find(([day]) => own[day]);
      if (first) document.getElementById(`${id}-${first[0]}`)?.focus();
      return;
    }
    const hours = toHours(week);
    const content = JSON.stringify(hours);
    if (attempt.current?.content !== content)
      attempt.current = { content, key: createIdempotencyKey() };
    setBusy(true);
    try {
      await api.request(`/merchant/branches/${context.branchId}/profile`, {
        method: 'PATCH',
        marketId: context.marketId,
        idempotencyKey: attempt.current.key,
        body: { business_hours: hours },
      });
      attempt.current = undefined;
      setWeek(readWeek(hours).week);
      setUnreadable(undefined);
      setEmpty(false);
      setChecked(false);
      setMessage({ tone: 'success', text: 'Opening hours saved.' });
    } catch (caught) {
      const found = refusedDays(caught);
      setRefused(found);
      const unclear =
        !(caught instanceof ApiError) ||
        caught.status === 0 ||
        caught.status >= 500;
      setMessage({
        tone: 'error',
        text: unclear
          ? 'We could not confirm that your opening hours were saved. Try again.'
          : Object.keys(found).length > 0
            ? 'Not saved yet. Check the days marked below.'
            : describeApiError(caught).detail,
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="merchant-hours-form"
      noValidate
      onSubmit={(event) => void save(event)}
    >
      {empty ? (
        <Alert tone="info" title="No opening hours yet">
          Members see no opening hours for your store. Make a choice for every
          day, then save.
        </Alert>
      ) : null}
      {unreadable ? (
        <Alert tone="warning" title="Some saved content cannot be shown here">
          Saving this page removes it: {unreadable}
        </Alert>
      ) : null}
      {days.map(([day, name]) => (
        <DayFields
          key={day}
          id={`${id}-${day}`}
          day={day}
          name={name}
          draft={week[day]}
          problem={problems[day]}
          disabled={busy}
          onChange={(draft) => change({ [day]: draft })}
          onCopy={(targets) => {
            const { mode, periods } = week[day];
            change(
              Object.fromEntries(
                targets.map((target) => [
                  target,
                  // What could not be shown stays visible until it is saved.
                  { ...week[target], mode, periods },
                ]),
              ),
            );
            setMessage({
              tone: 'info',
              text: `${name} was copied to ${targets.map((target) => dayName[target]).join(', ')}. Save to keep it.`,
            });
          }}
        />
      ))}
      {message ? <Alert tone={message.tone}>{message.text}</Alert> : null}
      <Button type="submit" disabled={busy}>
        {busy ? 'Saving…' : 'Save opening hours'}
      </Button>
    </form>
  );
}

function DayFields({
  id,
  day,
  name,
  draft,
  problem,
  disabled,
  onChange,
  onCopy,
}: {
  id: string;
  day: Day;
  name: string;
  draft: DayDraft;
  problem?: string;
  disabled: boolean;
  onChange: (draft: DayDraft) => void;
  onCopy: (targets: Day[]) => void;
}) {
  const [copying, setCopying] = useState(false);
  const [targets, setTargets] = useState<Day[]>([]);
  const others = days.filter(([other]) => other !== day);
  const { mode, periods } = draft;
  const setPeriod = (index: number, changes: Partial<Period>) =>
    onChange({
      ...draft,
      periods: periods.map((period, position) =>
        position === index ? { ...period, ...changes } : period,
      ),
    });
  return (
    <Card className="merchant-hours-day" role="group" aria-label={name}>
      <FormField label={name} htmlFor={id} error={problem}>
        <Select
          id={id}
          value={mode}
          aria-invalid={problem ? true : undefined}
          disabled={disabled}
          onChange={(event) => {
            const next = event.target.value as Mode;
            onChange({
              ...draft,
              mode: next,
              periods:
                next === 'hours' && periods.length === 0
                  ? [newPeriod]
                  : periods,
            });
          }}
        >
          <option value="" disabled>
            Not chosen yet
          </option>
          <option value="closed">Closed</option>
          <option value="all-day">Open all day</option>
          <option value="hours">Set times</option>
        </Select>
      </FormField>
      {draft.unreadable ? (
        <p className="merchant-hours-saved">
          Saved now: {draft.unreadable}. This page cannot keep it as it is, so
          choose again for this day.
        </p>
      ) : null}
      {mode === 'hours'
        ? periods.map(({ opens, closes }, index) => {
            const label = periods.length > 1 ? ` ${index + 1}` : '';
            return (
              <div className="merchant-hours-period" key={index}>
                <FormField label={`Opens${label}`} htmlFor={`${id}-o${index}`}>
                  <Input
                    id={`${id}-o${index}`}
                    type="time"
                    value={opens}
                    disabled={disabled}
                    onChange={(event) =>
                      setPeriod(index, { opens: event.target.value })
                    }
                  />
                </FormField>
                <FormField label={`Closes${label}`} htmlFor={`${id}-c${index}`}>
                  <Input
                    id={`${id}-c${index}`}
                    type="time"
                    value={closes}
                    disabled={disabled}
                    onChange={(event) =>
                      setPeriod(index, { closes: event.target.value })
                    }
                  />
                </FormField>
                {periods.length > 1 ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    type="button"
                    disabled={disabled}
                    onClick={() =>
                      onChange({
                        ...draft,
                        periods: periods.filter(
                          (_, position) => position !== index,
                        ),
                      })
                    }
                  >
                    Remove period {index + 1}
                  </Button>
                ) : null}
                {opens && closes && closes < opens ? (
                  <small>
                    {closes === midnight
                      ? 'Closes at midnight.'
                      : 'Closes on the next day.'}
                  </small>
                ) : null}
              </div>
            );
          })
        : null}
      <div className="merchant-commerce-actions">
        {mode === 'hours' && periods.length < maxPeriods ? (
          <Button
            size="sm"
            variant="secondary"
            type="button"
            disabled={disabled}
            onClick={() =>
              onChange({ ...draft, periods: [...periods, newPeriod] })
            }
          >
            Add a second period
          </Button>
        ) : null}
        {mode ? (
          <Button
            size="sm"
            variant="secondary"
            type="button"
            disabled={disabled}
            aria-expanded={copying}
            aria-label={`Copy ${name} to other days`}
            onClick={() => {
              setTargets([]);
              setCopying(!copying);
            }}
          >
            Copy to other days
          </Button>
        ) : null}
      </div>
      {mode && copying ? (
        <fieldset className="merchant-hours-copy">
          <legend>Copy {name} to</legend>
          <div>
            {others.map(([other, label]) => (
              <label key={other}>
                <input
                  type="checkbox"
                  checked={targets.includes(other)}
                  onChange={(event) =>
                    setTargets(
                      others
                        .map(([value]) => value)
                        .filter((value) =>
                          value === other
                            ? event.target.checked
                            : targets.includes(value),
                        ),
                    )
                  }
                />{' '}
                {label}
              </label>
            ))}
          </div>
          <div className="merchant-commerce-actions">
            <Button
              size="sm"
              variant="secondary"
              type="button"
              onClick={() => setTargets(others.map(([value]) => value))}
            >
              Select all days
            </Button>
            <Button
              size="sm"
              type="button"
              disabled={disabled || targets.length === 0}
              onClick={() => {
                onCopy(targets);
                setCopying(false);
              }}
            >
              Copy
            </Button>
          </div>
        </fieldset>
      ) : null}
    </Card>
  );
}
