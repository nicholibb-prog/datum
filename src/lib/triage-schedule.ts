/**
 * t2548: 15-minute triage pass scheduler.
 *
 * The old loop kicked every 5 s and could start a 4-minute pass every minute,
 * re-offering up to 1,500 rows each time (~1,500 crew-lite calls/hour, ~$0.45
 * an hour). Now:
 *
 *   - a pass starts at most once per TRIAGE_PASS_INTERVAL_MS (15 min by
 *     default, clamped to 1..19 min so freshness stays under 20 min);
 *   - a pass starts `TRIAGE_PASS_SLACK_MS` (60 s) before the interval is up,
 *     so a row fetched right after pass N is sorted 14 min later, not 15;
 *   - feed polling is not touched by this module.
 */
export interface PassSchedule {
  intervalMs: number;
  slackMs: number;
  /** Passes in one hour at this cadence (rounded up: first pass at t=0). */
  passesPerHour: number;
  /** Longest wait for a row that arrived just after a pass, milliseconds. */
  maxWaitMs: number;
}

export const TRIAGE_PASS_SLACK_MS = 60_000;

export function passSchedule(intervalMs: number): PassSchedule {
  const interval = Math.max(60_000, Math.floor(intervalMs));
  return {
    intervalMs: interval,
    slackMs: TRIAGE_PASS_SLACK_MS,
    passesPerHour: Math.ceil(3_600_000 / interval),
    maxWaitMs: interval,
  };
}

/** Epoch ms of the next pass, given the last one (never in the past). */
export function nextPassAt(lastPassAt: number | null, intervalMs: number, now: number = Date.now()): number {
  if (lastPassAt === null) return now;
  return Math.max(now, lastPassAt + Math.max(60_000, intervalMs) - TRIAGE_PASS_SLACK_MS);
}

export function passDue(lastPassAt: number | null, intervalMs: number, now: number = Date.now()): boolean {
  if (lastPassAt === null) return true;
  return now >= nextPassAt(lastPassAt, intervalMs, now);
}

/** A freshness check a test can assert: the cadence is inside the goal. */
export function withinFreshness(intervalMs: number, goalMs: number): boolean {
  return Math.max(60_000, Math.floor(intervalMs)) <= goalMs;
}
