import { useSyncExternalStore } from 'react';

const phoneWidth = '(max-width: 767px)';

function subscribe(onChange: () => void) {
  const query = window.matchMedia?.(phoneWidth);
  query?.addEventListener('change', onChange);
  return () => query?.removeEventListener('change', onChange);
}

function matches() {
  return window.matchMedia?.(phoneWidth).matches ?? false;
}

export function useMerchantMobile() {
  return useSyncExternalStore(subscribe, matches);
}
