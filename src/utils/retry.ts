// ─── Exponential Backoff Retry ───────────────────────────────

import { MAX_RETRIES, RETRY_BASE_DELAY_MS } from '../constants.ts';
import { VaultStorageError } from '../storage/storageAdapter.ts';

/** Error codes that should NOT be retried. */
const NON_RETRYABLE_CODES = new Set(['auth', 'quota', 'cors']);

/**
 * Execute a function with exponential backoff retry.
 * Does not retry auth, quota, or CORS errors.
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  maxRetries: number = MAX_RETRIES,
  baseDelayMs: number = RETRY_BASE_DELAY_MS,
): Promise<T> {
  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;

      // Don't retry non-retryable errors
      if (err instanceof VaultStorageError && NON_RETRYABLE_CODES.has(err.code)) {
        throw err;
      }

      // Don't retry on last attempt
      if (attempt === maxRetries) {
        throw err;
      }

      // Exponential backoff: 1s, 2s, 4s, ...
      const delay = baseDelayMs * Math.pow(2, attempt);
      await sleep(delay);
    }
  }

  throw lastError;
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
