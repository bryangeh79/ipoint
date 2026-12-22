import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';

class MediaQueryListStub extends EventTarget implements MediaQueryList {
  readonly media: string;
  readonly matches: boolean;
  onchange:
    | ((this: MediaQueryList, ev: MediaQueryListEvent) => unknown)
    | null = null;

  constructor(query: string) {
    super();
    this.media = query;
    this.matches =
      query.includes('min-width: 768px') && !query.includes('display-mode');
  }

  addListener(): void {}
  removeListener(): void {}
  dispatchEvent(event: Event): boolean {
    return super.dispatchEvent(event);
  }
}

configure({ asyncUtilTimeout: 5_000 });

// Mocked responses resolve within a microtask, so a test that queries page data
// right after its heading appears passes or fails by luck. Real responses take
// time: a short delay keeps the loading state visible, and such a test fails
// every time instead of at random.
const readJson = Object.getOwnPropertyDescriptor(Response.prototype, 'json')!
  .value as (this: Response) => Promise<unknown>;
const { setTimeout: realSetTimeout } = globalThis;
Response.prototype.json = async function (this: Response) {
  await new Promise((resolve) => realSetTimeout(resolve, 10));
  return readJson.call(this);
};

beforeEach(() => {
  document.documentElement.lang = 'en';
  const values = new Map<string, string>();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
      clear: () => values.clear(),
      key: (index: number) => [...values.keys()][index] ?? null,
      get length() {
        return values.size;
      },
    } satisfies Storage,
  });
  window.history.replaceState({}, '', '/admin/login');
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => new MediaQueryListStub(query),
  });
  Object.defineProperty(window.navigator, 'onLine', {
    configurable: true,
    value: true,
  });
  Object.defineProperty(window.navigator, 'serviceWorker', {
    configurable: true,
    value: { register: vi.fn() },
  });
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: vi.fn(() => null),
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
