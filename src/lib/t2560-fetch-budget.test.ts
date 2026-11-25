import { describe, expect, it } from "vitest";

import { FETCH_BUDGET_PER_HOUR, mayFetch, newFetchBudget, recordFetch } from "@/lib/fetch-budget";

/**
 * B11/40: one feed can be polled at most FETCH_BUDGET_PER_HOUR times an hour;
 * the window slides, and one feed's spend never eats another's.
 */
describe("B11/40 per-source fetch budget", () => {
  it("allows the budget, then refuses until the hour slides", () => {
    const t0 = 1_800_000_000_000;
    const budget = newFetchBudget(t0);
    for (let i = 0; i < FETCH_BUDGET_PER_HOUR; i += 1) {
      expect(mayFetch(budget, "feed-a", t0 + i * 1000)).toBe(true);
      recordFetch(budget, "feed-a", t0 + i * 1000);
    }
    expect(mayFetch(budget, "feed-a", t0 + 60_000)).toBe(false);
    // An hour after the first hit it forgets that one, not the whole hour.
    expect(mayFetch(budget, "feed-a", t0 + 3_600_000)).toBe(true);
    // Another feed is untouched.
    expect(mayFetch(budget, "feed-b", t0 + 60_000)).toBe(true);
  });
});
