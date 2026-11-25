/**
 * t2417 freshness. Two concerns, both pure so they can be tested:
 *
 *   1. the poll cadence of a feed: wires and breaking sources every 60-120 s,
 *      everything else at 300 s or less, with jitter, a per-host gap and
 *      gradual (never windowed) spreading so no cycle drops a feed;
 *   2. the lag metric lives in lag-math.ts: fetchedAt minus when the row
 *      became available, not the story's publish stamp. The first page of a
 *      feed is backlog. Median and p95 are over 30 min and 24 h.
 */

export const FAST_INTERVAL_MS = 60_000;
export const FAST_MAX_MS = 120_000;
export const SLOW_INTERVAL_MS = 300_000;
/**
 * t2468: nothing polls slower than this. The slow lane used to be capped at
 * 300 s, so 102 of 125 feeds added up to 5 min to every story's lag before the
 * freshness math even saw it; 120 s keeps a full cycle well inside the 20 min
 * goal while a feed still answers at most twice a minute.
 */
export const SLOW_MIN_INTERVAL_MS = 120_000;
/** Per-host gap between two requests to the same host. */
export const HOST_GAP_MS = 1_000;
/** @deprecated older builds used 10-minute wires; kept for comparison. */
export const SUCCESS_INTERVAL_MS = 300_000;

/** The slice of Feed the cadence needs (keeps this module free of imports). */
export interface CadenceFeed {
  id: string;
  outletClass: string;
  layer?: string;
  intervalMs: number;
}

/**
 * A "fast" source is a wire or broadcaster (breaking feeds) or a physical
 * dataset alert (USGS, GDACS), whose whole reason to exist is being early.
 */
export function isFastFeed(feed: CadenceFeed): boolean {
  if (feed.layer === "physical") return true;
  return feed.outletClass === "wire" || feed.outletClass === "broadcaster";
}

/**
 * Poll cadence for one feed. Fast: 60 s; slow: 120 s at most (t2468; was
 * 300 s). A feed that asks for a tighter cadence than the cap keeps it.
 */
export function pollIntervalMs(feed: CadenceFeed): number {
  if (isFastFeed(feed)) {
    // Official/dataset rows stay on the slow lane even with a short config.
    if (feed.outletClass === "dataset" && feed.layer !== "physical") return SLOW_MIN_INTERVAL_MS;
    return FAST_INTERVAL_MS;
  }
  const configured = Number.isFinite(feed.intervalMs) && feed.intervalMs > 0 ? feed.intervalMs : SLOW_MIN_INTERVAL_MS;
  return Math.min(configured, SLOW_MIN_INTERVAL_MS);
}

/** Back-off floor stays per host (host-backoff.ts); a fetch never beats the cadence. */
export function maxPollIntervalMs(feed: CadenceFeed): number {
  return pollIntervalMs(feed) + FAST_MAX_MS;
}

/** Small positive offset in [0, ceiling), from id + cycle (no Math.random so tests are exact). */
export function jitterMs(id: string, cycle: number, ceiling: number): number {
  if (ceiling <= 0) return 0;
  let hash = 2166136261 >>> 0;
  const seed = `${id}:${cycle}`;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash % ceiling;
}

/** Jitter window: up to ~18 % of the cadence, never more than two minutes. */
export function jitterCeiling(intervalMs: number): number {
  return Math.min(FAST_MAX_MS, Math.round(intervalMs * 0.18));
}

/**
 * Next poll time for a feed. `ok` (a 200 or a 304) schedules the cadence with
 * jitter; a failure keeps the host back-off floor (never earlier than that).
 */
export function nextPollAt(
  feed: CadenceFeed,
  now: number,
  cycle: number,
  ok: boolean,
  backoffFloor = 0,
): number {
  const interval = pollIntervalMs(feed);
  const jitter = ok ? jitterMs(feed.id, cycle, jitterCeiling(interval)) : 0;
  const plain = now + interval + jitter;
  return Math.max(plain, backoffFloor);
}
