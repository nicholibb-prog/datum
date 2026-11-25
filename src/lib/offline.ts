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

/** "Offline — retrying in 4s (attempt 3)", or "" while online. */
export function offlineLine(health: PollHealth, retryInMs: number, retrying = true): string {
  if (!health.offline) return "";
  const seconds = Math.max(0, Math.ceil(retryInMs / 1000));
  const wait = retrying ? `retrying in ${seconds}s` : "retrying now";
  return `Offline — ${wait} (attempt ${health.misses})`;
}
