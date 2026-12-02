/**
 * Maps `items` through `fn` with at most `limit` promises outstanding.
 *
 * Bounds fan-out over collections whose size is set by the data rather than the
 * code — a library sync walks thousands of books, and a bare `Promise.all` over
 * that would open thousands of sockets against a single host at once.
 *
 * Results keep input order. `fn` rejecting rejects the whole call, so callers
 * that want per-item failures to be survivable must handle them inside `fn`.
 * After a failure no new items start, and the call rejects only once the
 * running ones settle, so no work outlives it.
 */
/**
 * Returns a wrapper that runs at most `limit` calls at once, across every
 * caller that shares it. Later calls wait their turn in order.
 */
export function createLimiter(limit: number) {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active < limit) active++;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await fn();
    } finally {
      // Hand the slot straight to the next caller, so `active` never overshoots.
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  let failed = false;

  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (!failed && cursor < items.length) {
        const index = cursor++;
        try {
          results[index] = await fn(items[index]);
        } catch (err) {
          failed = true;
          throw err;
        }
      }
    }
  );

  const rejected = (await Promise.allSettled(workers)).find(
    (outcome): outcome is PromiseRejectedResult => outcome.status === "rejected"
  );
  if (rejected) throw rejected.reason;
  return results;
}
