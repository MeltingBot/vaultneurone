// ─── Bounded Concurrency Pool ────────────────────────────────
//
// Runs `fn` over `items` with at most `concurrency` calls in flight.
// Unlike fixed batches (Promise.all per slice), a slot is refilled as soon
// as any call settles, so one slow object no longer stalls the others.

/**
 * Process every item with bounded concurrency.
 * Stops scheduling new work on the first error and rejects with that error
 * once in-flight calls have settled. Results are returned in input order.
 * Cancellation is the caller's job: throw from `fn` (e.g. on an aborted
 * signal) and the pool stops like on any other error.
 */
export async function runPool<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  let firstError: unknown;

  async function worker(): Promise<void> {
    while (!failed && next < items.length) {
      const i = next++;
      try {
        results[i] = await fn(items[i], i);
      } catch (err) {
        if (!failed) {
          failed = true;
          firstError = err;
        }
        return;
      }
    }
  }

  const workers = Array.from(
    { length: Math.max(1, Math.min(concurrency, items.length)) },
    () => worker(),
  );
  await Promise.all(workers);

  if (failed) throw firstError;
  return results;
}

/**
 * Run small items with `smallConcurrency` first, then large ones (size >=
 * `largeThreshold`) with `largeConcurrency`. Many small objects then get the
 * full parallelism, while large transfers do not have their bandwidth split
 * too thin.
 */
export async function runSizedPool<T>(
  items: readonly T[],
  sizeOf: (item: T) => number,
  largeThreshold: number,
  smallConcurrency: number,
  largeConcurrency: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  const small = items.filter(i => sizeOf(i) < largeThreshold);
  const large = items.filter(i => sizeOf(i) >= largeThreshold);
  await runPool(small, smallConcurrency, fn);
  await runPool(large, largeConcurrency, fn);
}
