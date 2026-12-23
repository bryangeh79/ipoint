import { trimAmount } from './amount';

export function publicHttpUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') &&
      !url.username &&
      !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}

export function formatDailyRewardRate(
  rate: string | null | undefined,
): string | null {
  return rate && /^\d+(?:\.\d+)?$/u.test(rate) ? `${trimAmount(rate)}%` : null;
}

/** Translation key for how a store sells; null when it has not said. */
export function merchantChannelKey(store: {
  isOnline: boolean;
  isOffline: boolean;
}) {
  if (store.isOnline)
    return store.isOffline
      ? 'merchants.channelBoth'
      : 'merchants.channelOnline';
  return store.isOffline ? 'merchants.channelInStore' : null;
}

export function formatMerchantAddress(address: unknown) {
  if (typeof address === 'string') {
    const text = address.trim();
    return { text, destination: text };
  }
  if (!address || typeof address !== 'object' || Array.isArray(address)) {
    return { text: '', destination: '' };
  }
  const values = address as Record<string, unknown>;
  const field = (key: string) => {
    const value = values[key];
    return typeof value === 'string' ? value.trim() : '';
  };
  const street = field('line_1');
  const city = [field('postcode'), field('city')].filter(Boolean).join(' ');
  const text = [
    street,
    field('line_2'),
    city,
    field('state') || field('region'),
    field('country_code'),
  ]
    .filter(Boolean)
    .join(', ');
  return { text, destination: street ? text : '' };
}
