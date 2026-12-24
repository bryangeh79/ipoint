import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@ipoint/ui';

const WEEKDAYS = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
] as const;

const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;

interface Interval {
  opens: string;
  closes: string;
  overnight: boolean;
}

/** A single period from midnight to midnight is the whole day (D-101). */
function isOpenAllDay(times: unknown[]): boolean {
  const [only] = times as Array<Partial<Interval> | null>;
  return (
    times.length === 1 && only?.opens === '00:00' && only.closes === '00:00'
  );
}

/** One opening time, or null when it cannot be read or could mean two things. */
function readInterval(value: unknown): Interval | null {
  if (!value || typeof value !== 'object') return null;
  const { opens, closes } = value as Record<string, unknown>;
  return typeof opens === 'string' &&
    typeof closes === 'string' &&
    TIME.test(opens) &&
    TIME.test(closes) &&
    opens !== closes
    ? { opens, closes, overnight: closes < opens }
    : null;
}

export function MerchantBusinessHours({
  hours,
  today,
  status,
}: {
  hours: unknown;
  /** Weekday in the store's market. */
  today?: string | null;
  /** The same open or closed badge as the top of the page, if known. */
  status: ReactNode;
}) {
  const { t } = useTranslation();
  const schedule = (hours ?? {}) as Record<string, unknown>;

  if (!WEEKDAYS.some((day) => Array.isArray(schedule[day]))) {
    return <p className="ip-text-muted">{t('merchants.unknownStatus')}</p>;
  }

  function describe(day: string): string {
    const times = schedule[day] ?? [];
    if (!Array.isArray(times)) return t('merchants.unknownStatus');
    if (times.length === 0) return t('merchants.dayOff');
    if (isOpenAllDay(times)) return t('merchants.openAllDay');
    const intervals = times.map(readInterval);
    if (intervals.includes(null)) return t('merchants.unknownStatus');
    return intervals
      .map((interval) =>
        t(
          interval!.overnight
            ? 'merchants.hoursOvernight'
            : 'merchants.hoursSameDay',
          { opens: interval!.opens, closes: interval!.closes },
        ),
      )
      .join(', ');
  }

  return (
    <ul className="ip-merchant-detail__hours">
      {WEEKDAYS.map((day) => (
        <li key={day} className="ip-merchant-detail__hours-row">
          <span className="ip-merchant-detail__hours-day">
            {t(`weekdays.${day}`)}
            {day === today && (
              <>
                <Badge tone="brand">{t('merchants.today')}</Badge>
                {status}
              </>
            )}
          </span>
          <span className="ip-merchant-detail__hours-time">
            {describe(day)}
          </span>
        </li>
      ))}
    </ul>
  );
}
