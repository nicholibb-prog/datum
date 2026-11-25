/**
 * B11/40: a per-source fetch budget. Run-away sources (a feed whose next-poll
 * time is in the past, a retry storm, a rebuild that re-enters a poll) could
 * poll one feed an unbounded number of times in an hour; the poller keeps a
 * fixed cadence, so the budget is only a backstop, counted per feed id.
 */
export const FETCH_BUDGET_PER_HOUR = 120;
const HOUR_MS = 3_600_000;

export interface FetchBudget {
  /** feed id -> timestamps inside the current hour, oldest first. */
  hits: Map<string, number[]>;
  hourStart: number;
}

export function newFetchBudget(now = Date.now()): FetchBudget {
  return { hits: new Map(), hourStart: now };
}

/** True when `feedId` may poll at `now`; false when its hour is spent. */
export function mayFetch(budget: FetchBudget, feedId: string, now = Date.now(), limit = FETCH_BUDGET_PER_HOUR): boolean {
  if (now - budget.hourStart >= HOUR_MS) {
    budget.hits.clear();
    budget.hourStart = now;
  }
  const list = budget.hits.get(feedId) ?? [];
  while (list.length > 0 && now - list[0]! >= HOUR_MS) list.shift();
  budget.hits.set(feedId, list);
  return list.length < limit;
}

/** Records a fetch that mayFetch allowed. */
export function recordFetch(budget: FetchBudget, feedId: string, now = Date.now()): void {
  const list = budget.hits.get(feedId) ?? [];
  list.push(now);
  budget.hits.set(feedId, list);
}
