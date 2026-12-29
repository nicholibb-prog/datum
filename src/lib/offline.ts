/**
 * The poll loop used to answer a failure with one appended sentence and nothing
 * else: no attempt count, no countdown, no manual retry (item 97). This is the
 * pure part, so the three-miss policy is testable without a browser.
 */
export const OFFLINE_AFTER_MISSES = 3;

export interface PollHealth {
  misses: number;
  offline: boolean;
}

export const ONLINE: PollHealth = { misses: 0, offline: false };

/**
 * One poll outcome. Returns the same object when nothing changed, so the loop
 * can skip a re-render on every healthy 15 s poll.
 */
export function nextPollHealth(prev: PollHealth, result: "ok" | "miss"): PollHealth {
  if (result === "ok") return prev.misses === 0 && !prev.offline ? prev : ONLINE;
  if (prev.misses >= 1000) return prev;
  const misses = prev.misses + 1;
  return { misses, offline: misses >= OFFLINE_AFTER_MISSES };
}

function waitText(retryInMs: number, retrying: boolean): string {
  const seconds = Math.max(0, Math.ceil(retryInMs / 1000));
  return retrying ? `retrying in ${seconds}s` : "retrying now";
}

/** "Offline — retrying in 4s (attempt 3)", or "" while online. */
export function offlineLine(health: PollHealth, retryInMs: number, retrying = true): string {
  if (!health.offline) return "";
  return `Offline — ${waitText(retryInMs, retrying)} (attempt ${health.misses})`;
}

/**
 * The alert region's text. It must not contain the one-second countdown: an
 * assertive live region whose text changes every tick re-announces the whole
 * sentence on every tick. Keep this stable for the whole outage; the countdown
 * stays outside the live region.
 */
export function offlineAnnouncement(health: PollHealth): string {
  return health.offline ? "Offline — the desk cannot get a fresh snapshot." : "";
}

/** The visible, ticking half of the offline line (not in the live region). */
export function offlineCountdown(health: PollHealth, retryInMs: number, retrying = true): string {
  if (!health.offline) return "";
  const wait = waitText(retryInMs, retrying);
  return `${wait.charAt(0).toUpperCase()}${wait.slice(1)} (attempt ${health.misses}).`;
}

export interface DeskStateInput {
  /** The server's stale flag: nothing answered, so every row is last-kept. */
  stale: boolean;
  /** The server's partial flag: some feeds answered and some did not. */
  partial: boolean;
  /** Listed feeds that are not ok right now (errored or never fetched). */
  failed: number;
  /** Every listed feed in the snapshot. */
  listed: number;
}

/**
 * Snapshot-level stale/partial copy for the rail. SPEC: empty, stale and
 * partial-feed states say what happened and that the desk will try again.
 * Null when every listed source is ok. The empty panel already names failures
 * through emptyPanelReason, so callers show this line when rows are present.
 *
 * `partial` is also derived from the counts: a feed that has never been
 * fetched is not ok but carries no error, so the server's any-error flag alone
 * would call that desk complete.
 */
export function deskStateLine(state: DeskStateInput): string | null {
  if (state.stale) {
    return "No listed source answered. The rows below are the last items kept; the desk will try again.";
  }
  if (state.partial || (state.failed > 0 && state.failed < state.listed)) {
    const failed = Math.max(1, state.failed);
    return `Partial feed: ${failed} of ${state.listed} listed sources did not answer. The rows below are from the sources that did; the desk will try again.`;
  }
  return null;
}
