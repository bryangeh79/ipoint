export interface RateLimitPort {
  consume(key: string, limit: number, windowSeconds: number): Promise<boolean>;
  /**
   * Take one use, named `id`, in every bucket at once. When any bucket is full
   * nothing is taken and the result is false.
   */
  reserve(
    keys: readonly string[],
    id: string,
    limit: number,
    windowSeconds: number,
  ): Promise<boolean>;
  /**
   * Give back only the use named `id`. Other uses stay counted, and a use from
   * a window that has ended is not taken from the new one.
   */
  release(keys: readonly string[], id: string): Promise<void>;
}

interface Bucket {
  count: number;
  resetAt: number;
}

interface Reservations {
  ids: Set<string>;
  resetAt: number;
}

export class InMemoryRateLimiter implements RateLimitPort {
  private readonly buckets = new Map<string, Bucket>();
  private readonly reservations = new Map<string, Reservations>();

  clear(): void {
    this.buckets.clear();
    this.reservations.clear();
  }

  consume(key: string, limit: number, windowSeconds: number): Promise<boolean> {
    const now = Date.now();
    const current = this.buckets.get(key);
    const bucket =
      !current || current.resetAt <= now
        ? { count: 0, resetAt: now + windowSeconds * 1000 }
        : current;
    bucket.count += 1;
    this.buckets.set(key, bucket);
    return Promise.resolve(bucket.count <= limit);
  }

  reserve(
    keys: readonly string[],
    id: string,
    limit: number,
    windowSeconds: number,
  ): Promise<boolean> {
    const now = Date.now();
    const current = keys.map((key) => {
      const held = this.reservations.get(key);
      return held && held.resetAt > now
        ? held
        : { ids: new Set<string>(), resetAt: now + windowSeconds * 1000 };
    });
    if (current.some(({ ids }) => ids.size >= limit))
      return Promise.resolve(false);
    keys.forEach((key, index) => {
      current[index]!.ids.add(id);
      this.reservations.set(key, current[index]!);
    });
    return Promise.resolve(true);
  }

  release(keys: readonly string[], id: string): Promise<void> {
    for (const key of keys) {
      const held = this.reservations.get(key);
      held?.ids.delete(id);
      if (held?.ids.size === 0) this.reservations.delete(key);
    }
    return Promise.resolve();
  }
}
