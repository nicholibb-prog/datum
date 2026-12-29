/**
 * When the next triage pass may start. Pure arithmetic; what triggers a pass is
 * decided in cache.ts. A pass labels headlines that are already on the desk, so
 * nothing here affects how soon a headline appears.
 */

/** A pass starts this much before the interval is up. */
export const TRIAGE_PASS_SLACK_MS = 60_000;

/** Two passes never start closer together than this. */
export const TRIAGE_PASS_MIN_START_GAP_MS = 60_000;

/** Epoch ms of the next pass, given the last one (never in the past). */
export function nextPassAt(lastPassAt: number | null, intervalMs: number, now: number = Date.now()): number {
  if (lastPassAt === null) return now;
  const interval = Math.max(60_000, intervalMs);
  // Never two overlapping passes (a start inside a short pass is still later).
  const startGap = interval <= TRIAGE_PASS_MIN_START_GAP_MS ? interval : interval - TRIAGE_PASS_SLACK_MS;
  return Math.max(now, lastPassAt + startGap);
}

export function passDue(lastPassAt: number | null, intervalMs: number, now: number = Date.now()): boolean {
  if (lastPassAt === null) return true;
  return now >= nextPassAt(lastPassAt, intervalMs, now);
}
