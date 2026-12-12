export interface RetryOptions {
  /** First retry delay ceiling. Default 1 s. */
  baseDelayMs: number;
  /** Upper bound for any delay. Default 5 min. */
  maxDelayMs: number;
}

export const DEFAULT_RETRY: RetryOptions = { baseDelayMs: 1_000, maxDelayMs: 300_000 };

/**
 * Exponential backoff with full jitter: uniform in [0, min(max, base · 2^attempt)].
 * `attempt` starts at 0 for the first retry. `retryAfterMs` from the server is a lower bound.
 */
export function backoffDelay(
  attempt: number,
  options: RetryOptions,
  random: () => number,
  retryAfterMs?: number,
): number {
  const exp = Math.min(options.maxDelayMs, options.baseDelayMs * 2 ** Math.min(attempt, 30));
  const jittered = Math.floor(random() * exp);
  return Math.max(jittered, retryAfterMs ?? 0);
}

/** Uniform random number in [0, 1) from a byte source. */
export function randomFraction(randomBytes: (n: number) => Uint8Array): number {
  const b = randomBytes(4);
  const n = (((b[0] ?? 0) << 24) >>> 0) + ((b[1] ?? 0) << 16) + ((b[2] ?? 0) << 8) + (b[3] ?? 0);
  return n / 2 ** 32;
}
