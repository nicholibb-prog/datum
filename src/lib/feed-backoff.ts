/** Per-feed failure backoff. A timeout or a 5xx waits this feed out; other feeds keep polling. */
export const FEED_BASE_BACKOFF_MS = 30_000;
export const FEED_MAX_BACKOFF_MS = 60 * 60_000;

export interface FeedBackoff {
  failures: number;
  until: number;
}

/** Exponential wait from 30 s, capped at one hour. A success drops the record. */
export function noteFeedFailure(prev: FeedBackoff | undefined, now: number): FeedBackoff {
  const failures = (prev?.failures ?? 0) + 1;
  const exponential = Math.min(FEED_MAX_BACKOFF_MS, FEED_BASE_BACKOFF_MS * 2 ** Math.min(failures - 1, 16));
  return { failures, until: now + exponential };
}

export function feedDelayMs(prev: FeedBackoff | undefined, now: number): number {
  if (!prev) return 0;
  return Math.max(0, prev.until - now);
}
